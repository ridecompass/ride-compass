"""ルート候補の生成の段取り。

探索して候補を作る生成は、どれも同じ段を通る: 探索の土台を作る → 前段（出発地から置いた点を置いた順に、区間ごとの一番軽い道でつなぐ）→
その先の道を選ぶ（`services/route_selection.py`）→ 評価して区間から候補単位へ集約する → 並べてラベルを付ける。

周回か目的地ルートか（種類・名前・最速の基準線）は、目的地の有無ではなく、前段が決めた終点が出発地のNodeか
（`road_graph_context.py: FixedLegs.closes`）で分ける——目的地を出発地に置いた要求は、目的地を置かない周回と同じに扱う。

候補の形は費用（所要時間に代償の秒を足したもの、`domain/ledger_costs.py`）で決まる。探索・経路計算・評価値の取得は`RoadGraphEngine`へ委譲する。
"""

import logging
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import TYPE_CHECKING

from app.services.generation_slots import run_step
from app.domain.stopwatch import elapsed_ms, start_timer, steps_note
from app.domain.errors import GENERATION_BUSY_MESSAGE, RoutingError, SearchAreaTooLargeError, SearchMemoryBusyError
from app.domain.geo import haversine_distance_km
from app.domain.loop_routing import TracedLoop
from app.domain.no_route_reasons import (
    NO_ROAD_DATA_FOR_SPLICED_REASON,
    NO_ROAD_DATA_REASON,
    ORIGIN_OFF_ROAD_REASON,
    SEARCH_AREA_TOO_LARGE_REASON,
    UNREACHABLE_DESTINATION_REASON,
    UNREACHABLE_POINTS_REASON,
    no_route_of_length_reason,
    UNSPLICEABLE_REASON,
)
from app.domain.route_request import NOTHING_TO_GENERATE, FixedPoints
from app.domain.tuning import Tuning
from app.domain.route_search import keep_routes_with_baseline, quickest_route

if TYPE_CHECKING:
    from app.services.road_graph_context import FixedLegs, RoadGraphContext
    from app.services.road_graph_engine import RoadGraphEngine
from app.domain.route import (
    DESTINATION_ROUTE_NAME,
    SPLICED_ROUTE_NAME,
    WAYPOINT_LOOP_NAME,
    Coordinates,
    EvaluatedRoute,
    RouteCandidate,
    RouteKind,
)

logger = logging.getLogger("ridecompass.generate")


def _label(drafts: list[EvaluatedRoute], kind: RouteKind, name: str | None = None) -> list[RouteCandidate]:
    """並べ終えた経路へ応答のid・種類・名前・最速の印を付けて候補にする。候補を返す経路はすべて最後にここを通る。

    idは種類と並びの位置から作り、応答の中で一意になる。`name`を渡さなければエンジンが方位から付けた名前のまま。
    最速の印は、どの形でも返す候補のうち見積もりの所要時間がいちばん短い1本に付く（`domain/route_search.py: quickest_route`）
    ——印と、画面の時間の列の基準がいつも同じ1本になる。
    """
    fastest = quickest_route(drafts)
    return [
        RouteCandidate(**{
            **dict(draft),
            "id": f"{kind}-{rank:02d}",
            "kind": kind,
            "is_fastest": draft is fastest,
            **({"direction_label": name} if name is not None else {}),
        })
        for rank, draft in enumerate(drafts)
    ]


def _origin_label(origin: Coordinates) -> str:
    """常時のサマリログに書く出発地。小数2桁（≈1km）へ丸める（logging.md 基本原則4）。"""
    return f"({origin.latitude:.2f},{origin.longitude:.2f})"


@dataclass(frozen=True)
class _Selection:
    """選んだ経路と、評価のあとの並べ方。"""

    # 選んだ経路。空なら候補0件で、`no_candidates_reason`が利用者へ見せる理由を持つ。
    traced: list[TracedLoop]
    # 評価・集約した候補（`traced`と同じ件数・同じ順）を、応答の並びとラベルへ整える。
    arrange: Callable[[list[EvaluatedRoute]], list[RouteCandidate]]
    # 常時のサマリログへ載せる、中間結果の減り方と所要時間。
    summary: str
    no_candidates_reason: str | None = None

    @staticmethod
    def empty(reason: str, summary: str) -> "_Selection":
        return _Selection(traced=[], arrange=lambda drafts: [], summary=summary, no_candidates_reason=reason)


@dataclass(frozen=True)
class _Generated:
    """1回の生成の結果。"""

    candidates: list[RouteCandidate]
    # 候補が空のときの、利用者へ見せられる理由。
    no_candidates_reason: str | None = None
    # 目的地をアクセス可能な最寄りNodeへ寄せ直したときの座標（`road_graph_context.py: ResolvedEnd.corrected_destination`）。
    corrected_destination: Coordinates | None = None


@dataclass(frozen=True)
class _Order:
    """生成1回の注文。"""

    points: FixedPoints
    max_routes: int
    # 全長の目標と許容（km）。長さの指定が無ければNoneと0。
    distance_km: float | None = None
    distance_tolerance_km: float = 0.0

    @property
    def log_detail(self) -> str:
        target = "-" if self.distance_km is None else f"{self.distance_km:.1f}"
        return (
            f"target_km={target} max_routes={self.max_routes} waypoints={len(self.points.waypoints)} "
            f"destination={self.points.destination is not None}"
        )

    def search_radius_km(self, origin: Coordinates, tuning: Tuning) -> float:
        """置いた点を覆う探索の範囲に、さらに足す半径（km）。長さの指定が無ければ、置いた点を覆う範囲（と固定の余裕）の中で探す。"""
        if self.distance_km is None:
            return 0.0
        # アプリが道を選ぶ部分の長さは、目標から前段の長さを引いた残り。前段の長さを直線で見積もるので、残りは実際より長く、
        # 範囲は広い側に倒れる。
        stops = [origin, *self.points.waypoints]
        fixed_km = sum(haversine_distance_km(a, b) for a, b in zip(stops, stops[1:]))
        return max(0.0, self.distance_km - fixed_km) * tuning.value("search.turnaround_radius_ratio")

    def no_routes_reason(self, closes: bool) -> str:
        if self.distance_km is not None:
            return no_route_of_length_reason(self.distance_km, closes and not self.points.waypoints)
        return UNREACHABLE_POINTS_REASON if self.points.waypoints else UNREACHABLE_DESTINATION_REASON


class RouteGenerator:
    """ルート候補の生成。探索・経路計算・評価はengineへ委譲する。"""

    def __init__(self, engine: "RoadGraphEngine"):
        self._engine = engine

    async def _evaluate(
        self, context: "RoadGraphContext", traced: list[TracedLoop], start_time: datetime
    ) -> list[EvaluatedRoute]:
        """エンジンの評価を通す。候補を返す経路はすべてここを通る。

        `evaluate_loops`は入力`traced`と**同じ件数・同じ順**で返すこと。この層は
        `TracedLoop.data`の中身を読まないため、位置以外で突き合わせる手段が無い。件数が
        ずれると位置指定が別の候補を指し、印・ラベルが静かに入れ替わる（候補が消えるわけ
        ではないので結果だけでは気づけない）ため、ここで件数を検査する。
        """
        candidates = await self._engine.evaluate_loops(context, traced, start_time)
        if len(candidates) != len(traced):
            raise RoutingError(
                f"evaluate_loopsの戻り値が入力と対応していません traced={len(traced)} candidates={len(candidates)}"
            )
        return candidates

    async def _prepare(
        self,
        origin: Coordinates,
        points: list[Coordinates],
        radius_km: float,
        start_time: datetime,
        *,
        covering_edge_ids: tuple[str, ...] = (),
        log_label: str,
        log_detail: str,
        no_road_data_reason: str,
    ) -> "RoadGraphContext | str":
        """探索の土台を作る。作れなければ、ログを残して利用者向けの理由を返す。

        生成の入口ごとに写経すると、文言を直したときに片方だけ古くなる。**どの入口で
        落ちたかはログのラベルが持つ**ので、ここでは骨格だけを共有する。
        """
        started = start_timer()
        origin_label = _origin_label(origin)
        try:
            context = await self._engine.prepare(
                origin, points, radius_km, now=start_time, covering_edge_ids=covering_edge_ids)
        except SearchAreaTooLargeError as exc:
            logger.warning(
                "%s origin=%s %s -> search area too large edges=%d limit=%d prepare_ms=%d",
                log_label, origin_label, log_detail, exc.edges, exc.limit,
                elapsed_ms(started),
            )
            return SEARCH_AREA_TOO_LARGE_REASON
        except SearchMemoryBusyError as exc:
            logger.warning(
                "%s origin=%s %s -> search memory busy edges=%d available=%d prepare_ms=%d",
                log_label, origin_label, log_detail, exc.edges, exc.available,
                elapsed_ms(started),
            )
            return GENERATION_BUSY_MESSAGE
        except RoutingError as exc:
            logger.warning(
                "%s origin=%s %s -> origin not snapped: %s prepare_ms=%d",
                log_label, origin_label, log_detail, exc, elapsed_ms(started),
            )
            return ORIGIN_OFF_ROAD_REASON
        if context is None:
            logger.warning(
                "%s origin=%s %s -> no context (road data unavailable) prepare_ms=%d",
                log_label, origin_label, log_detail, elapsed_ms(started),
            )
            return no_road_data_reason
        return context

    async def generate_loops(
        self,
        origin: Coordinates,
        distance_km: float,
        distance_tolerance_km: float,
        max_routes: int,
        start_time: datetime,
        points: FixedPoints,
    ) -> _Generated:
        """長さの指定がある生成。置いた点（`points`）の経由地を順に通り、全長が目標±許容に入る経路で目的地（無ければ起点）へ向かう。"""
        return await self._generate(origin, start_time, _Order(points, max_routes, distance_km, distance_tolerance_km))

    async def generate_via_waypoints(
        self,
        origin: Coordinates,
        waypoints: list[Coordinates],
        destination: Coordinates | None,
        max_routes: int,
        start_time: datetime,
    ) -> _Generated:
        """長さの指定が無い生成。置いた経由地を順に通り、目的地（省略時は起点）へ向かう。"""
        return await self._generate(origin, start_time, _Order(FixedPoints(waypoints=waypoints, destination=destination), max_routes))

    async def _select(self, context: "RoadGraphContext", fixed: "FixedLegs", order: _Order) -> _Selection:
        """前段の先の道を選び、並べ方を決める。

        長さの指定が無く、終点が出発地と違えば、所要時間が最短の経路を基準線として1本含める。好みの重みをすべて0にしたときの経路で、
        好みに沿った候補が何分余計にかかるかを読めるようにするため。
        """
        if order.distance_km is None and fixed.closes and not order.points.waypoints:
            # 出発地のすぐ隣で折り返すだけの経路しか作れない。
            return _Selection.empty(NOTHING_TO_GENERATE, "destination snapped to the origin")
        selected = await self._engine.select_routes(context, fixed, order.distance_km, order.distance_tolerance_km, order.max_routes)
        traced = list(selected.traced)
        if not traced:
            return _Selection.empty(order.no_routes_reason(fixed.closes), selected.summary)
        baseline_index: int | None = None
        if order.distance_km is None and not fixed.closes:
            fastest = await self._engine.fastest_route(context, fixed)
            if fastest is not None:
                baseline_index = next((i for i, route in enumerate(traced) if route.data == fastest.data), len(traced))
                if baseline_index == len(traced):
                    traced.append(fastest)

        def arrange(drafts: list[EvaluatedRoute]) -> list[RouteCandidate]:
            # 件数を切るときに残すために、基準線をオブジェクトの同一性で覚えておく。
            baseline = None if baseline_index is None else drafts[baseline_index]
            kept = keep_routes_with_baseline(drafts, baseline, order.max_routes, per_km=order.distance_km is not None)
            if not fixed.closes:
                return _label(kept, "destination", DESTINATION_ROUTE_NAME)
            # 長さの指定がある周回の名前は、エンジンが方位から付けたもの（同じ方位に複数並びうる）。
            return _label(kept, "loop", WAYPOINT_LOOP_NAME if order.distance_km is None else None)

        return _Selection(traced, arrange, selected.summary)

    async def _generate(self, origin: Coordinates, start_time: datetime, order: _Order) -> _Generated:
        """探索の生成が通る骨組み: 土台 → 前段（置いた点を順につなぐ）→ 道の選び → 評価と集約 → 並べてラベル。

        1回の生成を、段ごとの所要時間と中間結果の減り方を持つ1行で残す。候補が0件ならWARNINGにする。
        """
        started = start_timer()
        origin_label, points = _origin_label(origin), order.points
        context = await self._prepare(
            origin, points.placed, order.search_radius_km(origin, self._engine.settings.tuning), start_time,
            log_label="generate", log_detail=order.log_detail,
            no_road_data_reason=NO_ROAD_DATA_REASON)
        prepare_ms = elapsed_ms(started)
        if isinstance(context, str):
            return _Generated([], no_candidates_reason=context)

        end = self._engine.resolve_end(context, points.destination)
        corrected = None if end is None else end.corrected_destination
        fixed_started = start_timer()
        select_ms = 0
        try:
            fixed = await self._engine.trace_fixed_points(context, points.waypoints, end)
        except RoutingError as exc:
            fixed_ms = elapsed_ms(fixed_started)
            selection = _Selection.empty(UNREACHABLE_POINTS_REASON, f"fixed points failed: {exc}")
        else:
            fixed_ms = elapsed_ms(fixed_started)
            select_started = start_timer()
            selection = await self._select(context, fixed, order)
            select_ms = elapsed_ms(select_started)
        if not selection.traced:
            logger.warning(
                "generate origin=%s %s -> no candidates %s prepare_ms=%d fixed_ms=%d select_ms=%d",
                origin_label, order.log_detail, selection.summary, prepare_ms, fixed_ms, select_ms,
            )
            return _Generated([], selection.no_candidates_reason, corrected)

        evaluate_started = start_timer()
        candidates = selection.arrange(await self._evaluate(context, selection.traced, start_time))
        evaluate_ms = elapsed_ms(evaluate_started)
        # 候補ごとの周回の形の測り（選んだ順。並べ直す前）。
        shapes = self._engine.loop_shapes(context, selection.traced)
        logger.info(
            "generate origin=%s %s -> candidates=%d %s repeated=%s reach=%s enclosed=%s "
            "prepare_ms=%d fixed_ms=%d select_ms=%d evaluate_ms=%d (%s) total_ms=%d",
            origin_label, order.log_detail, len(candidates), selection.summary,
            ",".join(f"{shape.repeated:.2f}" for shape in shapes), ",".join(f"{shape.reach:.2f}" for shape in shapes),
            ",".join(f"{shape.enclosed:.3f}" for shape in shapes),
            prepare_ms, fixed_ms, select_ms, evaluate_ms, steps_note(context.evaluate_steps_ms), elapsed_ms(started),
        )
        return _Generated(candidates, corrected_destination=corrected)

    async def generate_spliced_route(
        self,
        origin: Coordinates,
        points: FixedPoints,
        edge_ids: tuple[str, *tuple[str, ...]],
        start_time: datetime,
    ) -> _Generated:
        """クライアントが区間を差し替えて組み立てた経路を、既存候補と同じ経路で評価し直す。経路は終点（`points`の目的地、
        無ければ出発地）で終わらなければならない。置いた経由地は、組んだ経路の中で通る所を求めるためだけに使う。

        探索はやり直さない（経路は確定済み）が、`prepare`は通る——評価は
        `road_graph_context.py: RoadGraphContext`のコスト配列から読むため（design-principles.md 構造仕様10:
        Edgeコストは一度だけ計算し、探索と表示が同じ値を共有する）。前半・後半の値を
        混ぜる近似にすると、その共有が壊れる。
        """
        started = start_timer()
        origin_label = _origin_label(origin)

        context = await self._prepare(
            origin, points.placed, 0.0, start_time, covering_edge_ids=edge_ids,
            log_label="generate(spliced)", log_detail=f"edges={len(edge_ids)}",
            no_road_data_reason=NO_ROAD_DATA_FOR_SPLICED_REASON)
        prepare_ms = elapsed_ms(started)
        if isinstance(context, str):
            return _Generated([], no_candidates_reason=context)

        end = self._engine.resolve_end(context, points.destination)
        corrected = None if end is None else end.corrected_destination
        try:
            traced = await run_step(
                self._engine.build_traced_from_edge_ids, context, edge_ids, points.waypoints, end)
        except RoutingError as exc:
            # 経路の形が受け取れない（未知のEdge・つながっていない・起点や終点が違う・探索から除く区間を通る）。
            # **利用者へ届く理由を捨てない**——ここで素通しすると、呼び出し元の汎用catchが
            # 「ルート生成に失敗しました」に潰し、画面からは原因が分からなくなる。
            # 例外の本文は内部の言葉（Edgeの件数・ノードの地点）で書かれているためそのまま出さず、
            # ログにだけ残して利用者には何が起きたかだけを伝える。
            logger.warning(
                "generate(spliced) origin=%s edges=%d -> 経路の形が受け取れない: %s",
                origin_label, len(edge_ids), exc,
            )
            return _Generated([], UNSPLICEABLE_REASON, corrected)

        evaluate_started = start_timer()
        drafts = await self._evaluate(context, [traced], start_time)
        candidates = _label(drafts, "spliced", SPLICED_ROUTE_NAME)
        evaluate_ms = elapsed_ms(evaluate_started)
        logger.info(
            "generate(spliced) origin=%s edges=%d -> distance_km=%.1f "
            "prepare_ms=%d evaluate_ms=%d total_ms=%d",
            origin_label, len(edge_ids), traced.distance_km,
            prepare_ms, evaluate_ms, elapsed_ms(started),
        )
        return _Generated(candidates, corrected_destination=corrected)

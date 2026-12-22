"""ルート生成の戦略層（エンジン非依存）。

探索して候補を作る生成は、どれも1本の骨組みを通る: 探索の土台を作る → 前段（出発地から置いた点を置いた順に、
区間ごとの最短でつなぐ）→ 仕上げの戦略で最後の固定点から先の経路を選ぶ → 評価して区間から候補単位へ集約する →
並べてラベルを付ける。仕上げの戦略は距離の有無で分かれ、どちらを使うかは要求の検証が型で選ぶ
（`domain/route_request.py: RouteTarget`）。生成の中では距離の有無を見直さない。

- 距離あり（`_DistanceFinish`）: 最後の固定点からの一対全最短経路木で、全長が目標に合う中継点（折返し点）を往路の
  軸的な良さの順に選び、それまでに走った道を避けた帰りで終点へ結び、距離許容範囲でフィルタして、周回は1kmあたりの
  代償の秒・目的地は費用の小さい順で上位`max_routes`件を返す。距離は目標±`distance_tolerance_km`の厳格フィルタであり、スコアとは混ぜない。
- 距離なし（`_NoDistanceFinish`）: 最後の固定点から終点へ良い道で向かう代わりの道を`max_routes`件まで出す。終点が
  出発地と違えば所要時間が最短の1本を基準線として含める。

どちらの仕上げも、自由に選ぶ部分（最後の固定点から先）だけがそれまでに走った道を避け、置いた点どうしの区間は素直な道で
結ぶ。周回か目的地ルートか（種類・名前・最速の基準線）は、目的地の有無ではなく、前段が決めた終点が出発地のNodeか
（`road_graph_context.py: FixedLegs.closes`）で分ける——目的地を出発地に置いた要求は、目的地を置かない周回と同じに扱う。

候補の形は費用（所要時間に代償の秒を足したもの、`domain/ledger_costs.py`）で決まる。探索・経路計算・評価値の取得は`RoadGraphEngine`へ委譲する。
"""

import heapq
import itertools
import logging
import math
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from typing import TYPE_CHECKING, Protocol

from app.services.generation_slots import run_step
from app.domain.stopwatch import elapsed_ms, start_timer, steps_note
from app.domain.errors import GENERATION_BUSY_MESSAGE, RoutingError, SearchAreaTooLargeError, SearchMemoryBusyError
from app.domain.geo import haversine_distance_km
from app.domain.loop_routing import LoopTurnaround, PairFirst, TracedLoop, estimated_per_km
from app.domain.no_route_reasons import (
    NO_ROAD_DATA_FOR_SPLICED_REASON,
    NO_ROAD_DATA_REASON,
    ORIGIN_OFF_ROAD_REASON,
    SEARCH_AREA_TOO_LARGE_REASON,
    UNREACHABLE_DESTINATION_REASON,
    UNREACHABLE_POINTS_REASON,
    no_traced_reason,
    no_turnaround_reason,
    UNSPLICEABLE_REASON,
)
from app.domain.route_request import NOTHING_TO_GENERATE, FixedPoints
from app.domain.tuning import Tuning
from app.domain.route_search import (
    by_closeness_to_target,
    candidate_order,
    keep_routes_with_baseline,
    LengthBand,
    quickest_route,
)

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

# 折返し点候補のプール上限: 距離フィルタや復路探索の失敗で落ちる分を見越して
# max_routesの3倍（下限12・上限40）だけ選定し、合格が`max_routes`件に達した時点で
# 早期停止する。
_TURNAROUND_POOL_FACTOR = 3
_TURNAROUND_POOL_MIN = 12
_TURNAROUND_POOL_MAX = 40

def turnaround_pool_size(max_routes: int) -> int:
    """`max_routes`件の合格候補を得るために選定する折返し点候補の件数。"""
    return min(_TURNAROUND_POOL_MAX, max(_TURNAROUND_POOL_MIN, max_routes * _TURNAROUND_POOL_FACTOR))


def _pool_note(selected: int, pool_size: int) -> str:
    """生成のログの行の、折返し点のプールの欄。届かなければ不足数を`pool_unfilled`で添える。"""
    shortfall = pool_size - selected
    return f"pool={pool_size}" + (f" pool_unfilled={shortfall}" if shortfall > 0 else "")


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
    """仕上げの戦略が選んだ経路と、評価のあとの並べ方。"""

    # 選んだ経路。空なら候補0件で、`no_candidates_reason`が利用者へ見せる理由を持つ。
    traced: list[TracedLoop]
    # 評価・集約した候補（`traced`と同じ件数・同じ順）を、応答の並びとラベルへ整える。
    arrange: Callable[[list[EvaluatedRoute]], list[RouteCandidate]]
    # 常時のサマリログへ載せる、戦略ごとの中間結果の減り方と所要時間。
    summary: str
    no_candidates_reason: str | None = None

    @staticmethod
    def empty(reason: str, summary: str) -> "_Selection":
        return _Selection(traced=[], arrange=lambda drafts: [], summary=summary, no_candidates_reason=reason)


@dataclass
class _TraceTally:
    """距離ありの仕上げで組み立てた候補の数と、落ちた理由ごとの数（常時のサマリログへ載せる）。`opened`は2つ目を並べた
    中継点2つの周回の1つ目の数、`outranked`は採った候補が埋まったあと、そのどれより高くて採らなかった数。`*_ratios`は周回の
    見込みに対する組み立てた周回（探し直す前）の比。"""

    examined: int = 0
    failed: int = 0
    filtered_out: int = 0
    dedup_skipped: int = 0
    outranked: int = 0
    opened: int = 0
    length_ratios: list[float] = field(default_factory=list)
    per_km_ratios: list[float] = field(default_factory=list)

    def note(self, taken: "list[_Taken]") -> str:
        kinds: dict[str, int] = {}
        for done in taken:
            kinds[done.kind] = kinds.get(done.kind, 0) + 1
        took = ",".join(f"{kind}:{count}" for kind, count in sorted(kinds.items()))
        return (
            f"outranked={self.outranked} firsts_opened={self.opened} took={took or '-'} "
            f"length_ratio={_spread(self.length_ratios)} per_km_ratio={_spread(self.per_km_ratios)} "
            f"took_length_ratio={_spread([done.loop.distance_km * 1000.0 / done.turnaround.estimated_m for done in taken])} "
            f"took_per_km_ratio={_spread([done.per_km / estimated_per_km(done.turnaround) for done in taken])}"
        )


def _spread(values: list[float]) -> str:
    """値の10・50・90パーセンタイル（`p10/p50/p90`、小数2桁）。値が無ければ`-`。"""
    if not values:
        return "-"
    ordered = sorted(values)
    return "/".join(f"{ordered[min(len(ordered) - 1, int(q * len(ordered)))]:.2f}" for q in (0.1, 0.5, 0.9))


@dataclass(frozen=True)
class _Generated:
    """1回の生成の結果。"""

    candidates: list[RouteCandidate]
    # 候補が空のときの、利用者へ見せられる理由。
    no_candidates_reason: str | None = None
    # 目的地をアクセス可能な最寄りNodeへ寄せ直したときの座標（`road_graph_context.py: ResolvedEnd.corrected_destination`）。
    corrected_destination: Coordinates | None = None


class _Finish(Protocol):
    """仕上げの戦略。前段の最後の固定点から先の経路を選ぶ。"""

    @property
    def log_label(self) -> str: ...

    def search_radius_km(self, origin: Coordinates, tuning: Tuning) -> float:
        """置いた点を覆う探索の範囲に、さらに足す半径（km）。"""
        ...

    @property
    def log_detail(self) -> str: ...

    async def select(
        self, engine: "RoadGraphEngine", context: "RoadGraphContext", fixed: "FixedLegs",
    ) -> _Selection: ...


@dataclass(frozen=True)
class _Taken:
    """採った周回と、その1kmあたりの費用・中継点・組み立て方（`single_only`・`pair_first`等。ログの`took`）。"""

    per_km: float
    loop: TracedLoop
    turnaround: LoopTurnaround
    kind: str


@dataclass(frozen=True)
class _DistanceFinish:
    """距離ありの仕上げ: 最後の固定点から中継点を往路の良さの順に選び、中継点を通って終点（目的地、無ければ出発地）へ
    結ぶ道を、行きを先に決める組み立てと帰りを先に決める組み立てで組み、全長が目標±許容に入る候補を作る。"""

    distance_km: float
    distance_tolerance_km: float
    max_routes: int
    points: FixedPoints

    @property
    def log_label(self) -> str:
        return "generate(loops)"

    def search_radius_km(self, origin: Coordinates, tuning: Tuning) -> float:
        # 自由に選ぶ部分（最後の固定点 → 中継点 → 終点）の長さは、目標から前段の長さを引いた残り。前段の長さを直線で
        # 見積もるので、残りは実際より長く、範囲は広い側に倒れる。経由地が無ければ目標そのもの。
        stops = [origin, *self.points.waypoints]
        fixed_km = sum(haversine_distance_km(a, b) for a, b in zip(stops, stops[1:]))
        # 半径が足りなければ一対全探索が範囲で切れ、折返し点の候補が欠けるだけで壊れない。
        return max(0.0, self.distance_km - fixed_km) * tuning.value("search.turnaround_radius_ratio")

    @property
    def log_detail(self) -> str:
        return (
            f"target_km={self.distance_km:.1f} max_routes={self.max_routes} "
            f"waypoints={len(self.points.waypoints)} destination={self.points.destination is not None}"
        )

    async def select(self, engine: "RoadGraphEngine", context: "RoadGraphContext", fixed: "FixedLegs") -> _Selection:
        """中継点の候補を1本の列にし、見込みの1kmあたりの費用の安い順に組み立てて、採否を1か所で決める。

        列には中継点1つの周回の候補と、中継点2つの周回の1つ目を入れる。1つ目が列の先頭に来たら、その2つ目を並べた候補
        （`RoadGraphEngine.pair_turnarounds`）を列へ足す。候補は2通りに組み立て（`RoadGraphEngine.trace_loops_from_turnaround`）、
        中継点の前後を探し直して（`RoadGraphEngine.shortcut_relays`）全長が目標±許容に入るもののうち1kmあたりの費用が
        最も安いものを、採った周回のどれとも似ていなければ採る。採った周回が`max_routes`件に埋まったら、そのいちばん高い
        ものより安いものだけを入れ替えて採り、列の先頭の見込みがそれより高くなったら止める。

        探し直しは周回を縮めるだけなので、探し直す前に目標の下限を割る組み立ては探し直さずに落とす。"""
        pool_size = turnaround_pool_size(self.max_routes)
        select_started = start_timer()
        selection_km = self.distance_km * engine.settings.tuning.value("search.relay_selection_stretch")
        found = await engine.select_loop_turnarounds(context, fixed, selection_km, self.distance_tolerance_km, pool_size)
        select_ms = elapsed_ms(select_started)
        if not found.singles and not found.firsts:
            return _Selection.empty(
                no_turnaround_reason(self.distance_km, fixed.closes and not self.points.waypoints),
                f"turnarounds=0 {_pool_note(0, pool_size)} select_ms={select_ms}",
            )

        trace_started = start_timer()
        tally = _TraceTally()
        band = LengthBand.from_km(self.distance_km, self.distance_tolerance_km)
        queue: list[tuple[float, int, LoopTurnaround | PairFirst, str]] = []
        order = itertools.count()

        def push(item: LoopTurnaround | PairFirst, kind: str) -> None:
            heapq.heappush(queue, (estimated_per_km(item), next(order), item, kind))

        for single in found.singles:
            push(single, "single")
        for first in found.firsts:
            push(first, "pair")
        taken: list[_Taken] = []

        def worst() -> float:
            """採った周回が埋まっていれば、そのいちばん高い1kmあたりの費用。埋まっていなければ無限大（どの候補も空きを埋めうる）。"""
            return max(done.per_km for done in taken) if len(taken) >= self.max_routes else math.inf

        async def assemble(turnaround: LoopTurnaround, kind: str) -> _Taken | None:
            """中継点を通る組み立てを探し直し、目標±許容に入る最安のもの。"""
            tally.examined += 1
            try:
                loops = await engine.trace_loops_from_turnaround(context, fixed, turnaround)
            except RoutingError as exc:
                # 個々の候補の失敗は準正常(道路網次第で起きる)。件数はINFOサマリに含め、
                # 理由はDEBUGで補足する。全滅した場合のみ後段でWARNINGになる。
                tally.failed += 1
                logger.debug("trace turnaround bearing=%d failed: %s", turnaround.bearing, exc)
                return None
            tally.length_ratios.extend(loop.distance_km * 1000.0 / turnaround.estimated_m for loop in loops)
            positions = ("only",) if len(loops) == 1 else ("first", "second")
            fitting = []
            for position, loop in zip(positions, loops):
                if loop.distance_km * 1000.0 < band.lower_m:
                    continue
                tally.per_km_ratios.append(
                    await run_step(engine.loop_cost_per_km, context, loop) / estimated_per_km(turnaround))
                shortened = await engine.shortcut_relays(context, fixed, turnaround, loop)
                if band.contains(shortened.distance_km * 1000.0):
                    per_km = await run_step(engine.loop_cost_per_km, context, shortened)
                    fitting.append(_Taken(per_km, shortened, turnaround, f"{kind}_{position}"))
            if not fitting:
                self._reject_by_distance(tally, turnaround, loops)
                return None
            return min(fitting, key=lambda done: done.per_km)

        while queue:
            key, _, item, kind = queue[0]
            if len(taken) >= self.max_routes and key > worst():
                break
            heapq.heappop(queue)
            if isinstance(item, PairFirst):
                tally.opened += 1
                for turnaround in await engine.pair_turnarounds(context, fixed, found.plan, item, worst()):
                    push(turnaround, kind)
                continue
            done = await assemble(item, kind)
            if done is None:
                continue
            if done.per_km >= worst():
                tally.outranked += 1
                continue
            if taken and engine.is_loop_too_similar(context, fixed, done.loop, [kept.loop for kept in taken]):
                tally.dedup_skipped += 1
                continue
            if len(taken) >= self.max_routes:
                taken.remove(max(taken, key=lambda kept: kept.per_km))
                tally.outranked += 1
            taken.append(done)
        trace_ms = elapsed_ms(trace_started)
        traced = [done.loop for done in taken]

        # 探索の種類ごとの回数/所要時間の和（ミリ秒）。
        searches = ",".join(f"{kind}:{count}/{context.search_ms.get(kind, 0)}" for kind, count in context.search_counts.items())
        summary = (
            f"turnarounds={len(found.singles)} {_pool_note(len(found.singles), pool_size)} pair_firsts={len(found.firsts)} "
            f"examined={tally.examined} trace_failed={tally.failed} filtered_out={tally.filtered_out} "
            f"dedup_skipped={tally.dedup_skipped} {tally.note(taken)} select_ms={select_ms} trace_ms={trace_ms} "
            f"({steps_note(context.trace_steps_ms)}) searches={searches}"
        )
        if not traced:
            return _Selection.empty(
                no_traced_reason(tally.failed, tally.filtered_out, self.distance_km, self.distance_tolerance_km), summary)

        def arrange(drafts: list[EvaluatedRoute]) -> list[RouteCandidate]:
            # 同点は評価前に付けた「目標距離に近い順」を安定ソートで引き継ぐ。周回の名前はエンジンが方位から付けたもの
            # （同じ方位に複数並びうるので、idは並びの位置から作る）。
            ordered = sorted(drafts, key=lambda draft: candidate_order(draft, loop=fixed.closes))
            if fixed.closes:
                return _label(ordered, "loop")
            return _label(ordered, "destination", DESTINATION_ROUTE_NAME)

        return _Selection(by_closeness_to_target(traced, self.distance_km), arrange, summary)

    def _reject_by_distance(self, tally: _TraceTally, turnaround: LoopTurnaround, loops: list[TracedLoop]) -> None:
        tally.filtered_out += 1
        logger.debug(
            "distance filter rejected bearing=%d distance_km=%s (target=%.1f±%.1f)",
            turnaround.bearing, [round(loop.distance_km, 1) for loop in loops], self.distance_km, self.distance_tolerance_km,
        )


@dataclass(frozen=True)
class _NoDistanceFinish:
    """距離なしの仕上げ: 前段の最後の固定点から、終点（目的地、無ければ出発地）へ良い道で向かう。

    via-node方式で互いに異なる代わりの道を最後の区間で`max_routes`件まで選ぶ。終点が出発地と違えば所要時間が最短の
    基準線を1本含める。経由地も無く終点が出発地と同じ（目的地が出発地へ寄った）なら、出発地のすぐ隣で折り返すだけの
    経路しか作れないので、目的地を置かない同じ要求と同じ文で断る。
    """

    points: FixedPoints
    max_routes: int

    @property
    def log_label(self) -> str:
        return "generate(destination)" if self.points.destination is not None else "generate(via_waypoints)"

    def search_radius_km(self, origin: Coordinates, tuning: Tuning) -> float:
        # 代わりの道は置いた点を覆う範囲（と固定の余裕）の中で探す。
        return 0.0

    @property
    def log_detail(self) -> str:
        return (
            f"waypoints={len(self.points.waypoints)} destination={self.points.destination is not None} "
            f"max_routes={self.max_routes}"
        )

    async def select(self, engine: "RoadGraphEngine", context: "RoadGraphContext", fixed: "FixedLegs") -> _Selection:
        """`select_via_nodes`が確定済みの経路だけを返すため、候補ごとの再探索・失敗スキップが無く「選定→評価」の2段で済む。

        終点が出発地と違えば、所要時間が最短の経路を基準線として1本含める（件数を切るときも残す。ただし1本だけ返すときは比べる
        相手が無いので残さない。`domain/route_search.py: keep_routes_with_baseline`）。軸の重みをすべて0にしたときの経路であり、
        軸設定に沿った候補が何分余計にかかるかを対価として読めるようにするため。並びは周回なら1kmあたりの費用、目的地なら費用の
        小さい順で、基準線もその位置に並ぶ。最速の印は、ほかの形と同じく見積もりの所要時間で付ける（`_label`）。
        """
        if fixed.closes and not self.points.waypoints:
            return _Selection.empty(NOTHING_TO_GENERATE, "destination snapped to the origin")
        select_started = start_timer()
        traced = await engine.select_via_nodes(context, fixed, self.max_routes)
        select_ms = elapsed_ms(select_started)
        if not traced:
            reason = UNREACHABLE_POINTS_REASON if self.points.waypoints else UNREACHABLE_DESTINATION_REASON
            return _Selection.empty(reason, f"no via-node candidates select_ms={select_ms}")
        if fixed.closes:
            def arrange_loops(drafts: list[EvaluatedRoute]) -> list[RouteCandidate]:
                return _label(keep_routes_with_baseline(drafts, None, self.max_routes, loop=True), "loop", WAYPOINT_LOOP_NAME)

            return _Selection(traced, arrange_loops, f"select_ms={select_ms}")

        # 所要時間だけで選んだ経路を基準線として必ず1本含める。軸設定に沿った候補と
        # 同じ経路になることもあるため、その場合は候補を増やさない。
        fastest = await engine.select_fastest_route(context, fixed)
        fastest_index: int | None = None
        if fastest is not None:
            fastest_index = next((i for i, t in enumerate(traced) if t.data == fastest.data), None)
            if fastest_index is None:
                traced.append(fastest)
                fastest_index = len(traced) - 1

        def arrange(drafts: list[EvaluatedRoute]) -> list[RouteCandidate]:
            # 件数を切るときに残すために、基準線をオブジェクトの同一性で覚えておく。
            baseline = drafts[fastest_index] if fastest_index is not None else None
            kept = keep_routes_with_baseline(drafts, baseline, self.max_routes, loop=False)
            return _label(kept, "destination", DESTINATION_ROUTE_NAME)

        return _Selection(traced, arrange, f"select_ms={select_ms}")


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
        """距離ありの生成。置いた点（`points`）の経由地を順に通り、全長が目標±許容に入る経路で目的地
        （無ければ起点）へ向かう（`_DistanceFinish`）。"""
        return await self._generate(
            origin, points, start_time, _DistanceFinish(distance_km, distance_tolerance_km, max_routes, points),
        )

    async def generate_via_waypoints(
        self,
        origin: Coordinates,
        waypoints: list[Coordinates],
        destination: Coordinates | None,
        max_routes: int,
        start_time: datetime,
    ) -> _Generated:
        """距離なしの生成。置いた経由地を順に通り、目的地（省略時は起点）へ向かう（`_NoDistanceFinish`）。"""
        points = FixedPoints(waypoints=waypoints, destination=destination)
        return await self._generate(origin, points, start_time, _NoDistanceFinish(points, max_routes))

    async def _generate(
        self,
        origin: Coordinates,
        points: FixedPoints,
        start_time: datetime,
        finish: _Finish,
    ) -> _Generated:
        """探索の生成が通る骨組み: 土台 → 前段（置いた点を順につなぐ）→ 仕上げの戦略 → 評価と集約 → 並べてラベル。

        1回の生成を、段ごとの所要時間と戦略の中間結果の減り方を持つ1行で残す。候補が0件ならWARNINGにする。
        """
        started = start_timer()
        origin_label = _origin_label(origin)
        # 探索の範囲は置いた点（目的地を含む）を覆い、仕上げの戦略が自由に選ぶ部分の届く半径を足す。
        context = await self._prepare(
            origin, points.placed, finish.search_radius_km(origin, self._engine.settings.tuning), start_time,
            log_label=finish.log_label, log_detail=finish.log_detail,
            no_road_data_reason=NO_ROAD_DATA_REASON)
        prepare_ms = elapsed_ms(started)
        if isinstance(context, str):
            return _Generated([], no_candidates_reason=context)

        end = self._engine.resolve_end(context, points.destination)
        corrected = None if end is None else end.corrected_destination
        fixed_started = start_timer()
        finish_ms = 0
        try:
            fixed = await self._engine.trace_fixed_points(context, points.waypoints, end)
        except RoutingError as exc:
            fixed_ms = elapsed_ms(fixed_started)
            selection = _Selection.empty(UNREACHABLE_POINTS_REASON, f"fixed points failed: {exc}")
        else:
            fixed_ms = elapsed_ms(fixed_started)
            finish_started = start_timer()
            selection = await finish.select(self._engine, context, fixed)
            finish_ms = elapsed_ms(finish_started)
        if not selection.traced:
            logger.warning(
                "%s origin=%s %s -> no candidates %s prepare_ms=%d fixed_ms=%d finish_ms=%d",
                finish.log_label, origin_label, finish.log_detail, selection.summary, prepare_ms, fixed_ms, finish_ms,
            )
            return _Generated([], selection.no_candidates_reason, corrected)

        evaluate_started = start_timer()
        candidates = selection.arrange(await self._evaluate(context, selection.traced, start_time))
        evaluate_ms = elapsed_ms(evaluate_started)
        # 候補ごとの周回の形の測り（選んだ順。並べ直す前）。
        shapes = self._engine.loop_shapes(context, selection.traced)
        logger.info(
            "%s origin=%s %s -> candidates=%d %s repeated=%s reach=%s enclosed=%s "
            "prepare_ms=%d fixed_ms=%d finish_ms=%d evaluate_ms=%d (%s) total_ms=%d",
            finish.log_label, origin_label, finish.log_detail, len(candidates), selection.summary,
            ",".join(f"{shape.repeated:.2f}" for shape in shapes), ",".join(f"{shape.reach:.2f}" for shape in shapes),
            ",".join(f"{shape.enclosed:.3f}" for shape in shapes),
            prepare_ms, fixed_ms, finish_ms, evaluate_ms, steps_note(context.evaluate_steps_ms), elapsed_ms(started),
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

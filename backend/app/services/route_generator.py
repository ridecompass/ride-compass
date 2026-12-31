"""ルート候補の生成の段取り。

探索して候補を作る生成は、どれも同じ段を通る: 探索の土台を作る → 順に通る交差点を決める → 道を選ぶ（`services/route_selection.py`）→
評価して区間から候補単位へ集約する → ラベルを付ける。

周回か目的地ルートか（種類・名前）は、目的地の有無ではなく、終点が出発地のNodeか
（`road_graph_context.py: PlacedStops.closes`）で分ける——目的地を出発地に置いた要求は、目的地を置かない周回と同じに扱う。

候補の形は費用（所要時間に代償の秒を足したもの、`domain/ledger_costs.py`）で決まる。探索・経路計算・評価値の取得は`RoadGraphEngine`へ委譲する。
"""

import logging
from collections.abc import Awaitable, Callable, Collection, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from enum import Enum
from functools import partial
from itertools import pairwise
from typing import TYPE_CHECKING

from app.services.road_graph_context import PlacedStops, RoadGraphContext, node_coordinates, require_reach
from app.domain.stopwatch import elapsed_ms, start_timer, steps_note
from app.domain.errors import (
    GENERATION_BUSY_MESSAGE, RoutingError, SearchAreaTooLargeError, SearchAreaTooSmallError, SearchMemoryBusyError, SequelExpiredError,
)
from app.domain.geo import haversine_distance_km
from app.domain.loop_routing import TracedLoop
from app.domain.no_route_reasons import (
    NO_ROAD_DATA_REASON,
    ORIGIN_OFF_ROAD_REASON,
    SEARCH_AREA_TOO_LARGE_REASON,
    UNREACHABLE_DESTINATION_REASON,
    UNREACHABLE_POINTS_REASON,
    OUT_OF_TIME_REASON,
    no_route_of_length_reason,
    RoadLineRefusal,
    UNEDITABLE_REASON,
    UNRIDABLE_AGAIN_REASON,
)
from app.domain.map_marks import RideBandMark
from app.domain.route_editing import KeepChange, RouteEdit, edited_bands, edited_points
from app.services.generation_slots import SEARCH_SEQUEL, SearchLeft, run_step
from app.domain.route_request import NOTHING_TO_GENERATE, FixedPoints
from app.domain.route_rules import RouteRules, reach_beyond
from app.domain.route_search import order_of_length, order_of_total, quickest_route

if TYPE_CHECKING:
    from app.services.road_graph_engine import RoadGraphEngine
from app.services.route_editing import edited_routes
from app.domain.route import (
    DESTINATION_ROUTE_NAME,
    EDITED_ROUTE_NAME,
    RIDDEN_ROUTE_NAME,
    WAYPOINT_LOOP_NAME,
    CandidateOrder,
    Coordinates,
    DrawnLine,
    EvaluatedRoute,
    RoadLine,
    RouteCandidate,
    RouteEditResult,
    RouteKind,
    passed_points,
    road_line_reach,
)

logger = logging.getLogger("ridecompass.generate")


class _Unprepared(Enum):
    """探索の土台を作れなかった理由。値は、ルート生成とルート編集が利用者へ見せる文。"""

    SEARCH_AREA_TOO_LARGE = SEARCH_AREA_TOO_LARGE_REASON
    BUSY = GENERATION_BUSY_MESSAGE
    ORIGIN_OFF_ROAD = ORIGIN_OFF_ROAD_REASON
    NO_ROAD_DATA = NO_ROAD_DATA_REASON




async def _widening[T](radius_km: float, attempt: Callable[[float], Awaitable[T]]) -> tuple[T, float]:
    """`attempt`を、置いた点を覆う矩形の外の長さ`radius_km`から、範囲が足りる（`domain/errors.py: SearchAreaTooSmallError`が出ない）まで
    2倍ずつ広げて試し、結果と足りた長さを返す。"""
    while True:
        try:
            return await attempt(radius_km), radius_km
        except SearchAreaTooSmallError:
            # 何倍に広げても、見つかる道は同じ（範囲が足りるまで広げる）。例外の扱いを抜けると前の範囲への参照が切れ、次を作る前に手放せる。
            radius_km *= 2


#: 候補の印の欄。
_MARKS = ("is_lightest", "is_closest", "is_fastest", "is_least_burden", "is_shortest")


def _label(
    drafts: list[EvaluatedRoute], orders: list[CandidateOrder], marks: Sequence[Collection[str]], kind: RouteKind, name: str | None = None,
    ranks: Sequence[int] | None = None,
) -> list[RouteCandidate]:
    """並べ終えた経路へ応答のid・種類・名前・印・並べた値を付けて候補にする。候補を返す経路はすべて最後にここを通る。

    idは種類と並びの位置から作り、応答の中で一意になる。続きの生成は、前の応答から通した番号を`ranks`に渡し、新しい
    ルートのidを前の応答と重ならないように、軽くなったルートのidを前と同じにする。
    `name`を渡さなければエンジンが方位から付けた名前のまま。
    """
    return [
        RouteCandidate(**{
            **dict(draft),
            "id": _route_id(kind, rank),
            "kind": kind,
            **{mark: mark in given for mark in _MARKS},
            "order": order,
            **({"direction_label": name} if name is not None else {}),
        })
        for rank, draft, order, given in zip(range(len(drafts)) if ranks is None else ranks, drafts, orders, marks, strict=True)
    ]


def _route_id(kind: RouteKind, rank: int) -> str:
    return f"{kind}-{rank:02d}"


def _origin_label(origin: Coordinates) -> str:
    """常時のサマリログに書く出発地。小数2桁（≈1km）へ丸める（logging.md 基本原則4）。"""
    return f"({origin.latitude:.2f},{origin.longitude:.2f})"


@dataclass(frozen=True)
class _Selection:
    """選んだ経路と、評価のあとの並べ方。"""

    # 選んだ経路。空なら候補0件で、`no_candidates_reason`が利用者へ見せる理由を持つ。
    traced: list[TracedLoop]
    # 評価・集約した候補（`traced`と同じ件数・同じ順）へ、ラベルを付ける。
    arrange: Callable[[list[EvaluatedRoute]], list[RouteCandidate]]
    # 常時のサマリログへ載せる、中間結果の減り方と所要時間。
    summary: str
    no_candidates_reason: str | None = None
    # 条件のとおりには出せなかったことの、利用者へ見せる知らせ。
    notices: list[str] = field(default_factory=list)
    # `traced`の先頭の、前に出したルートの替わりの本数。
    renewed: int = 0
    # 続きの時の、印ごとの一番の候補のid。
    best: dict[str, str] = field(default_factory=dict)

    @staticmethod
    def empty(reason: str, summary: str) -> "_Selection":
        return _Selection(traced=[], arrange=lambda drafts: [], summary=summary, no_candidates_reason=reason)


@dataclass(frozen=True)
class _Searched:
    """範囲1つで道を選んだ結果と、段ごとの所要時間（ミリ秒）。"""

    selection: _Selection
    corrected_destination: Coordinates | None
    fixed_ms: int
    select_ms: int


@dataclass(frozen=True)
class _Generated:
    """1回の生成の結果。"""

    candidates: list[RouteCandidate]
    # 候補も`renewed`も空のときの、利用者へ見せられる理由。
    no_candidates_reason: str | None = None
    # 目的地をアクセス可能な最寄りNodeへ寄せ直したときの座標（`road_graph_context.py: ResolvedEnd.corrected_destination`）。
    corrected_destination: Coordinates | None = None
    # 条件のとおりには出せなかったことの、利用者へ見せる知らせ。
    notices: list[str] = field(default_factory=list)
    # 続きで、前に出したルートが軽くなったもの（idは前と同じ）。
    renewed: list[RouteCandidate] = field(default_factory=list)
    # 続きの時の、印ごとの一番の候補のid。
    best: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class _Order:
    """生成1回の注文。"""

    points: FixedPoints
    max_routes: int
    # 目標距離（km）。指定が無ければNone。
    target_km: float | None

    @property
    def log_detail(self) -> str:
        target = "-" if self.target_km is None else f"{self.target_km:.1f}"
        return (
            f"target_km={target} max_routes={self.max_routes} waypoints={len(self.points.waypoints)} "
            f"destination={self.points.destination is not None}"
        )

    def reach_km(self, stops: Sequence[Coordinates], rules: RouteRules) -> float:
        """地点`stops`（出発地・経由地・終点）を順に通るルートが、それを覆う矩形の外へ届きうる長さ（km）。目標距離があれば、出してよい
        一番長いルートで決まる。無ければ見当で、足りなければ広げて探し直す（`domain/errors.py: SearchAreaTooSmallError`）。"""
        straights = [haversine_distance_km(a, b) for a, b in pairwise(stops)]
        spare_km = max(rules.longest_m(max(self.target_km or 0.0, sum(straights))) - sum(straights), 0.0)
        return reach_beyond(spare_km + max(straights), max(straights))

    def no_routes_reason(self, closes: bool) -> str:
        if self.target_km is not None:
            return no_route_of_length_reason(self.target_km, closes)
        return UNREACHABLE_POINTS_REASON if self.points.waypoints else UNREACHABLE_DESTINATION_REASON


class RouteGenerator:
    """ルート候補の生成。探索・経路計算・評価はengineへ委譲する。"""

    def __init__(self, engine: "RoadGraphEngine"):
        self._engine = engine
        self._rules = RouteRules.of(engine.settings.tuning)

    def _first_radius_km(self, origin: Coordinates, order: _Order) -> float:
        """始めに切り出す範囲の、置いた点を覆う矩形の外の長さ（km）。道へ寄せて動く分として、同じ道とみなす幅を足す（足りなければ広げる
        ので、答えは変わらない）。"""
        stops = [origin, *order.points.passed, *([] if order.points.destination else [origin])]
        return order.reach_km(stops, self._rules) + self._rules.same_place_m / 1000

    async def _prepare(
        self,
        origin: Coordinates,
        points: list[Coordinates],
        radius_km: float,
        start_time: datetime,
        *,
        covering_edge_ids: tuple[str, ...] = (),
        ride_bands: tuple[RideBandMark, ...] = (),
        log_label: str,
        log_detail: str,
    ) -> "RoadGraphContext | _Unprepared":
        """探索の土台を作る。作れなければ、ログを残して理由を返す。

        生成の入口ごとに写経すると、文言を直したときに片方だけ古くなる。**どの入口で
        落ちたかはログのラベルが持つ**ので、ここでは骨格だけを共有する。
        """
        started = start_timer()
        origin_label = _origin_label(origin)
        try:
            context = await self._engine.prepare(
                origin, points, radius_km, now=start_time, covering_edge_ids=covering_edge_ids, ride_bands=ride_bands)
        except SearchAreaTooLargeError as exc:
            logger.warning(
                "%s origin=%s %s -> search area too large edges=%d limit=%d prepare_ms=%d",
                log_label, origin_label, log_detail, exc.edges, exc.limit,
                elapsed_ms(started),
            )
            return _Unprepared.SEARCH_AREA_TOO_LARGE
        except SearchMemoryBusyError as exc:
            logger.warning(
                "%s origin=%s %s -> search memory busy edges=%d available=%d prepare_ms=%d",
                log_label, origin_label, log_detail, exc.edges, exc.available,
                elapsed_ms(started),
            )
            return _Unprepared.BUSY
        except RoutingError as exc:
            logger.warning(
                "%s origin=%s %s -> origin not snapped: %s prepare_ms=%d",
                log_label, origin_label, log_detail, exc, elapsed_ms(started),
            )
            return _Unprepared.ORIGIN_OFF_ROAD
        if context is None:
            logger.warning(
                "%s origin=%s %s -> no context (road data unavailable) prepare_ms=%d",
                log_label, origin_label, log_detail, elapsed_ms(started),
            )
            return _Unprepared.NO_ROAD_DATA
        return context

    async def generate(
        self,
        origin: Coordinates,
        points: FixedPoints,
        target_km: float | None,
        max_routes: int,
        start_time: datetime,
    ) -> _Generated:
        """置いた点（`points`）の経由地を順に通り、目的地（無ければ起点）へ向かう経路を探して候補にする。`target_km`があれば、
        全長がその距離に合う経路だけを候補にする（どうしても着けない距離なら、指定が無いものとして探す）。"""
        return await self._generate(origin, start_time, _Order(points, max_routes, target_km))

    async def road_line(
        self, points: Sequence[Coordinates], drawn: Sequence[DrawnLine], start_time: datetime,
    ) -> RoadLine | RoadLineRefusal:
        """押した点`points`を順に、`start_time`に通れる道でつないだ線（`road_graph_engine.py: RoadGraphEngine.road_line`）。つなげなければ、
        ログを残して理由を返す。"""
        started = start_timer()
        detail = f"points={len(points)} drawn={len(drawn)}"
        apart = max(haversine_distance_km(a, b) for a, b in pairwise(points))
        # 押した点の間の道が回り込む分として、点どうしの2倍の長さまでの道が届く所を取る。道へ寄せて動く分も足す。
        covered = road_line_reach(points, drawn)

        async def attempt(radius_km: float) -> tuple[RoadLine | None, str] | _Unprepared:
            context = await self._prepare(points[0], covered, radius_km, start_time, log_label="road-line", log_detail=detail)
            if isinstance(context, _Unprepared):
                return context
            prepare_ms, started_line = elapsed_ms(started), start_timer()
            try:
                line = await self._engine.road_line(context, points, drawn)
            except RoutingError:
                line = None
            return line, f"prepare_ms={prepare_ms} line_ms={elapsed_ms(started_line)}"

        found, radius_km = await _widening(reach_beyond(2 * apart, apart) + self._rules.same_place_m / 1000, attempt)
        if isinstance(found, _Unprepared):
            # 混み合いのほかは、押す所を変えれば済むので、道でつなげないのと同じに伝える（生成の文は距離・経由地を直させる）。
            return RoadLineRefusal.BUSY if found is _Unprepared.BUSY else RoadLineRefusal.UNCONNECTED
        line, steps = found
        steps = f"radius_km={radius_km:.1f} {steps}"
        if line is None:
            logger.warning("road-line origin=%s %s -> unconnected %s", _origin_label(points[0]), detail, steps)
            return RoadLineRefusal.UNCONNECTED
        logger.info("road-line origin=%s %s -> length_km=%.1f %s", _origin_label(points[0]), detail, line.length_km, steps)
        return line

    async def _select(self, context: "RoadGraphContext", fixed: "PlacedStops", order: _Order) -> _Selection:
        """寄せた交差点を順に通る道を選び、並べる。"""
        if order.target_km is None and fixed.closes and not order.points.waypoints:
            # 出発地のすぐ隣で折り返すだけの経路しか作れない。
            return _Selection.empty(NOTHING_TO_GENERATE, "destination snapped to the origin")
        sequel = SEARCH_SEQUEL.get(None)
        resume = None if sequel is None else sequel.resume
        if resume is not None and resume.revision != context.road.network.revision:
            raise SequelExpiredError
        selected = await self._engine.select_routes(
            context, fixed, None if order.target_km is None else order.target_km * 1000, order.max_routes,
            None if resume is None else resume.untried)
        # 時間が足りずに何も出せなくても、続きなら、前に出したルートをどこまで磨いたかは残す。
        if sequel is not None and (selected.untried is not None or not selected.out_of_time):
            sequel.left = None if selected.untried is None else SearchLeft(context.road.network.revision, selected.untried)
        first = 0 if resume is None else len(resume.untried.given)
        if selected.out_of_time:
            return _Selection.empty(OUT_OF_TIME_REASON, selected.summary)
        shown = [*selected.renewed.values(), *selected.routes]
        if not shown:
            return _Selection.empty(order.no_routes_reason(fixed.closes), selected.summary)

        def arrange(drafts: list[EvaluatedRoute]) -> list[RouteCandidate]:
            order_of = order_of_length if selected.of_length else order_of_total
            orders, marks = [order_of(route.unit) for route in shown], [route.marks for route in shown]
            # 目標距離がある周回の名前は、エンジンが方位から付けたもの（同じ方位に複数並びうる）。
            name = (None if selected.of_length else WAYPOINT_LOOP_NAME) if fixed.closes else DESTINATION_ROUTE_NAME
            return _label(drafts, orders, marks, kind, name, [*selected.renewed, *range(first, first + len(selected.routes))])

        kind: RouteKind = "loop" if fixed.closes else "destination"
        return _Selection([route.traced for route in shown], arrange, selected.summary, notices=selected.notices, renewed=len(selected.renewed),
                          best={mark: _route_id(kind, rank) for mark, rank in selected.best.items()})

    async def _search(self, context: "RoadGraphContext", order: _Order) -> _Searched:
        """置いた点を道へ寄せる → 道の選び。"""
        end = await self._engine.resolve_end(context, order.points.destination)
        corrected = None if end is None else end.corrected_destination
        started = start_timer()
        try:
            fixed = await self._engine.place_stops(context, order.points.waypoints, end)
        except RoutingError as exc:
            return _Searched(_Selection.empty(UNREACHABLE_POINTS_REASON, f"fixed points failed: {exc}"), corrected, elapsed_ms(started), 0)
        if order.target_km is not None:
            # 寄せたNodeから数えても、ルートが届きうる所が全部入っているか。
            passed = [*fixed.nodes, fixed.end_node]
            require_reach(context, passed, order.reach_km([node_coordinates(context, node) for node in passed], self._rules))
        fixed_ms, started = elapsed_ms(started), start_timer()
        return _Searched(await self._select(context, fixed, order), corrected, fixed_ms, elapsed_ms(started))

    async def _generate(self, origin: Coordinates, start_time: datetime, order: _Order) -> _Generated:
        """探索の生成が通る骨組み: 土台 → 点の寄せと道の選び → 評価と集約 → 並べてラベル。範囲が足りなければ、広げて土台から作り直す。

        1回の生成を、段ごとの所要時間と中間結果の減り方を持つ1行で残す。候補が0件ならWARNINGにする。
        """
        started = start_timer()
        origin_label = _origin_label(origin)

        async def attempt(radius_km: float) -> "tuple[RoadGraphContext, int, _Searched] | _Unprepared":
            context = await self._prepare(
                origin, order.points.placed, radius_km, start_time, log_label="generate", log_detail=order.log_detail)
            if isinstance(context, _Unprepared):
                return context
            return context, elapsed_ms(started), await self._search(context, order)

        found, radius_km = await _widening(self._first_radius_km(origin, order), attempt)
        if isinstance(found, _Unprepared):
            return _Generated([], no_candidates_reason=found.value)
        context, prepare_ms, searched = found
        selection, corrected = searched.selection, searched.corrected_destination
        steps = f"radius_km={radius_km:.1f} prepare_ms={prepare_ms} fixed_ms={searched.fixed_ms} select_ms={searched.select_ms}"
        if not selection.traced:
            logger.warning("generate origin=%s %s -> no candidates %s %s", origin_label, order.log_detail, selection.summary, steps)
            return _Generated([], selection.no_candidates_reason, corrected)

        evaluate_started = start_timer()
        candidates = selection.arrange(await self._engine.evaluate_loops(context, selection.traced, start_time))
        logger.info(
            "generate origin=%s %s -> candidates=%d %s %s evaluate_ms=%d (%s) total_ms=%d",
            origin_label, order.log_detail, len(candidates), selection.summary, steps, elapsed_ms(evaluate_started),
            steps_note(context.evaluate_steps_ms), elapsed_ms(started),
        )
        return _Generated(candidates[selection.renewed:], corrected_destination=corrected, notices=selection.notices,
                          renewed=candidates[:selection.renewed], best=selection.best)

    async def edit(
        self, origin: Coordinates, points: FixedPoints, edit: RouteEdit, max_routes: int, start_time: datetime, target_km: float | None,
    ) -> _Generated:
        """今のルートを1か所変えた（道を変えないときは評価し直した）ルートを候補にする（`services/route_editing.py`）。土台・終点・評価・ラベルは、探索する生成と同じ所を通る。
        `target_km`は元のルートを探した目標距離で、あれば候補を、その目標距離で探した生成と同じ物差し（有効距離1kmあたり）で並べた値にする。"""
        started = start_timer()
        kept = isinstance(edit.change, KeepChange)
        detail = f"change={edit.change.kind} edges={len(edit.edge_ids)}"
        bands = await run_step(edited_bands, edit, partial(self._engine.route_line, edit.edge_ids))

        async def attempt(radius_km: float) -> (
            "tuple[list[tuple[EvaluatedRoute, RouteEditResult | None]] | str, Coordinates | None, RouteKind, list[float] | None] | _Unprepared"
        ):
            context = await self._prepare(
                origin, [*points.placed, *edited_points(edit)], radius_km, start_time,
                covering_edge_ids=(*edit.edge_ids, *edit.base_edge_ids), ride_bands=bands, log_label="edit", log_detail=detail)
            if isinstance(context, _Unprepared):
                return context
            corrected: Coordinates | None = None
            kind: RouteKind = "edited"
            try:
                end = await self._engine.resolve_end(context, points.destination)
                corrected = None if end is None else end.corrected_destination
                if kept and end is not None:
                    kind = "loop" if end.node == context.origin_node else "destination"
                waypoints = passed_points(points.waypoints)
                found = await edited_routes(self._engine, context, edit, waypoints, end, max_routes, start_time)
                units: list[float] | None = None
                if target_km is not None and end is not None and not isinstance(found, str):
                    stops = await self._engine.place_stops(context, waypoints, end)
                    paths = [self._engine.path_of(context, route.edge_ids) for route, _ in found]
                    units = await self._engine.units_of_length(context, stops, paths, target_km * 1000)
                return found, corrected, kind, units
            except RoutingError as exc:
                # 例外の本文は内部の言葉（区間の件数・ノードの地点）なので、ログにだけ残す。
                logger.warning("edit origin=%s %s -> 経路の形が受け取れない: %s", _origin_label(origin), detail, exc)
                return (UNRIDABLE_AGAIN_REASON if kept else UNEDITABLE_REASON), corrected, kind, None

        tried, _ = await _widening(self._first_radius_km(origin, _Order(points, max_routes, target_km)), attempt)
        if isinstance(tried, _Unprepared):
            return _Generated([], no_candidates_reason=tried.value)
        found, corrected, kind, units = tried
        logger.info("edit origin=%s %s -> %s total_ms=%d", _origin_label(origin), detail,
                    found if isinstance(found, str) else f"candidates={len(found)}", elapsed_ms(started))
        if isinstance(found, str):
            return _Generated([], found, corrected)
        # 変更の帯は条件に描いた帯ではないので、帯ごとの値には数えない。
        placed_bands = len(found[0][0].ride_band_km) - len(bands)
        routes = [route for route, _ in found]
        orders = [order_of_total(route.cost_seconds) for route in routes] if units is None else [order_of_length(unit) for unit in units]
        # 軽さは丸める前の値で比べる（並べた値は見せるために丸めてあり、近い2本が同じ値になる）。
        lightness = [route.cost_seconds for route in routes] if units is None else units
        best = {
            "is_lightest": routes[min(range(len(routes)), key=lightness.__getitem__)], "is_fastest": quickest_route(routes),
            "is_least_burden": min(routes, key=lambda route: route.penalty.burden_seconds), "is_shortest": min(routes, key=lambda route: route.distance_km),
        }
        labelled = _label(routes, orders,
                          [{mark for mark, chosen in best.items() if chosen is route} for route in routes], kind,
                          RIDDEN_ROUTE_NAME if kept else EDITED_ROUTE_NAME)
        return _Generated([
            candidate.model_copy(update={"edit": result, "ride_band_km": candidate.ride_band_km[:placed_bands]})
            for candidate, (_, result) in zip(labelled, found, strict=True)
        ], corrected_destination=corrected)

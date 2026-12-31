"""アプリと探し方（`domain/route_finding.py`）の間のつなぎ目。生成もルート編集も、ここから道を選ぶ。

探索の土台（`RoadGraphContext`）から道の値を組み、見つけたルートを評価へ渡す形にする。どのルートを作り・選ぶかはここでは決めない。
"""

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field

import numpy as np

from app.domain.loop_routing import TracedLoop, waypoint_offsets_along
from app.domain.dead_ends import beyond_one_road
from app.domain.fixed_roads import ON_LINE_M, FixedRoad, fixed_road, spelled_out
from app.domain.map_marks import along_line
from app.domain.road_costs import Closed, ClosedAhead, RoadCosts, lightest_through
from app.domain.road_network import edge_key
from app.domain.route import Coordinates, DrawnLine
from app.domain.route_finding import RoadMap, RouteSearch, Untried, measure_of_length
from app.domain.route_measure import MeasuredRoute
from app.domain.route_rules import RouteRules, finish_gap
from app.domain.search_graph import EDGE_VALUE_DTYPE
from app.domain.shortcut_costs import shortcuts_within
from app.domain.stopwatch import elapsed_ms, start_timer, steps_note
from app.infrastructure.processors import usable_processors
from app.services.generation_slots import SEARCH_CUT, SearchCut
from app.services.road_graph_context import PlacedRoad, PlacedStops, RoadGraphContext, cover_hours, leg_turns, legs_along, path_km


@dataclass(frozen=True)
class SelectedRoute:
    traced: TracedLoop
    #: 並べた値（目標距離があれば有効距離1mあたり、無ければ合計の費用の秒）。
    unit: float
    #: 付く印（`domain/route_picking.py: PickedRoute.marks`）。
    marks: frozenset[str] = frozenset()


@dataclass(frozen=True)
class SelectedRoutes:
    routes: list[SelectedRoute]
    of_length: bool
    summary: str
    #: 目標距離のルートが1本も見つからず、前に出したルートも軽くならないうちに、探すのを切り上げたか。
    out_of_time: bool = False
    notices: list[str] = field(default_factory=list)
    #: 続けて探す材料（`domain/route_finding.py: FoundRoutes.untried`）。
    untried: Untried | None = None
    #: 前に出したルートのうち、軽くなったもの（`domain/route_finding.py: FoundRoutes.renewed`）と、印ごとの一番のもの（`FoundRoutes.best`）。
    renewed: dict[int, SelectedRoute] = field(default_factory=dict)
    best: Mapping[str, int] = field(default_factory=dict)


def select_routes(context: RoadGraphContext, stops: PlacedStops, target_m: float | None, max_routes: int,
                  untried: Untried | None = None) -> SelectedRoutes:
    """`stops`を順に通るルートを探して選ぶ。`target_m`は目標距離（指定が無ければNone）。`untried`は前の検索が残した材料で、あればその続きを探す
    （同じ条件・同じ出発時刻の要求で使う）。"""
    started, rules = start_timer(), RouteRules.of(context.tuning)
    places, placed_roads = _places(context, stops)
    prepared = _costs(context, stops, places, placed_roads, target_m, rules)
    if prepared is None:
        return SelectedRoutes([], target_m is not None, "fixed_road=unreachable")
    costs, fixed = prepared
    paths = {k: road.path for k, road in fixed.items()}
    costs_ms, started = elapsed_ms(started), start_timer()
    roads = _road_map(context, costs, places, paths)
    shape_ms = elapsed_ms(started)

    cut = SEARCH_CUT.get(SearchCut())
    with cut.listened() as stopped:
        search = RouteSearch(costs, roads, rules, stops=places, fixed=paths, count=max_routes, finish_gap=finish_gap(context.tuning),
                             workers=usable_processors(), stopped=stopped, showable=cut.showable, untried=untried)
        found = search.routes(target_m)
        out_of_time = target_m is not None and stopped() and not found.routes and not found.renewed
    joined = {placed_roads[k].at: road.joins for k, road in fixed.items()}
    joins = [joined.get(road.at, 0) for road in stops.roads]
    routes = [SelectedRoute(_traced(context, stops, picked.route, joins), picked.route.unit, picked.marks) for picked in found.routes]
    renewed = {index: SelectedRoute(_traced(context, stops, route, joins), route.unit, frozenset()) for index, route in found.renewed.items()}
    summary = f"made={found.made} picked={len(routes)} renewed={len(renewed)} costs_ms={costs_ms} shape_ms={shape_ms} {steps_note(found.steps_ms)}"
    return SelectedRoutes(routes, found.of_length, summary, out_of_time, found.notices, found.untried, renewed, found.best)


def units_of_length(context: RoadGraphContext, stops: PlacedStops, paths: Sequence[Sequence[int]], target_m: float) -> list[float] | None:
    """出発地から`stops`を順に通るルート`paths`（区間の番号の列）の、目標距離`target_m`で道を選んだ時（`select_routes`）に並べる値
    （有効距離1mあたりの費用の秒）。経由地の道をつなげない・通れない所がある・有効距離が残らないルートがあれば、None。"""
    rules = RouteRules.of(context.tuning)
    places, placed_roads = _places(context, stops)
    prepared = _costs(context, stops, places, placed_roads, target_m, rules)
    if prepared is None:
        return None
    costs, fixed = prepared
    fixed_paths = {k: road.path for k, road in fixed.items()}
    measured = measure_of_length(costs, _road_map(context, costs, places, fixed_paths), rules, spelled_out(costs, places, fixed_paths), target_m,
                                 paths, usable_processors())
    # 有効距離が残らないルートの単位は無限大で、並べる値にならない。
    units = [route.unit for route in measured if route is not None and math.isfinite(route.unit)]
    return units if len(units) == len(measured) else None


def _costs(context: RoadGraphContext, stops: PlacedStops, places: list[int], placed_roads: dict[int, PlacedRoad], target_m: float | None,
           rules: RouteRules) -> tuple[RoadCosts, dict[int, FixedRoad]] | None:
    """道を選ぶ時の道の値と、経由地の道が走る間（間の番号→道）。経由地の道をつなげなければNone。"""
    begins = 0.0 if not stops.ridden else legs_along(context, stops.ridden)[2]
    first = _road_costs(context, begins, begins)
    built = {k: fixed_road(first, road.pressed, _on_line(context, first, road.line, ON_LINE_M)) for k, road in placed_roads.items()}
    fixed = {k: road for k, road in built.items() if road is not None}
    if len(fixed) < len(built):
        return None
    costs = _road_costs(context, begins, _hours_ahead(context, first, begins, places, {k: road.path for k, road in fixed.items()}, target_m, rules))
    if context.composer.avoided_scale is not None:
        # 今の道を避けて選び直す時は、避ける分を掛けた重さで量って選ぶ。本当の重さで選ぶと、今の道がいつも一番軽くなる。
        costs = costs.leaned(context.composer.avoided_scale)
    if stops.ridden:
        costs = costs.after(stops.ridden[-1])
    return costs, fixed


def _road_map(context: RoadGraphContext, costs: RoadCosts, places: list[int], fixed: dict[int, np.ndarray]) -> RoadMap:
    road, rows = context.road, context.road.rows[context.lazy_graph.edge_rows]
    graph = context.lazy_graph
    road_of_edge = edge_key(road.network.edge_way_id[rows], road.network.edge_segment[rows])
    return RoadMap(
        context.shapes, lambda: shortcuts_within(road.network, rows),
        None if road.network.within(context.area) else np.flatnonzero(context.outside[graph.edge_to]),
        beyond_one_road(graph.edge_from, graph.edge_to, road_of_edge, context.passable, context.outside, spelled_out(costs, places, fixed)))


def _places(context: RoadGraphContext, stops: PlacedStops) -> tuple[list[int], dict[int, PlacedRoad]]:
    """道を選ぶ所の始まりから終点まで、順に通る交差点と、経由地の道が走る間（間の番号→道）。続けて同じ交差点へ寄った点は1つにする（同じ交差点
    どうしを結ぶと、出て戻る道になる）。経由地の道の始まりと終わりは、同じ交差点でも1つにしない。押した点がどれも同じ交差点へ寄った道は、その交差点を
    通る点とする。"""
    starts = {road.at: road for road in stops.roads if len(set(road.pressed)) > 1}
    passed, roads = [int(context.lazy_graph.edge_to[stops.ridden[-1]]) if stops.ridden else stops.nodes[0]], {}
    for index, node in enumerate(stops.nodes[1:], start=1):
        if index - 1 in starts:
            roads[len(passed) - 1] = starts[index - 1]
        elif node == passed[-1]:
            continue
        passed.append(node)
    if len(passed) > 1 and passed[-1] == stops.end_node:
        passed.pop()
    return [*passed, stops.end_node], roads


def _on_line(context: RoadGraphContext, costs: RoadCosts, line: Sequence[Coordinates], half_m: float) -> np.ndarray:
    """区間ごとの、線`line`から`half_m`の中を、引いた向きへ進む区間か。"""
    lat, lon = context.node_lat, context.node_lon
    ends = (lat[costs.edge_from], lon[costs.edge_from], lat[costs.edge_to], lon[costs.edge_to])
    begin, finish = along_line(line, half_m, ends, costs.length_m)
    return finish > begin


def connected_road(context: RoadGraphContext, pressed: Sequence[int], drawn: Sequence[DrawnLine]) -> FixedRoad | None:
    """押した点を寄せた交差点`pressed`を順に、走り始める時刻に通れる道でつなぐ。直すために引いた線`drawn`があれば、その線に沿う道を通る。
    つなげなければNone。"""
    costs = _road_costs(context, 0.0, 0.0)
    on_line = np.zeros(len(costs.length_m), dtype=bool)
    for line in drawn:
        on_line |= _on_line(context, costs, line.line, line.half_m)
    return fixed_road(costs, pressed, on_line)


def _traced(context: RoadGraphContext, stops: PlacedStops, route: MeasuredRoute, road_joins: list[int]) -> TracedLoop:
    path = [*stops.ridden, *route.path]
    graph = context.lazy_graph
    # 周回の名前は、出発地から見た、ルート全体の重心の方位。
    away = np.arctan2(route.x.mean() - route.x[0], route.y.mean() - route.y[0])
    bearing = round(float(np.degrees(away)) % 360) if stops.closes else None
    return TracedLoop(bearing=bearing, distance_km=path_km(context, path), data=path, leg_of_edge=legs_along(context, path)[0],
                      waypoint_offsets=waypoint_offsets_along([stops.nodes[0], *graph.edge_to[path].tolist()], stops.waypoint_nodes),
                      road_joins=road_joins)


def _hours_ahead(context: RoadGraphContext, first: RoadCosts, begins: float, places: list[int], fixed: dict[int, np.ndarray],
                 target_m: float | None, rules: RouteRules) -> float:
    """道の値を用意する、出発からの時間。目標距離があれば一番長いルートを平均の速さで、点を置いていれば（目標距離では着けない時に選ぶ）か目標距離が
    無ければ一番軽い道を、走り終えるまで。`first`は走り始めの刻みだけの道の値、`fixed`は決まった道の走る間（間の番号→区間の並び）。"""
    cover_hours(context, begins)
    seconds, passable = context.legs[-1].travel_seconds_lazy, np.isfinite(context.legs[-1].travel_seconds_lazy)
    ahead = 0.0
    if target_m is not None:
        ahead = rules.longest_m(target_m) * float(seconds[passable].sum() / context.statics.edge_length_m[passable].sum()) / 3600
        if len(set(places)) == 1 and not fixed:
            return begins + ahead
    legs, _ = lightest_through(first.by_seconds(), places, fixed=fixed)
    return begins + max(ahead, sum(float(seconds[leg].sum()) for leg in legs) * (1 + rules.margin) / 3600)


def _road_costs(context: RoadGraphContext, begins: float, hours: float) -> RoadCosts:
    """`begins`時間後に走り始め、`hours`時間後までに通る道の値。その場で折り返すつながりは、曲がる所の並びに無いので足す。"""
    cover_hours(context, hours)
    first = int(np.searchsorted(context.leg_ends, begins, side="right"))
    legs, composer = context.legs[first:], context.composer
    turns, reverse = context.turn_structure, np.asarray(context.statics.reverse_edge, dtype=np.int64)
    uturn = float(composer.transition_costs(np.zeros(1), np.ones(1))[0])
    turned = np.flatnonzero(reverse >= 0)
    added = turned[turns.transitions_between(turned, reverse[turned]) < 0]
    # 足すつながりは、それぞれの区間の並びの最後へ入れる。
    at = np.asarray(turns.indptr, dtype=np.int64)[added + 1]
    by_turn = np.asarray(context.transition_cost, dtype=np.float64)
    turn_seconds = np.asarray(turns.turn_seconds, dtype=np.float64)
    scales = np.stack([composer.cost_scale_of(leg) for leg in legs])
    turn_cost, turn_burden, momentum_seconds = np.empty((3, len(legs), len(by_turn) + len(added)), dtype=EDGE_VALUE_DTYPE)
    for index, leg in enumerate(legs):
        blocked = by_turn + leg.momentum_cost
        turn_burden[index] = np.insert(blocked - turn_seconds - scales[index][turns.target_state] * leg.momentum_seconds, at, uturn)
        blocked[leg_turns(context, leg)] = np.inf
        turn_cost[index] = np.insert(blocked, at, uturn)
        momentum_seconds[index] = np.insert(leg.momentum_seconds, at, 0.0)
    cost, seconds = (np.stack([getattr(leg, name) for leg in legs]).astype(np.float64) for name in ("cost_lazy", "travel_seconds_lazy"))
    finite = np.where(np.isfinite(seconds), seconds, 0.0)
    return RoadCosts(
        indptr=np.asarray(turns.indptr, dtype=np.int64) + np.searchsorted(added, np.arange(turns.state_count + 1)),
        target_state=np.insert(turns.target_state, at, reverse[added]),
        edge_from=turns.edge_from, edge_to=turns.edge_to, length_m=context.statics.edge_length_m, reverse_edge=reverse,
        cost=cost, seconds=seconds, burden=np.where(np.isfinite(cost), np.where(np.isfinite(cost), cost, 0.0) - scales * finite, 0.0),
        turn_cost=turn_cost, turn_seconds=np.insert(turn_seconds, at, 0.0), turn_burden=turn_burden, momentum_seconds=momentum_seconds,
        uturn_cost=uturn, step_ends=(np.array(context.leg_ends[first:-1]) - begins) * 3600,
        closed=ClosedAhead(lambda seconds: _closed(context, begins, begins + seconds / 3600, turns.state_count, at), (hours - begins) * 3600))


def _closed(context: RoadGraphContext, begins: float, until: float, edges: int, at: np.ndarray) -> tuple[Closed, Closed]:
    """`begins`時間後に走り始める時の、`until`時間後までに着く時刻で通れない区間と曲がり。`at`は、曲がる所の並びに足したつながりの位置。"""
    turns, closings = context.turn_structure, context.composer.closings(until)
    count = len(turns.target_state) + len(at)
    if closings is None:
        return Closed.never(), Closed.never()
    states = context.composer.lazy_rows(closings.turns)
    found = np.asarray(turns.transitions_between(states[:, 0], states[:, 1]), dtype=np.int64)
    known = found >= 0
    return (Closed.of(edges, context.composer.lazy_rows(closings.rows), (closings.begin - begins) * 3600, (closings.end - begins) * 3600),
            Closed.of(count, found[known] + np.searchsorted(at, found[known], side="right"),
                      (closings.turn_begin[known] - begins) * 3600, (closings.turn_end[known] - begins) * 3600))

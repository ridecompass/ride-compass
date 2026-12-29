"""置いた点をつないだ道の先（最後に置いた点から終点まで）の道を選び、候補の経路を決める。

長さの指定があってもなくても同じ流れで選ぶ: 組んだ道を軽い順の1本の列から取り出し、軽いものから決まり（`domain/route_rules.py`）に
合うかを確かめて採る。採ったあとに道は変えない。

道の組み方と、軽さの測り方は、長さの指定で変わる。指定があれば、途中の点を短い道でつないで目標±許容の長さの道を組み、1mあたりの費用で
比べる（`_Selector.loops`）。無ければ、途中の点を置かない一番軽い道を必ず採り、残りは途中の点を1つ置いて、合計の費用で比べる（`_Selector.one_relay`）。
"""

import heapq
import itertools
import math
from collections.abc import Generator
from concurrent.futures import ThreadPoolExecutor
from contextlib import suppress
from dataclasses import dataclass, field
from functools import cached_property, partial

import numpy as np

from app.domain.connectivity import nodes_reached_without_retracing
from app.domain.geo import haversine_distance_km_array, plane_m, to_coordinate_units
from app.domain.loop_routing import TracedLoop
from app.domain.road_network import outlines_of
from app.domain.route_halves import LoopQueue, link_cells
from app.domain.route_joining import join_at_nodes, joined_path, well_travelled_nodes
from app.domain.route_rules import DetourCheck, LegWeights, Piece, RoadUse, RouteRules
from app.domain.route_search import (
    LengthBand,
    alternative_cost_limit,
    loop_bearing,
    order_by_cost_per_km,
    relay_separation_km,
    reverse_leg_assignment,
    spaced_in_order,
)
from app.domain.routing import Entries, SearchTree, build_tree, shortest_lengths_to
from app.domain.search_graph import SEARCH_INDEX_DTYPE, kernel_array
from app.domain.shortcut_table import LightestCosts, PointLinks, ShortcutTable, links_between
from app.domain.stopwatch import add_elapsed_ms, start_timer, steps_note
from app.services.road_graph_context import (
    FixedLegs,
    LastStep,
    RoadGraphContext,
    destination_states,
    leg_between,
    leg_entries,
    leg_transitions,
    legs_of_length,
    node_coordinates,
    origin_states,
    path_km,
    seconds_per_m,
    shape_of_path,
    shortest_edges,
)

#: 並べて走らせるスレッドの数。
_WORKERS = 2
#: 途中の点を結ぶ道の長さの上限（mと、目標の長さに対する割合の大きいほう）。橋や峠までの間に途中の点が無い所も、1本で越えられる長さ。
_LINK_MAX_M, _LINK_MAX_RATIO = 6000.0, 0.2
#: 途中の点から周りの区間までの費用を持っておく道のり（遠回りを見る区間の長さに対する割合と、上限のm）。長いほど遠回りを早く見つけるが、
#: 使うメモリは道のりの2乗で増える。
_REACH_RATIO, _REACH_MAX_M = 1.2, 5400.0
#: 直線距離で木を止めるとき、球面の計算の端数で届くはずの点を落とさないための割り引き。
_STRAIGHT_MARGIN = 0.999


@dataclass(frozen=True)
class SelectedRoutes:
    """選んだ経路と、常時のサマリログへ載せる減り方と所要時間。"""

    traced: list[TracedLoop]
    summary: str
    # 所要時間が最短の経路（基準線）。長さの指定が無く、終点が出発地と違うときだけ求め、道が無ければNone。
    fastest: TracedLoop | None = None


@dataclass(frozen=True)
class _Path:
    """列に並べる候補1本: 出発地から終点までの区間と、そのレグ。"""

    edges: np.ndarray
    legs: np.ndarray
    # 経路全体の費用と長さ。
    cost: float
    length_m: float
    pieces: tuple[Piece, ...]
    # `pieces`のうち、アプリが道を選ぶ部分。
    chosen: int
    # レグの替わる途中の点の位置（`edges`の区間の数）。途中の点を置かない道はNone。
    joint: int | None
    waypoint_offsets: list[int]
    backwards: bool = False


#: 確かめた結果: 採ったか・遠回りで断ったなら、確かめた部品とその場所（経路の区間の範囲）。
_Verdict = tuple[bool, tuple[DetourCheck, int, int] | None]
#: 組んだ道を、鍵の軽い順に1本ずつ出すもの。次を出す前に、出した道を確かめた結果を受け取る。
_Paths = Generator[tuple[float, _Path], _Verdict, None]


@dataclass
class _Tally:
    """段ごとの数と所要時間。"""

    counts: dict[str, int] = field(default_factory=dict)
    steps_ms: dict[str, int] = field(default_factory=dict)

    def add(self, name: str, count: int = 1) -> None:
        self.counts[name] = self.counts.get(name, 0) + count

    def note(self) -> str:
        return " ".join(f"{name}={count}" for name, count in self.counts.items()) + f" ({steps_note(self.steps_ms)})"


class _Selector:
    """1回の生成の、道の選び。"""

    def __init__(
        self, context: RoadGraphContext, fixed: FixedLegs, band: LengthBand | None, max_routes: int,
    ):
        self.context, self.fixed, self.band, self.max_routes = context, fixed, band, max_routes
        self.tally = _Tally()
        started = start_timer()
        first = len(fixed.segments)
        context.legs[first:] = (
            [leg_between(context, first, fixed.last_node, fixed.end_node, fixed.length_m)] if band is None
            else legs_of_length(context, first, fixed.last_node, fixed.end_point, fixed.length_m, band.target_km))
        self._out, self._in = first, len(context.legs) - 1
        graph, statics = context.lazy_graph, context.statics
        self._node_count = graph.node_count
        self._length_m = statics.edge_length_m
        # 途中の点ごとに何度もJITへ渡すので、型を先に揃えておく。
        self._edge_from = kernel_array(graph.edge_from, SEARCH_INDEX_DTYPE)
        self._edge_to = kernel_array(graph.edge_to, SEARCH_INDEX_DTYPE)
        self._costs = [leg.cost_lazy for leg in context.legs]
        # 道を選ぶ部分で通れる区間（この部分のレグは、どれも同じ時間帯で規制を判定する）。
        self._passable = np.isfinite(self._costs[self._in])
        self._turns = leg_transitions(context, [])
        add_elapsed_ms(self.tally.steps_ms, "legs", started)
        started = start_timer()
        # 道を選ぶ部分では、行き止まりへ入らず、同じ道をすぐ戻らない。
        self._through = nodes_reached_without_retracing(
            statics.csr, self._passable, context.accessible, [fixed.last_node, fixed.end_node])
        self._slim = leg_transitions(context, [self._out, self._in]).without_returning(
            graph.edge_from, graph.edge_to, statics.reverse_edge, self._through)
        self._entries = self._through_entries(leg_entries(context, fixed.last_node, fixed.last_step, self._out))
        self._fixed_edges = np.array(fixed.edges, dtype=np.int32)
        self._fixed_legs = np.array(fixed.leg_of_edge, dtype=np.int64)
        self._fixed_cost = self._path_cost(self._fixed_edges, self._fixed_legs)
        add_elapsed_ms(self.tally.steps_ms, "network", started)

    def _through_entries(self, entries: Entries) -> Entries:
        kept = self._through[self.context.lazy_graph.edge_to[entries.states]]
        return Entries.of(entries.states[kept], entries.cost[kept])

    def _path_cost(self, edges: np.ndarray, legs: np.ndarray) -> float:
        """経路の費用。通れない区間か、前後のどちらかのレグが禁止する曲がりがあれば無限大。"""
        if len(edges) == 0:
            return 0.0
        total = float(self._turns.costs_along(edges).sum(dtype=np.float64))
        for leg in np.unique(legs).tolist():
            total += float(self._costs[leg][edges[legs == leg]].sum(dtype=np.float64))
        for left, right in set(zip(legs[:-1].tolist(), legs[1:].tolist(), strict=True)):
            allowed = leg_transitions(self.context, [left, right])
            turns = (legs[:-1] == left) & (legs[1:] == right)
            if allowed is not self._turns and not np.isfinite(allowed.costs_along(edges)[turns]).all():
                return math.inf
        return total

    # --- 木 ---

    def grow(self, cost_limit: float) -> None:
        """終点への木と、最後に置いた点からの木を張る。長さの指定があれば、そこを通って上限の長さに収まりうる所まで広げる。"""
        started = start_timer()
        context, fixed, graph = self.context, self.fixed, self.context.lazy_graph
        nowhere = np.zeros(self._node_count)
        limit_m, straight_m, home_m = np.inf, nowhere, nowhere
        if self.band is not None:
            limit_m = self.band.upper_m - fixed.length_m
            straight_m = haversine_distance_km_array(
                context.node_lat, context.node_lon, node_coordinates(context, fixed.last_node)) * 1000 * _STRAIGHT_MARGIN
            home_m = self._home_m = shortest_lengths_to(
                context.statics.csr.arriving, graph.edge_from, self._length_m, self._passable, fixed.end_node, limit_m)
        into_end = destination_states(context.statics, fixed.end_node)
        into_end = into_end[self._through[graph.edge_from[into_end]]]

        def before() -> SearchTree:
            return build_tree(
                self._slim, self._costs[self._out], self._length_m, self._entries, graph.edge_to, self._node_count,
                beyond_m=home_m, limit_m=limit_m, cost_limit=cost_limit)

        def after() -> SearchTree:
            return build_tree(
                self._slim.reversed, self._costs[self._in], self._length_m, Entries.of(into_end), graph.edge_from,
                self._node_count, beyond_m=straight_m, limit_m=limit_m, cost_limit=cost_limit)

        with ThreadPoolExecutor(_WORKERS) as pool:
            growing = pool.submit(before)
            self.after = after()
            self.before = growing.result()
        self._candidates = self._through & np.isfinite(self.before.node_cost) & np.isfinite(self.after.node_cost)
        self._candidates[[fixed.last_node, fixed.end_node]] = False
        add_elapsed_ms(self.tally.steps_ms, "trees", started)

    @cached_property
    def _weights(self) -> dict[int, LegWeights]:
        """レグの添字→遠回りを確かめる重み。道を選ぶ部分のレグは、長さの指定があれば近道の表から費用を引き、無ければ木の費用から
        下界を出して探す。

        木が途中で止まっていると、届いていない区間の費用は`settled_cost`以上としか分からない。そこで頭打ちにした費用も、道を進んで増える
        分は実際の費用を超えないので、下界のままになる。"""
        context, per_m, before = self.context, seconds_per_m(self.context), self.before
        weights = {leg: LegWeights(self._costs[leg], leg_transitions(context, [leg]), per_m) for leg in range(self._out)}
        if self.band is not None:
            lightest = LightestCosts(self._table, context.statics.csr)
            for leg, inbound in ((self._out, False), (self._in, True)):
                weights[leg] = LegWeights(
                    self._costs[leg], self._slim, per_m,
                    lightest=partial(lightest.to, edge_cost=self._costs[leg], inbound=inbound))
            return weights
        from_start = -np.minimum(before.state_cost, before.settled_cost)

        def by_start(goal: int) -> tuple[np.ndarray, float] | None:
            reach = min(float(before.node_cost[goal]), before.settled_cost)
            return (from_start, reach) if math.isfinite(reach) else None

        weights[self._out] = LegWeights(self._costs[self._out], self._slim, per_m, by_start)
        return weights

    # --- 組む ---

    def relay_points(self, band: LengthBand) -> np.ndarray:
        """途中の点（Nodeの番号）。最初は最後に置いた点で、終点が違えば次が終点。"""
        graph, context, before, after = self.context.lazy_graph, self.context, self.before, self.after
        nodes = np.flatnonzero(self._candidates)
        nodes = nodes[self.fixed.length_m + before.node_length_m[nodes] + after.node_length_m[nodes] <= band.upper_m]
        nodes = well_travelled_nodes(before, after, graph.edge_from, graph.edge_to, context.node_lat, context.node_lon, nodes)
        nodes = nodes[order_by_cost_per_km(
            nodes, before.node_cost[nodes] + after.node_cost[nodes], before.node_length_m[nodes] + after.node_length_m[nodes])]
        spaced = spaced_in_order(
            context.node_lat[nodes], context.node_lon[nodes], relay_separation_km(band.target_km, context.tuning))
        return np.concatenate([list(dict.fromkeys([self.fixed.last_node, self.fixed.end_node])), nodes[spaced]]).astype(np.int64)

    def links(self, points: np.ndarray, rules: RouteRules, band: LengthBand) -> PointLinks | None:
        """途中の点`points`を結ぶ道と、点から周りの区間までの費用。長さの幅`band`に収まる道が無ければNone。"""
        context, graph, fixed, length_m, csr = self.context, self.context.lazy_graph, self.fixed, self._length_m, self.context.statics.csr
        outbound, inbound = self._costs[self._out], self._costs[self._in]
        room_m = band.upper_m - fixed.length_m
        usable = self._through[graph.edge_from] & self._through[graph.edge_to] & np.isfinite(outbound) & np.isfinite(inbound)
        # 向きを逆に見れば、点から出る区間の一覧が、点へ着く区間の一覧になる。
        away_m = shortest_lengths_to((csr.indptr, np.arange(len(length_m))), graph.edge_to, length_m, usable, fixed.last_node, room_m)
        usable &= away_m[graph.edge_from] + length_m + self._home_m[graph.edge_to] <= room_m
        if not usable.any():
            return None
        self._table = ShortcutTable.of(
            context.road.network, context.road.rows[graph.edge_rows], usable, self._slim, outbound, inbound)
        reach_m = min(rules.detour_window_m * _REACH_RATIO, _REACH_MAX_M)
        return links_between(
            self._table, self._slim, points, csr, graph.edge_from, length_m, outbound, inbound,
            plane_m(context.node_lat, context.node_lon, context.origin),
            (to_coordinate_units(context.node_lon), to_coordinate_units(context.node_lat)),
            max(_LINK_MAX_M, band.target_m * _LINK_MAX_RATIO),
            reach_m * float(np.median(outbound[usable] / np.maximum(length_m[usable], 1.0))))

    def loops(self, rules: RouteRules, band: LengthBand) -> _Paths:
        """途中の点を短い道でつないだ、帯`band`の長さの道を、1mあたりの費用の軽い順に出す。"""
        context, graph, fixed, tally = self.context, self.context.lazy_graph, self.fixed, self.tally
        started = start_timer()
        points = self.relay_points(band)
        links = self.links(points, rules, band)
        if links is None or not len(links.start_point):
            return
        tally.add("relays", len(points))
        tally.add("links", len(links.start_point))
        add_elapsed_ms(tally.steps_ms, "links", started)
        started = start_timer()
        used = np.unique(links.edges)
        latitudes, longitudes, elevations_m, counts = outlines_of(context.road.network, context.road.rows[graph.edge_rows[used]])
        cells = link_cells(links, used, *plane_m(latitudes, longitudes, context.origin), elevations_m, counts, rules.same_place_m)
        start_cost = np.full(len(self._length_m), np.inf)
        start_cost[self._entries.states] = self._entries.cost + self._fixed_cost
        queue = LoopQueue(
            links, self._slim, (self._costs[self._out], self._costs[self._in]), self._length_m, start_cost, int(np.argmax(points == fixed.end_node)),
            cells, band, fixed.length_m, rules, self.max_routes, graph.edge_from, graph.edge_to, new_ground=fixed.closes)
        add_elapsed_ms(tally.steps_ms, "loops", started)
        while (candidate := queue.next()) is not None:
            path = self.chosen_path(candidate.edges, candidate.joint_edge)
            # 費用が無限大なら、レグの替わる所か、最後に置いた点を出る所で、曲がれない。
            kept, detour = (yield candidate.key, path) if math.isfinite(path.cost) else (False, None)
            if kept:
                queue.keep(candidate)
            elif detour is None:
                queue.drop(candidate)
            else:
                check, start, stop = detour
                before = path.pieces[path.chosen].start
                queue.reject(candidate, start - before, stop - before, check.bypass(start, stop))

    def chosen_path(self, chosen: np.ndarray, joint: int | None) -> _Path:
        """置いた点をつないだ道に、選んだ道`chosen`を継いだ経路。`chosen`の`joint`番目の区間から、離れるレグが終点へ着くレグへ替わる。"""
        start = len(self._fixed_edges)
        edges = np.concatenate([self._fixed_edges, chosen.astype(np.int32)])
        legs = np.full(len(edges), self._in, dtype=np.int64)
        legs[:len(edges) if joint is None else start + joint] = self._out
        legs[:start] = self._fixed_legs
        pieces = [Piece(a, b, lightest=True) for a, b in itertools.pairwise([0, *self.fixed.waypoint_offsets])]
        return _Path(edges, legs, self._path_cost(edges, legs), float(self._length_m[edges].sum()),
                     (*pieces, Piece(start, len(edges), lightest=False)), len(pieces), None if joint is None else start + joint,
                     self.fixed.waypoint_offsets)

    def one_relay(self, cost_limit: float, rules: RouteRules) -> _Paths:
        """途中の点を1つ置く道を、費用の軽い順に出す。断っても採っても、次に出す道は変わらない。"""
        started = start_timer()
        nodes, cost = join_at_nodes(np.flatnonzero(self._candidates), self._slim, self._edge_from, self._edge_to, self._length_m, rules.join_m,
                                    self.before, self.after)
        self.tally.add("one_relay", int(np.count_nonzero(cost <= cost_limit)))
        add_elapsed_ms(self.tally.steps_ms, "one_relay", started)
        for i in np.argsort(cost, kind="stable").tolist():
            if cost[i] > cost_limit:
                return
            yield self._fixed_cost + float(cost[i]), self.chosen_path(*joined_path(int(nodes[i]), self.before, self.after))

    def lightest(self) -> _Path | None:
        """途中の点を置かない、一番軽い道。"""
        edges = shortest_edges(self.context, self._out, self.fixed.last_node, self.fixed.end_node, self.fixed.last_step)
        if edges is None:
            return None
        return self.chosen_path(np.array(edges, dtype=np.int32), None)

    def turned_around(self, path: _Path) -> _Path | None:
        """経由地が1つの周回を逆に回った経路。逆に通れない所があればNone。置いた経由地が2つ以上なら、逆に回ると置いた順に通らない。
        もう決まっている道を先に走る経路も、逆に回すとその道が変わる。

        逆に回ると道ごとの通る時刻が入れ替わるので、どのレグの時間帯の規制も禁じない道だけにする。"""
        if self.fixed.ridden or not self.fixed.closes or len(self.fixed.segments) != 1:
            return None
        edges = self.context.statics.reverse_edge[path.edges][::-1]
        if (edges < 0).any():
            return None
        allowed = leg_transitions(self.context, range(len(self._costs)))
        if not all(np.isfinite(cost[edges]).all() for cost in self._costs) or not np.isfinite(allowed.costs_along(edges)).all():
            return None
        legs = np.array(reverse_leg_assignment(path.legs.tolist()), dtype=np.int64)
        cost = self._path_cost(edges, legs)
        count = len(edges)
        waypoint = count - path.waypoint_offsets[0]
        return _Path(edges.astype(np.int32), legs, cost, path.length_m, (Piece(0, waypoint, False), Piece(waypoint, count, False)), 0,
                     None if path.joint is None else count - path.joint, [waypoint], backwards=True)

    # --- 確かめる ---

    def road_use(self, path: _Path, rules: RouteRules) -> RoadUse:
        """アプリが道を選ぶ部分が通る所。"""
        chosen = path.pieces[path.chosen]
        shape = shape_of_path(self.context, path.edges[chosen.start:chosen.stop])
        return RoadUse.of(*shape, self.context.origin, rules.same_place_m)

    def detour_in(self, path: _Path, rules: RouteRules) -> tuple[DetourCheck, int, int] | None:
        """経路の、遠回りの場所（確かめた部品と、区間の範囲）。無ければNone。"""
        context, graph = self.context, self.context.lazy_graph
        weights, entries = self._weights, self._entries
        if path.backwards:
            # 木は逆に回るレグの向きで張っていないので、下界に使えない。
            per_m = seconds_per_m(context)
            weights = {leg: LegWeights(cost, self._slim if leg >= self._out else leg_transitions(context, [leg]), per_m)
                       for leg, cost in enumerate(self._costs)}
            entries = self._through_entries(Entries.of(origin_states(context.statics, context.origin_node)))
        check = DetourCheck(context.search, weights, self._turns, graph.edge_from, graph.edge_to, self._length_m, path.edges,
                            path.legs, path.pieces, path.chosen, entries, rules)
        # 途中の点を1つ置く道は、途中の点をまたがない区間が木の道の一部なので、そこは一番軽い。
        whole = path.backwards or self.band is not None
        found = check.find_detour(check.everywhere if whole or path.joint is None else check.crossing(path.joint), path.joint)
        return None if found is None else (check, *found)

    # --- 選ぶ ---

    def select(self) -> list[_Path]:
        lightest = None
        if self.band is not None:
            base_m, cost_limit = self.band.target_m, math.inf
        else:
            lightest = self.lightest()
            if lightest is None:
                return []
            base_m = lightest.length_m - self.fixed.length_m
            cost_limit = alternative_cost_limit(lightest.cost - self._fixed_cost, self.context.tuning)
        rules = RouteRules.of(base_m, self.context.tuning)
        taken = _Taken(self, rules)
        if lightest is not None:
            taken.keep(lightest)
            if taken.full:
                return taken.paths
        self.grow(cost_limit)
        self._run_queue(taken, self.one_relay(cost_limit, rules) if self.band is None else self.loops(rules, self.band))
        return taken.paths

    def _run_queue(self, taken: "_Taken", source: _Paths) -> None:
        """組んだ道と、それを逆に回った道を鍵の軽い順に見て、採れるものを`taken`へ採る。列の先頭が、採った一番重いものより重くなったら
        止める。"""
        queue: list[tuple[float, int, _Path]] = []
        order = itertools.count()
        # 最後に組んだ道を逆に回った道と、それを採ったか。同じ所を走るので、採れば組んだ道も採ったものとして返す。
        turned: _Path | None = None
        turned_kept = False

        def push(found: tuple[float, _Path]) -> None:
            nonlocal turned, turned_kept
            key, path = found
            heapq.heappush(queue, (key, next(order), path))
            turned, turned_kept = self.turned_around(path), False
            if turned is not None:
                # 同じ道を走るので、長さで割った鍵も費用に比例する。
                heapq.heappush(queue, (key * turned.cost / path.cost, next(order), turned))

        with suppress(StopIteration):
            push(next(source))
        started = start_timer()
        while queue:
            key, _, path = heapq.heappop(queue)
            if key >= taken.worst:
                break
            kept, detour = taken.consider(path, key)
            if path is turned:
                turned_kept = kept
            if not path.backwards and not taken.full:
                with suppress(StopIteration):
                    push(source.send((kept or turned_kept, detour)))
        add_elapsed_ms(self.tally.steps_ms, "queue", started)

    def traced(self, path: _Path) -> TracedLoop:
        context, bearing = self.context, None
        if self.fixed.closes and self.band is not None:
            chosen = path.pieces[path.chosen]
            at_m = np.concatenate([[0.0], np.cumsum(self._length_m[path.edges[chosen.start:chosen.stop]])])
            # 道を選ぶ部分の真ん中に一番近いNode（区間が始まる所）。
            middle = path.edges[chosen.start + int(np.argmin(np.abs(at_m[:-1] - at_m[-1] / 2)))]
            bearing = loop_bearing(context.origin, node_coordinates(context, int(context.lazy_graph.edge_from[middle])))
        edges = path.edges.tolist()
        return TracedLoop(bearing=bearing, distance_km=path_km(context, edges), data=edges, leg_of_edge=path.legs.tolist(),
                          waypoint_offsets=list(path.waypoint_offsets))


class _Taken:
    """採った経路。列の鍵には見込みが混ざるので、あとから軽い道が来ることがある。似た道どうしと、本数が埋まったあとは、軽いほうを残す。"""

    def __init__(self, selector: _Selector, rules: RouteRules):
        self._selector, self._rules = selector, rules
        self._kept: list[tuple[float, _Path, RoadUse]] = []
        self._seen: set[bytes] = set()

    @property
    def paths(self) -> list[_Path]:
        return [path for _, path, _ in self._kept]

    @property
    def full(self) -> bool:
        return len(self._kept) >= self._selector.max_routes

    @property
    def worst(self) -> float:
        return max(key for key, _, _ in self._kept) if self.full else math.inf

    def keep(self, path: _Path) -> None:
        """確かめずに採り、入れ替えない（途中の点を置かない一番軽い道）。"""
        self._kept.append((-math.inf, path, self._selector.road_use(path, self._rules)))

    def consider(self, path: _Path, key: float) -> _Verdict:
        """決まりに合えば採る。"""
        selector, rules, tally = self._selector, self._rules, self._selector.tally
        roads = path.edges.tobytes()
        if roads in self._seen or key >= self.worst:
            return False, None
        self._seen.add(roads)
        tally.add("examined")
        use = selector.road_use(path, rules)
        if use.repeated_m > rules.retrace_max_m:
            tally.add("retraced")
            return False, None
        # 軽いほうから見て、軽い道と似ていれば断る。重い道だけと似ていれば、入れ替える。
        similar = []
        for kept in sorted(self._kept, key=lambda kept: kept[0]):
            if use.overlap_ratio(kept[2]) > rules.max_overlap_ratio:
                if kept[0] <= key:
                    tally.add("similar")
                    return False, None
                similar.append(kept)
        started = start_timer()
        detour = selector.detour_in(path, rules)
        add_elapsed_ms(tally.steps_ms, "detour_check", started)
        if detour is not None:
            tally.add("detours")
            return False, detour
        replaced = similar or ([max(self._kept, key=lambda kept: kept[0])] if self.full else [])
        self._kept = [kept for kept in self._kept if all(kept is not old for old in replaced)] + [(key, path, use)]
        return True, None


def select_routes(context: RoadGraphContext, fixed: FixedLegs, band: LengthBand | None, max_routes: int) -> SelectedRoutes:
    """最後に置いた点から終点までの道を選んだ経路を、`max_routes`本まで。`band`は全長を収める帯（長さの指定が無ければNone）。
    長さの指定が無ければ、1本目は一番軽い道で、終点が出発地と違えば所要時間が最短の経路（`_fastest_route`）も求める。"""
    selector = _Selector(context, fixed, band, max_routes)
    traced = [selector.traced(path) for path in selector.select()]
    fastest = _fastest_route(context, fixed) if traced and band is None and not fixed.closes else None
    return SelectedRoutes(traced, f"selected={len(traced)} {selector.tally.note()}", fastest)


def _fastest_route(context: RoadGraphContext, fixed: FixedLegs) -> TracedLoop | None:
    """所要時間が最短の経路（好みの重みを使わない基準線）。置いた点どうしの区間も、所要時間で結び直す。0次フィルタと曲がる所の罰は、
    好みではなく通行の可否なので使う。道が無ければNone。`_Selector`が置いた、長さの指定が無いレグを読む。"""
    path: list[int] = []
    leg_of_edge: list[int] = []
    waypoint_offsets: list[int] = []
    for leg_index, (node, goal) in enumerate(itertools.pairwise([*fixed.nodes, fixed.end_node])):
        waypoint_offsets.append(len(path))
        previous = LastStep(path[-1], leg_of_edge[-1]) if path else None
        edges = shortest_edges(context, leg_index, node, goal, previous, by_seconds=True)
        if edges is None:
            return None
        path.extend(edges)
        leg_of_edge.extend([leg_index] * len(edges))
    return TracedLoop(bearing=None, distance_km=path_km(context, path), data=path, leg_of_edge=leg_of_edge,
                      waypoint_offsets=waypoint_offsets[1:])

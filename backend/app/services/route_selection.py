"""置いた点をつないだ道の先（最後に置いた点から終点まで）の道を選び、候補の経路を決める。

長さの指定があってもなくても同じ流れで選ぶ: 終点への木と最後に置いた点からの木を途中の点でつないで道を組み、費用の軽い順の1本の列に
並べ、軽いものから決まり（`domain/route_rules.py`）に合うかを確かめて採る。採ったあとに道は変えない。

長さの指定で変わるのは次だけ。指定があれば、途中の点を1つか2つ置いて長さを目標±許容にし、1kmあたりの費用で比べる。無ければ、途中の点を
置かない一番軽い道を必ず採り、残りは途中の点を1つ置いて、合計の費用で比べる。
"""

import heapq
import itertools
import math
from collections import deque
from collections.abc import Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass, field
from functools import cached_property
from queue import SimpleQueue

import numpy as np

from app.domain.connectivity import nodes_reached_without_retracing
from app.domain.geo import haversine_distance_km_array
from app.domain.loop_routing import TracedLoop
from app.domain.route_joining import FirstRelayCheck, JoinedPaths, join_at_nodes, well_travelled_nodes
from app.domain.route_rules import DetourCheck, LegWeights, Piece, RoadUse, RouteRules
from app.domain.route_search import (
    LengthBand,
    alternative_cost_limit,
    loop_bearing,
    order_by_cost_per_km,
    reverse_leg_assignment,
    spaced_in_order,
    two_relay_first_separation_km,
)
from app.domain.routing import Entries, RelayTree, SearchTree, build_tree, shortest_lengths_to
from app.domain.search_graph import SEARCH_INDEX_DTYPE, kernel_array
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
    shortest_edges,
)

#: 1つ目の途中の点ごとの計算を並べて走らせるスレッドの数と、先に頼んでおく数。
_WORKERS = 2
_AHEAD = 4
#: 本数が足りないときに、1つ目の途中の点を、間隔を半分にしながら足す回数の上限（最初の1回を含む）。
_FIRST_LAYERS = 4
#: 直線距離で木を止めるとき、球面の計算の端数で届くはずの点を落とさないための割り引き。
_STRAIGHT_MARGIN = 0.999


@dataclass(frozen=True)
class SelectedRoutes:
    """選んだ経路と、常時のサマリログへ載せる減り方と所要時間。"""

    traced: list[TracedLoop]
    summary: str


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
    # 途中の点の位置（`edges`の区間の数）。
    joints: tuple[int, ...]
    waypoint_offsets: list[int]
    backwards: bool = False


@dataclass(frozen=True)
class _Batch:
    """同じ木から組んだ道の集まり。"""

    # 組んだ道の手前に付く、1つ目の途中の点までの区間（途中の点が1つなら空）。
    head: np.ndarray
    paths: JoinedPaths
    # 道ごとの列の鍵と経路全体の費用、鍵の軽い順の並び。
    keys: np.ndarray
    cost: np.ndarray
    order: np.ndarray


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
        self, context: RoadGraphContext, fixed: FixedLegs, band: LengthBand | None, distance_km: float | None, max_routes: int,
    ):
        self.context, self.fixed, self.band, self.distance_km, self.max_routes = context, fixed, band, distance_km, max_routes
        self.tally = _Tally()
        started = start_timer()
        first = len(fixed.segments)
        context.legs[first:] = (
            [leg_between(context, first, fixed.last_node, fixed.end_node, fixed.length_m)] if distance_km is None
            else legs_of_length(context, first, fixed.last_node, fixed.end_point, fixed.length_m, distance_km))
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
            home_m = shortest_lengths_to(
                graph.edge_from, graph.edge_to, self._length_m, self._passable, self._node_count, fixed.end_node, limit_m)
        # 区間ごとの、走り終えてから終点までの一番短い道のり。
        self._home_after_m = home_m[graph.edge_to]
        into_end = destination_states(context.turn_structure, fixed.end_node)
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
        """レグの添字→探し直す重み。木を張ったレグは、木の費用から費用の下界を出す。

        木が途中で止まっていると、届いていない区間の費用は`settled_cost`以上としか分からない。そこで頭打ちにした費用も、道を進んで増える
        分は実際の費用を超えないので、下界のままになる。"""
        context, per_m, graph = self.context, seconds_per_m(self.context), self.context.lazy_graph
        before, after, cost = self.before, self.after, self._costs[self._in]
        from_start = -np.minimum(before.state_cost, before.settled_cost)
        with np.errstate(invalid="ignore"):
            to_end = np.where(np.isfinite(cost), np.minimum(after.state_cost, after.settled_cost) - cost, 0.0)
        arriving = np.argsort(graph.edge_to, kind="stable")
        starts = np.concatenate([[0], np.cumsum(np.bincount(graph.edge_to, minlength=self._node_count))])

        def by_start(goal: int) -> tuple[np.ndarray, float] | None:
            reach = min(float(before.node_cost[goal]), before.settled_cost)
            return (from_start, reach) if math.isfinite(reach) else None

        def by_end(goal: int) -> tuple[np.ndarray, float] | None:
            states = arriving[starts[goal]:starts[goal + 1]]
            states = states[self._through[graph.edge_from[states]] & np.isfinite(cost[states])]
            left = float((after.state_cost[states] - cost[states]).max(initial=0.0))
            return (to_end, -left) if math.isfinite(left) else None

        weights = {leg: LegWeights(self._costs[leg], leg_transitions(context, [leg]), per_m) for leg in range(self._out)}
        weights[self._in] = LegWeights(cost, self._slim, per_m, by_end)
        weights[self._out] = LegWeights(self._costs[self._out], self._slim, per_m, by_start)
        return weights

    # --- 組む ---

    def _key[T: (float, np.ndarray)](self, cost: T, length_m: T) -> T:
        """列の鍵: 長さの指定があれば1kmあたりの費用、無ければ合計の費用。"""
        return cost if self.band is None else cost / (length_m / 1000.0)

    def _batch(self, head: np.ndarray, head_cost: float, head_m: float, nodes: np.ndarray, cost: np.ndarray,
               before: SearchTree | RelayTree) -> _Batch:
        total = self._fixed_cost + head_cost + cost
        length = self.fixed.length_m + head_m + before.state_length_m[before.node_best_state[nodes]] + self.after.node_length_m[nodes]
        keys = self._key(total, length)
        return _Batch(head, JoinedPaths.of(nodes, before, self.after), keys, total, np.argsort(keys, kind="stable"))

    def through_one(self, cost_limit: float, join_m: float) -> _Batch:
        """途中の点を1つ置く道。"""
        started = start_timer()
        nodes = np.flatnonzero(self._candidates)
        if self.band is not None:
            nodes = nodes[self.band.contains(self.fixed.length_m + self.before.node_length_m[nodes] + self.after.node_length_m[nodes])]
        nodes, cost = join_at_nodes(
            nodes, self._slim, self._edge_from, self._edge_to, self._length_m, join_m, self.before, self.after,
            both_sides=True)
        kept = cost <= cost_limit
        batch = self._batch(np.empty(0, dtype=np.int32), 0.0, 0.0, nodes[kept], cost[kept], self.before)
        self.tally.add("one_relay", len(batch.order))
        add_elapsed_ms(self.tally.steps_ms, "one_relay", started)
        return batch

    def first_layers(self) -> Iterator[list[tuple[float, int]]]:
        """1つ目の途中の点の（列の鍵, Nodeの番号）を、鍵の軽い順に。呼ぶたびに間隔を半分にして、まだ出していない点を返す。"""
        assert self.band is not None and self.distance_km is not None
        started = start_timer()
        graph, context, before, after = self.context.lazy_graph, self.context, self.before, self.after
        nodes = np.flatnonzero(self._candidates)
        reachable = self.fixed.length_m + before.node_length_m[nodes] + after.node_length_m[nodes] <= self.band.upper_m
        nodes = well_travelled_nodes(
            before, after, graph.edge_from, graph.edge_to, context.node_lat, context.node_lon, nodes[reachable])
        length = self.fixed.length_m + before.node_length_m[nodes] + after.node_length_m[nodes]
        cost = self._fixed_cost + before.node_cost[nodes] + after.node_cost[nodes]
        ranked = order_by_cost_per_km(nodes, cost, length)
        nodes, keys = nodes[ranked], self._key(cost, length)[ranked]
        add_elapsed_ms(self.tally.steps_ms, "first_relays", started)
        gap = two_relay_first_separation_km(self.distance_km, context.tuning)
        shown: set[int] = set()
        for _ in range(_FIRST_LAYERS):
            at = [k for k in spaced_in_order(context.node_lat[nodes], context.node_lon[nodes], gap).tolist() if k not in shown]
            shown.update(at)
            self.tally.add("layers")
            yield sorted(((float(keys[k]), int(nodes[k])) for k in at), key=lambda first: first[0])
            gap /= 2

    def through_two(self, first: int, rules: RouteRules, relay: RelayTree, check: FirstRelayCheck) -> _Batch | None:
        """途中の点を2つ置く道のうち、1つ目が`first`のもの。`relay`・`check`はこのスレッドだけが使う作業の場所。"""
        assert self.band is not None
        before = self.before
        head = before.path_to(int(before.node_best_state[first]))
        head_cost, head_m = float(before.node_cost[first]), float(before.node_length_m[first])
        entries = Entries.of(*self._slim.leaving(int(head[-1])))
        cost = self._costs[self._in]
        room = self.band.upper_m - self.fixed.length_m - head_m
        nodes = relay.grow(self._slim, entries, cost, self._length_m, before, int(head[-1]), self._home_after_m, room, rules.join_m)
        states = relay.node_best_state[nodes]
        length = self.fixed.length_m + head_m + relay.state_length_m[states] + self.after.node_length_m[nodes]
        kept = self._candidates[nodes] & (relay.usable[states] == 1) & self.band.contains(length) & (nodes != first)
        nodes, joined = join_at_nodes(
            np.sort(nodes[kept]), self._slim, self._edge_from, self._edge_to, self._length_m, rules.join_m, relay, self.after,
            both_sides=False)
        if len(nodes) == 0:
            return None
        head_at = np.concatenate([[0.0], np.cumsum(self._length_m[head])])
        plain = ~check.detours(
            relay.node_best_state[nodes], head, head_at, rules.detour_window_m, rules.detour_max_ratio, self._slim, entries,
            self._costs[self._out], before, relay)
        nodes, joined = nodes[plain], joined[plain]
        return self._batch(head, head_cost, head_m, nodes, joined, relay) if len(nodes) else None

    def assembled(self, batch: _Batch, index: int) -> _Path:
        """組んだ道`index`番に、置いた点をつないだ道を付けた経路。"""
        joint = len(self._fixed_edges) + len(batch.head) + int(batch.paths.joints[index])
        joints = (joint,) if len(batch.head) == 0 else (len(self._fixed_edges) + len(batch.head), joint)
        return self._chosen_path(np.concatenate([batch.head, batch.paths.path(index)]), joints, float(batch.cost[index]))

    def _chosen_path(self, chosen: np.ndarray, joints: tuple[int, ...], cost: float) -> _Path:
        """置いた点をつないだ道に、選んだ道`chosen`を継いだ経路。1つ目の途中の点で、離れるレグから終点へ着くレグへ替わる。"""
        start = len(self._fixed_edges)
        edges = np.concatenate([self._fixed_edges, chosen.astype(np.int32)])
        legs = np.full(len(edges), self._in, dtype=np.int64)
        legs[:joints[0] if joints else len(edges)] = self._out
        legs[:start] = self._fixed_legs
        pieces = [Piece(a, b, lightest=True) for a, b in itertools.pairwise([0, *self.fixed.waypoint_offsets])]
        return _Path(edges, legs, cost, float(self._length_m[edges].sum()), (*pieces, Piece(start, len(edges), lightest=False)),
                     len(pieces), joints, self.fixed.waypoint_offsets)

    def lightest(self) -> _Path | None:
        """途中の点を置かない、一番軽い道。"""
        edges = shortest_edges(self.context, self._out, self.fixed.last_node, self.fixed.end_node, self.fixed.last_step)
        if edges is None:
            return None
        chosen = np.array(edges, dtype=np.int32)
        whole = np.concatenate([self._fixed_edges, chosen])
        legs = np.concatenate([self._fixed_legs, np.full(len(chosen), self._out, dtype=np.int64)])
        return self._chosen_path(chosen, (), self._path_cost(whole, legs))

    def turned_around(self, path: _Path) -> _Path | None:
        """経由地が1つの周回を逆に回った経路。逆に通れない所があればNone。置いた経由地が2つ以上なら、逆に回ると置いた順に通らない。

        逆に回ると道ごとの通る時刻が入れ替わるので、どのレグの時間帯の規制も禁じない道だけにする。"""
        if not self.fixed.closes or len(self.fixed.segments) != 1:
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
                     tuple(count - joint for joint in reversed(path.joints)), [waypoint], backwards=True)

    # --- 確かめる ---

    def road_use(self, path: _Path, rules: RouteRules) -> RoadUse:
        """アプリが道を選ぶ部分が通る所。"""
        context, chosen = self.context, path.pieces[path.chosen]
        edges = path.edges[chosen.start:chosen.stop]
        nodes = np.append(self._edge_from[edges[:1]], self._edge_to[edges])
        return RoadUse.of(context.node_lat[nodes], context.node_lon[nodes], context.origin, rules.same_place_m)

    def makes_detour(self, path: _Path, rules: RouteRules) -> bool:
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
        # 途中の点をまたがない区間は、木の道の一部なので一番軽い。
        return check.finds_detour(check.everywhere if path.backwards else check.crossing(path.joints), path.joints)

    # --- 選ぶ ---

    def select(self) -> list[_Path]:
        lightest = None
        if self.distance_km is not None:
            base_m, cost_limit = self.distance_km * 1000, math.inf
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
        self._run_queue(taken, rules, cost_limit)
        return taken.paths

    def _run_queue(self, taken: "_Taken", rules: RouteRules, cost_limit: float) -> None:
        """道と1つ目の途中の点を鍵の軽い順に見て、採れるものを`taken`へ採る。列の先頭が、採った一番重いものより重くなったら止める。"""
        # 要素は、1つ目の途中の点（Nodeの番号）・組んだ道の集まりとその何番目か・組み終えた経路のどれか。
        queue: list[tuple[float, int, int | tuple[_Batch, int] | _Path]] = []
        order = itertools.count()

        def push(key: float, item: int | tuple[_Batch, int] | _Path) -> None:
            heapq.heappush(queue, (key, next(order), item))

        def push_from(batch: _Batch | None, at: int) -> None:
            if batch is not None and at < len(batch.order):
                push(float(batch.keys[batch.order[at]]), (batch, at))

        push_from(self.through_one(cost_limit, rules.join_m), 0)
        layers = self.first_layers() if self.band is not None else iter(())
        started = start_timer()
        with _FirstRelays(self, rules) as firsts:
            while True:
                if not queue:
                    layer = None if taken.full else next(layers, None)
                    if layer is None:
                        break
                    firsts.expect([node for _, node in layer])
                    for key, node in layer:
                        push(key, node)
                    continue
                key, _, item = heapq.heappop(queue)
                if key > taken.worst:
                    break
                if isinstance(item, int):
                    self.tally.add("firsts")
                    push_from(firsts.batch(item), 0)
                    continue
                if isinstance(item, _Path):
                    taken.consider(item, key)
                    continue
                batch, at = item
                push_from(batch, at + 1)
                path = self.assembled(batch, int(batch.order[at]))
                turned = self.turned_around(path)
                if turned is not None:
                    turned_key = self._key(turned.cost, turned.length_m)
                    push(turned_key, turned)
                    if turned_key < key:
                        push(key, path)
                        continue
                taken.consider(path, key)
        add_elapsed_ms(self.tally.steps_ms, "queue", started)

    def traced(self, path: _Path) -> TracedLoop:
        context, bearing = self.context, None
        if self.fixed.closes and path.joints and self.band is not None:
            relays = [node_coordinates(context, int(context.lazy_graph.edge_to[path.edges[joint - 1]])) for joint in path.joints]
            bearing = loop_bearing(context.origin, relays[0], relays[1] if len(relays) > 1 else None)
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

    def consider(self, path: _Path, key: float) -> None:
        """決まりに合えば採る。"""
        selector, rules, tally = self._selector, self._rules, self._selector.tally
        roads = path.edges.tobytes()
        if roads in self._seen or key >= self.worst:
            return
        self._seen.add(roads)
        tally.add("examined")
        use = selector.road_use(path, rules)
        if use.repeated_m > rules.retrace_max_m:
            tally.add("retraced")
            return
        similar = [kept for kept in self._kept if use.overlap_ratio(kept[2]) > rules.max_overlap_ratio]
        if any(kept[0] <= key for kept in similar):
            tally.add("similar")
            return
        started = start_timer()
        detour = selector.makes_detour(path, rules)
        add_elapsed_ms(tally.steps_ms, "detour_check", started)
        if detour:
            tally.add("detours")
            return
        replaced = similar or ([max(self._kept, key=lambda kept: kept[0])] if self.full else [])
        self._kept = [kept for kept in self._kept if all(kept is not old for old in replaced)] + [(key, path, use)]


class _FirstRelays:
    """1つ目の途中の点ごとの計算（`_Selector.through_two`）を、列で使う順に先回りして走らせる。結果は走らせた順に依らない。"""

    def __init__(self, selector: _Selector, rules: RouteRules):
        self._selector, self._rules = selector, rules
        self._waiting: deque[int] = deque()
        self._running: dict[int, Future[_Batch | None]] = {}
        # スレッドの数だけの、作業の場所。
        self._tools: SimpleQueue[tuple[RelayTree, FirstRelayCheck]] = SimpleQueue()

    def __enter__(self) -> "_FirstRelays":
        self._pool = ThreadPoolExecutor(_WORKERS)
        return self

    def __exit__(self, *_: object) -> None:
        self._pool.shutdown(wait=True, cancel_futures=True)

    def expect(self, nodes: list[int]) -> None:
        """これから`batch`で受け取る点を、受け取る順に伝える。"""
        graph = self._selector.context.lazy_graph
        while self._tools.qsize() < _WORKERS:
            self._tools.put((RelayTree(graph.edge_to, graph.node_count), FirstRelayCheck(graph.edge_to)))
        self._waiting.extend(nodes)
        self._fill()

    def batch(self, node: int) -> _Batch | None:
        found = self._running.pop(node).result()
        self._fill()
        return found

    def _fill(self) -> None:
        while self._waiting and len(self._running) < _AHEAD:
            node = self._waiting.popleft()
            self._running[node] = self._pool.submit(self._run, node)

    def _run(self, node: int) -> _Batch | None:
        tools = self._tools.get()
        try:
            return self._selector.through_two(node, self._rules, *tools)
        finally:
            self._tools.put(tools)


def select_routes(
    context: RoadGraphContext, fixed: FixedLegs, distance_km: float | None, band: LengthBand | None, max_routes: int,
) -> SelectedRoutes:
    """最後に置いた点から終点までの道を選んだ経路を、`max_routes`本まで。`distance_km`・`band`は全長の目標と、収める幅（指定が無ければ
    どちらもNone）。長さの指定が無ければ、1本目は一番軽い道。"""
    selector = _Selector(context, fixed, band, distance_km, max_routes)
    traced = [selector.traced(path) for path in selector.select()]
    return SelectedRoutes(traced, f"selected={len(traced)} {selector.tally.note()}")


def fastest_route(context: RoadGraphContext, fixed: FixedLegs) -> TracedLoop | None:
    """所要時間が最短の経路（好みの重みを使わない基準線）。置いた点どうしの区間も、所要時間で結び直す。0次フィルタと曲がる所の罰は、
    好みではなく通行の可否なので使う。道が無ければNone。長さの指定が無い`select_routes`の後に呼ぶ（そのレグを読む）。"""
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

"""最後に置いた点からの木と終点への木を途中の点でつないで、候補の道を組む計算。"""

from dataclasses import dataclass

import numpy as np
from numba import njit

from app.domain.geo import KM_PER_DEGREE_LATITUDE, km_per_degree_longitude
from app.domain.routing import Entries, RelayTree, SearchTree, Transitions, turn_between
from app.domain.search_graph import EDGE_VALUE_DTYPE, SEARCH_INDEX_DTYPE, kernel_array

#: 1つ目の途中の点を選ぶ升目の幅（km）。升目ごとに、道が一番よく通り抜ける点を1つ残す。
_RELAY_CELL_KM = 0.5


@njit(cache=True, nogil=True)
def _passing_paths(order: np.ndarray, predecessor: np.ndarray, node_of: np.ndarray, node_count: int) -> np.ndarray:
    """Nodeごとの、そこを通る木の道の数。`order`は届いた区間を費用の大きい順に並べたもの（子が親より先に来る）。"""
    paths = np.zeros(len(predecessor))
    passing = np.zeros(node_count)
    for state in order:
        paths[state] += 1.0
        passing[node_of[state]] += paths[state]
        if predecessor[state] >= 0:
            paths[predecessor[state]] += paths[state]
    return passing


def _passing(tree: SearchTree, node_of: np.ndarray) -> np.ndarray:
    reached = np.flatnonzero(np.isfinite(tree.state_cost))
    order = reached[np.argsort(-tree.state_cost[reached], kind="stable")]
    return _passing_paths(kernel_array(order, np.int64), tree.predecessor, kernel_array(node_of, SEARCH_INDEX_DTYPE), len(tree.node_cost))


def well_travelled_nodes(
    outbound: SearchTree, inbound: SearchTree, edge_from: np.ndarray, edge_to: np.ndarray, latitudes: np.ndarray, longitudes: np.ndarray,
    candidates: np.ndarray,
) -> np.ndarray:
    """`candidates`（Nodeの番号）のうち、行きと帰りの木の一番軽い道がよく通り抜ける点を、升目ごとに1つずつ残したもの。

    どの方向へ行くにも通られる点は、そこへ寄っても遠回りになりにくい。行きと帰りは、片方の数が大きいだけの点（出発地のすぐ隣等）が
    勝たないよう、平方根の和で比べる。"""
    if len(candidates) == 0:
        return candidates
    score = np.sqrt(_passing(outbound, edge_to)) + np.sqrt(_passing(inbound, edge_from))
    lat, lon = latitudes[candidates], longitudes[candidates]
    y = np.floor(lat * KM_PER_DEGREE_LATITUDE / _RELAY_CELL_KM).astype(np.int64)
    x = np.floor(lon * km_per_degree_longitude(float(lat.mean())) / _RELAY_CELL_KM).astype(np.int64)
    order = np.lexsort((-score[candidates], x, y))
    first = np.r_[True, (np.diff(x[order]) != 0) | (np.diff(y[order]) != 0)]
    return np.sort(candidates[order[first]])


@njit(cache=True, nogil=True)
def _joined_nodes(
    nodes: np.ndarray, node_count: int, indptr: np.ndarray, target: np.ndarray, turn_cost: np.ndarray, edge_from: np.ndarray,
    edge_to: np.ndarray, length_m: np.ndarray, join_m: float, both_sides: bool,
    before_best: np.ndarray, before_predecessor: np.ndarray, before_m: np.ndarray, before_cost: np.ndarray,
    after_best: np.ndarray, after_predecessor: np.ndarray, after_cost: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    """`join_at_nodes`の本体。点ごとの、残すかと、点で曲がる費用。"""
    natural = np.zeros(node_count, dtype=np.bool_)
    keep = np.zeros(len(nodes), dtype=np.bool_)
    turn = np.zeros(len(nodes))
    for i in range(len(nodes)):
        node = nodes[i]
        arriving, leaving = before_best[node], after_best[node]
        if arriving < 0 or leaving < 0 or before_m[arriving] < join_m:
            continue
        turn[i] = turn_between(indptr, target, turn_cost, arriving, leaving)
        if not turn[i] < np.inf:
            continue
        state, behind = arriving, length_m[arriving]
        while behind < join_m and before_predecessor[state] >= 0:
            state = before_predecessor[state]
            behind += length_m[state]
        current = after_best[edge_from[state]]
        while current >= 0 and after_cost[current] > after_cost[leaving]:
            current = after_predecessor[current]
        natural[node] = current == leaving
        if natural[node] and both_sides:
            state, ahead = leaving, length_m[leaving]
            while ahead < join_m and after_predecessor[state] >= 0:
                state = after_predecessor[state]
                ahead += length_m[state]
            current = before_best[edge_to[state]]
            while current >= 0 and before_cost[current] > before_cost[arriving]:
                current = before_predecessor[current]
            natural[node] = ahead >= join_m and current == arriving
    # 同じ道が続く点では、終点に一番近い点の組だけを残す。
    for i in range(len(nodes)):
        node = nodes[i]
        if natural[node]:
            leaving = after_best[node]
            following = edge_to[leaving]
            keep[i] = not (natural[following] and before_best[following] == leaving and before_predecessor[leaving] == before_best[node]
                           and after_best[following] == after_predecessor[leaving])
    return keep, turn


def join_at_nodes(
    nodes: np.ndarray, transitions: Transitions, edge_from: np.ndarray, edge_to: np.ndarray, length_m: np.ndarray, join_m: float,
    before: SearchTree | RelayTree, after: SearchTree, *, both_sides: bool,
) -> tuple[np.ndarray, np.ndarray]:
    """`before`（前向きの木）で点まで行き、`after`（終点への木）で終点へ向かう道の、残す点とその合計の費用。`nodes`に終点は入れない。

    落とすのは、点で曲がれないもの・同じ道が次の点にもあるもの（続く点では終点に一番近い点だけを残す）・点の手前の`join_m`の所からの一番軽い道がその点を通らないもの
    （点へ寄るためだけに折れ曲がる）。`both_sides`なら、点の先の`join_m`の所までの一番軽い道が点を通らないものも落とす。"""
    keep, turn = _joined_nodes(
        kernel_array(nodes, np.int64), len(after.node_best_state), transitions.indptr, transitions.target, transitions.cost,
        kernel_array(edge_from, SEARCH_INDEX_DTYPE), kernel_array(edge_to, SEARCH_INDEX_DTYPE), kernel_array(length_m, np.float64),
        float(join_m), both_sides, before.node_best_state, before.predecessor, before.state_length_m, before.state_cost,
        after.node_best_state, after.predecessor, after.state_cost,
    )
    kept = nodes[keep]
    return kept, before.state_cost[before.node_best_state[kept]] + turn[keep] + after.state_cost[after.node_best_state[kept]]


@njit(cache=True, nogil=True)
def _detours_at_first_relay(
    states: np.ndarray, outbound: np.ndarray, outbound_m: np.ndarray, width_m: float, limit: float,
    indptr: np.ndarray, target: np.ndarray, turn_cost: np.ndarray, relay_indptr: np.ndarray, relay_target: np.ndarray,
    relay_turn_cost: np.ndarray, entry_cost: np.ndarray, edge_to: np.ndarray, cost: np.ndarray,
    from_start_best: np.ndarray, from_start_predecessor: np.ndarray, from_start_cost: np.ndarray,
    predecessor: np.ndarray, relay_m: np.ndarray,
    verdict: np.ndarray, spent: np.ndarray, shared: np.ndarray, stack: np.ndarray, judged: np.ndarray, marked: np.ndarray,
) -> np.ndarray:
    """`FirstRelayCheck.detours`の本体。

    verdict: 途中の点からの木の区間ごとに、0=まだ・1=遠回りとは言えない・2=遠回り。shared: 行きの木の区間ごとの、そこまでの道が途中の
    点までの道`outbound`と一緒に走る最後の位置（-2=まだ・-1=一緒に走らない）。"""
    found = np.zeros(len(states), dtype=np.bool_)
    judged_count = 0
    marked_count = 0
    for i in range(len(outbound)):
        shared[outbound[i]] = i
        marked[marked_count] = outbound[i]
        marked_count += 1
    last = len(outbound) - 1
    reach_cost = from_start_cost[outbound[last]]
    reach_m = outbound_m[last + 1]
    for i in range(len(states)):
        top = 0
        state = states[i]
        while state >= 0 and verdict[state] == 0:
            stack[top] = state
            top += 1
            state = predecessor[state]
        while top > 0:
            top -= 1
            state = stack[top]
            judged[judged_count] = state
            judged_count += 1
            previous = predecessor[state]
            if previous < 0:
                spent[state] = entry_cost[state] + cost[state]
                verdict[state] = 1
                continue
            turn = turn_between(relay_indptr, relay_target, relay_turn_cost, previous, state)
            spent[state] = spent[previous] + turn + cost[state]
            verdict[state] = verdict[previous]
            if verdict[state] == 2:
                continue
            before_m = relay_m[predecessor[previous]] if predecessor[previous] >= 0 else 0.0
            direct = from_start_best[edge_to[previous]]
            if before_m >= width_m or direct < 0 or direct == previous:
                continue
            direct_turn = turn_between(indptr, target, turn_cost, direct, state)
            saving = reach_cost + spent[previous] + turn - from_start_cost[direct] - direct_turn
            if not saving > 0:
                continue
            branch = direct
            while branch >= 0 and shared[branch] == -2:
                branch = from_start_predecessor[branch]
            at = shared[branch] if branch >= 0 else -1
            branch = direct
            while branch >= 0 and shared[branch] == -2:
                shared[branch] = at
                marked[marked_count] = branch
                marked_count += 1
                branch = from_start_predecessor[branch]
            # 区間の始まり`start`のうち、一番軽い道と分かれる所より手前で、`previous`の終わりまでに収まるもの。
            start = np.searchsorted(outbound_m, reach_m + before_m - width_m, side="right")
            while start <= last and outbound_m[start] + width_m <= reach_m + relay_m[previous] and start - 1 <= at:
                before_cost = from_start_cost[outbound[start - 1]] if start > 0 else 0.0
                if saving >= limit * (reach_cost - before_cost + spent[previous] + turn):
                    verdict[state] = 2
                    break
                start += 1
        found[i] = verdict[states[i]] == 2
    for i in range(judged_count):
        verdict[judged[i]] = 0
    for i in range(marked_count):
        shared[marked[i]] = -2
    return found


class FirstRelayCheck:
    """1つ目の途中の点の前後に、必ず遠回りの決まり（`domain/route_rules.py: DetourCheck`）を破る区間がある道を、探さずに見分ける。
    行きの木に、同じ所への一番軽い道の費用がもうあるので、引き算で分かる。作業の場所を持つ。1つを同時に2つのスレッドから使わない。"""

    def __init__(self, edge_to: np.ndarray):
        self._edge_to = kernel_array(edge_to, SEARCH_INDEX_DTYPE)
        count = len(self._edge_to)
        self._verdict = np.zeros(count, dtype=np.int8)
        self._spent = np.empty(count)
        self._shared = np.full(count, -2, dtype=np.int32)
        self._stack = np.empty(count, dtype=np.int32)
        self._judged = np.empty(count, dtype=np.int32)
        self._marked = np.empty(count, dtype=np.int32)
        self._entry_cost = np.zeros(count)

    def detours(
        self, states: np.ndarray, outbound: np.ndarray, outbound_m: np.ndarray, width_m: float, limit: float, transitions: Transitions,
        relay_transitions: Transitions, relay_entries: Entries, cost: np.ndarray, from_start: SearchTree, relay: RelayTree,
    ) -> np.ndarray:
        """途中の点から先の木`relay`の区間`states`への道ごとに、必ず遠回りになるか。`outbound`は途中の点までの道（行きの木
        `from_start`の道）、`outbound_m`はその位置ごとの道のり（区間の数＋1個）、`cost`・`transitions`は行きのレグの重み。"""
        self._entry_cost[relay_entries.states] = relay_entries.cost
        return _detours_at_first_relay(
            kernel_array(states, SEARCH_INDEX_DTYPE), kernel_array(outbound, SEARCH_INDEX_DTYPE), kernel_array(outbound_m, np.float64),
            float(width_m), float(limit), transitions.indptr, transitions.target, transitions.cost, relay_transitions.indptr,
            relay_transitions.target, relay_transitions.cost, self._entry_cost, self._edge_to, kernel_array(cost, EDGE_VALUE_DTYPE),
            from_start.node_best_state, from_start.predecessor, from_start.state_cost, relay.predecessor, relay.state_length_m,
            self._verdict, self._spent, self._shared, self._stack, self._judged, self._marked,
        )


@njit(cache=True, nogil=True)
def _joined_paths(
    nodes: np.ndarray, before_best: np.ndarray, before_predecessor: np.ndarray, after_best: np.ndarray, after_predecessor: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    offsets = np.zeros(len(nodes) + 1, dtype=np.int64)
    joints = np.zeros(len(nodes), dtype=np.int64)
    for i in range(len(nodes)):
        state = before_best[nodes[i]]
        while state >= 0:
            joints[i] += 1
            state = before_predecessor[state]
        offsets[i + 1] = offsets[i] + joints[i]
        state = after_best[nodes[i]]
        while state >= 0:
            offsets[i + 1] += 1
            state = after_predecessor[state]
    edges = np.empty(offsets[-1], dtype=np.int32)
    for i in range(len(nodes)):
        at, state = offsets[i] + joints[i], before_best[nodes[i]]
        while state >= 0:
            at -= 1
            edges[at] = state
            state = before_predecessor[state]
        at, state = offsets[i] + joints[i], after_best[nodes[i]]
        while state >= 0:
            edges[at] = state
            at += 1
            state = after_predecessor[state]
    return edges, offsets, joints


@dataclass(frozen=True)
class JoinedPaths:
    """途中の点でつないだ道の集まり。`i`番の道は`edges`（区間の番号、進む順）の`offsets[i]`〜`offsets[i+1]`で、途中の点までの区間の
    数が`joints[i]`。"""

    edges: np.ndarray
    offsets: np.ndarray
    joints: np.ndarray

    @staticmethod
    def of(nodes: np.ndarray, before: SearchTree | RelayTree, after: SearchTree) -> "JoinedPaths":
        """`before`で`nodes`のそれぞれまで行き、`after`で終点へ向かう道。"""
        return JoinedPaths(*_joined_paths(
            kernel_array(nodes, np.int64), before.node_best_state, before.predecessor, after.node_best_state, after.predecessor))

    def path(self, index: int) -> np.ndarray:
        return self.edges[self.offsets[index]:self.offsets[index + 1]]

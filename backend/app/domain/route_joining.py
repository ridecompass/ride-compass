"""最後に置いた点からの木と終点への木を途中の点でつないで、候補の道を組む計算。"""

import numpy as np
from numba import njit

from app.domain.geo import KM_PER_DEGREE_LATITUDE, km_per_degree_longitude
from app.domain.routing import SearchTree, Transitions, turn_between, walk_predecessors
from app.domain.search_graph import SEARCH_INDEX_DTYPE, kernel_array, run_starts

#: 途中の点を選ぶ升目の幅（km）。升目ごとに、道が一番よく通り抜ける点を1つ残す。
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
    return np.sort(candidates[order[run_starts(x[order]) | run_starts(y[order])]])


@njit(cache=True, nogil=True)
def _joined_nodes(
    nodes: np.ndarray, node_count: int, indptr: np.ndarray, target: np.ndarray, turn_cost: np.ndarray, edge_from: np.ndarray,
    edge_to: np.ndarray, length_m: np.ndarray, join_m: float,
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
        if natural[node]:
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
    before: SearchTree, after: SearchTree,
) -> tuple[np.ndarray, np.ndarray]:
    """`before`（前向きの木）で点まで行き、`after`（終点への木）で終点へ向かう道の、残す点とその合計の費用。`nodes`に終点は入れない。

    落とすのは、点で曲がれないもの・同じ道が次の点にもあるもの（続く点では終点に一番近い点だけを残す）・点の手前の`join_m`の所からの一番軽い道がその点を通らないもの
    か、点の先の`join_m`の所までの一番軽い道が点を通らないもの（点へ寄るためだけに折れ曲がる）。"""
    keep, turn = _joined_nodes(
        kernel_array(nodes, np.int64), len(after.node_best_state), transitions.indptr, transitions.target, transitions.cost,
        kernel_array(edge_from, SEARCH_INDEX_DTYPE), kernel_array(edge_to, SEARCH_INDEX_DTYPE), kernel_array(length_m, np.float64),
        float(join_m), before.node_best_state, before.predecessor, before.state_length_m, before.state_cost,
        after.node_best_state, after.predecessor, after.state_cost,
    )
    kept = nodes[keep]
    return kept, before.state_cost[before.node_best_state[kept]] + turn[keep] + after.state_cost[after.node_best_state[kept]]


def joined_path(node: int, before: SearchTree, after: SearchTree) -> tuple[np.ndarray, int]:
    """`before`で`node`まで行き、`after`で終点へ向かう道（区間の番号、進む順）と、`node`までの区間の数。"""
    arrived = before.path_to(int(before.node_best_state[node]))
    return np.concatenate([arrived, walk_predecessors(after.predecessor, int(after.node_best_state[node]))]), len(arrived)

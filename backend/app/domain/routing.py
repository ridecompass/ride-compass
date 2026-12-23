"""道路網の上の、費用が最小の道の探索。

アルゴリズムは教科書どおりのDijkstra/A*で、独自のものは作らない。探索の状態は**Nodeではなく有向の区間**で、遷移（曲がり）ごとの
費用を持つ`Transitions`の上をたどる。費用は区間ごと・遷移ごとに1つで、着く時刻に依らない（区間を走る時刻は、呼び手が見込んで
費用に入れておく）。

- 一対全の木（`build_tree`）: 前向き・後ろ向き。使う所までで広げるのを止められる。
- 2点間（`PathSearch`）: 作業の場所を使い回すので、近くの短い探索を何千回呼んでも、触った状態の数だけの手間で済む。
- 途中の点から先の木（`RelayTree`）: 使える道の枝が残る間だけ広げる。

ライブラリ（scipy等）へ委ねられないのは、木を途中で止める条件・枝へ付ける印・作業の場所の使い回しが要るため。

Pythonから呼ぶ探索のJITはGILを放してコンパイルする（`nogil=True`）。別のスレッドで流す間もイベントループとほかの探索が
動くので、探索が書く配列は、関数の中で作るか、呼び手が自分のスレッドの分として持つ作業の場所だけにする。

JITの中から呼ぶJIT（ヒープ等の部品）は、呼ぶ側と同じファイルに置く。`cache=True`のキャッシュはそのファイルが
変わったときだけ捨てられ、別のファイルにある呼び先の変更には気づかず、古い呼び先を焼いたまま読む。

費用の中身（勾配がきつい、路面が悪い等）はここでは一切知らない。どの費用も0以上であること（木と探索が、取り出した状態を
確定したものとして扱う）。
"""
import math
from dataclasses import dataclass, field
from functools import cached_property

import numpy as np
from numba import njit
from app.domain.search_graph import EDGE_VALUE_DTYPE, SEARCH_INDEX_DTYPE, kernel_array

#: 優先度キューの初期容量。満杯になれば倍へ伸びる。小さく始めることで、伸長の経路が普通の探索で毎回通る（使われない分岐にしない）。
HEAP_INITIAL_CAPACITY = 64


# 探索の優先度キュー（numpy配列のバイナリヒープ）。順位のキー・状態・積んだ時点のコスト`g`の列と、
# `g`の列を使うか。`g`の列を使わないヒープはキーそのものを`g`として扱う。
_Heap = tuple[np.ndarray, np.ndarray, np.ndarray, bool]


@njit(cache=True, inline="always")
def empty_heap(capacity: int, carries_g: bool) -> _Heap:
    """空のヒープを作る。`carries_g`はキーが`g`と別の値になる探索（A*のキーは`g`＋下界）だけが立てる。

    容量は最低1にする——伸長は要素数を倍にするため、容量0からは伸びない。
    """
    capacity = max(capacity, 1)
    return (
        np.empty(capacity),
        np.empty(capacity, dtype=np.int64),
        np.empty(capacity if carries_g else 0),
        carries_g,
    )


@njit(cache=True, inline="always")
def _grown(values: np.ndarray, size: int) -> np.ndarray:
    grown = np.empty(size * 2, dtype=values.dtype)
    grown[:size] = values
    return grown


@njit(cache=True, inline="always")
def heap_push(heap: _Heap, size: int, key: float, state: int, g: float = math.nan) -> tuple[_Heap, int]:
    """エントリを1つ積み、（伸ばしたかもしれない）ヒープと新しい要素数を返す。`g`は`g`の列を
    使うヒープにだけ渡す（使わないヒープでは取り出しがキーを`g`として返す）。

    **満杯なら倍へ伸ばす**。JITは配列の境界を検査しないため、上限を決め打つと超えた瞬間に例外ではなく範囲外書き込みになる。
    """
    heap_key, heap_state, heap_g, carries_g = heap
    if size == heap_key.shape[0]:
        heap_key = _grown(heap_key, size)
        heap_state = _grown(heap_state, size)
        if carries_g:
            heap_g = _grown(heap_g, size)
    j = size
    while j > 0:
        parent = (j - 1) // 2
        if heap_key[parent] <= key:
            break
        heap_key[j] = heap_key[parent]
        heap_state[j] = heap_state[parent]
        if carries_g:
            heap_g[j] = heap_g[parent]
        j = parent
    heap_key[j] = key
    heap_state[j] = state
    if carries_g:
        heap_g[j] = g
    return (heap_key, heap_state, heap_g, carries_g), size + 1


@njit(cache=True, inline="always")
def heap_pop(heap: _Heap, size: int) -> tuple[float, int, int]:
    """キー最小のエントリを取り出し、その`g`・状態と新しい要素数を返す。空で呼ばない。"""
    heap_key, heap_state, heap_g, carries_g = heap
    g = heap_g[0] if carries_g else heap_key[0]
    state = heap_state[0]
    size -= 1
    key = heap_key[size]
    last_state = heap_state[size]
    last_g = heap_g[size] if carries_g else key
    j = 0
    while True:
        child = 2 * j + 1
        if child >= size:
            break
        right = child + 1
        if right < size and heap_key[right] < heap_key[child]:
            child = right
        if not heap_key[child] < key:
            break
        heap_key[j] = heap_key[child]
        heap_state[j] = heap_state[child]
        if carries_g:
            heap_g[j] = heap_g[child]
        j = child
    heap_key[j] = key
    heap_state[j] = last_state
    if carries_g:
        heap_g[j] = last_g
    return g, state, size


@njit(cache=True, nogil=True)
def _reversed_transitions(indptr: np.ndarray, target: np.ndarray, cost: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """遷移の向きを反転した`(indptr, 遷移元, 費用)`。各行の中は遷移元の昇順。"""
    count = len(indptr) - 1
    starts = np.zeros(count + 1, dtype=np.int32)
    for entry in range(len(target)):
        starts[target[entry] + 1] += 1
    for state in range(count):
        starts[state + 1] += starts[state]
    fill = starts[:-1].copy()
    source = np.empty(len(target), dtype=np.int32)
    reversed_cost = np.empty(len(target), dtype=np.float32)
    for state in range(count):
        for entry in range(indptr[state], indptr[state + 1]):
            at = fill[target[entry]]
            source[at] = state
            reversed_cost[at] = cost[entry]
            fill[target[entry]] = at + 1
    return starts, source, reversed_cost


@njit(cache=True, nogil=True)
def _kept_transitions(
    indptr: np.ndarray, target: np.ndarray, cost: np.ndarray, edge_from: np.ndarray, edge_to: np.ndarray, reverse_edge: np.ndarray,
    nodes: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    starts = np.zeros(len(indptr), dtype=np.int32)
    kept = np.empty(len(target), dtype=np.int32)
    kept_cost = np.empty(len(target), dtype=np.float32)
    count = 0
    for state in range(len(indptr) - 1):
        for entry in range(indptr[state], indptr[state + 1]):
            nxt = target[entry]
            if np.isfinite(cost[entry]) and nodes[edge_from[nxt]] and nodes[edge_to[nxt]] and nxt != reverse_edge[state]:
                kept[count] = nxt
                kept_cost[count] = cost[entry]
                count += 1
        starts[state + 1] = count
    return starts, kept[:count].copy(), kept_cost[:count].copy()


@dataclass(frozen=True)
class Transitions:
    """区間（状態）から区間への遷移の表。区間`s`からの遷移は`indptr[s]`〜`indptr[s + 1]`で、行き先`target`と費用`cost`（秒）を持つ。
    通れない遷移は、費用が無限大か、表に無い。"""

    indptr: np.ndarray
    target: np.ndarray
    cost: np.ndarray

    @staticmethod
    def of(indptr: np.ndarray, target: np.ndarray, cost: np.ndarray) -> "Transitions":
        return Transitions(kernel_array(indptr, SEARCH_INDEX_DTYPE), kernel_array(target, SEARCH_INDEX_DTYPE),
                           kernel_array(cost, EDGE_VALUE_DTYPE))

    @cached_property
    def reversed(self) -> "Transitions":
        """向きを反転した表（行＝遷移先）。終点から遡る木が使う。"""
        return Transitions(*_reversed_transitions(self.indptr, self.target, self.cost))

    def without_returning(self, edge_from: np.ndarray, edge_to: np.ndarray, reverse_edge: np.ndarray, nodes: np.ndarray) -> "Transitions":
        """両端が`nodes`（Nodeごとの真偽）に入る区間への、同じ道をすぐ戻らない遷移だけの表。通れない遷移も落とす。"""
        return Transitions(*_kept_transitions(
            self.indptr, self.target, self.cost, kernel_array(edge_from, SEARCH_INDEX_DTYPE), kernel_array(edge_to, SEARCH_INDEX_DTYPE),
            kernel_array(reverse_edge, np.int64), kernel_array(nodes, np.bool_)))

    def leaving(self, state: int) -> tuple[np.ndarray, np.ndarray]:
        """区間`state`から通れる遷移の、行き先と費用。"""
        span = slice(int(self.indptr[state]), int(self.indptr[state + 1]))
        passable = np.isfinite(self.cost[span])
        return self.target[span][passable], self.cost[span][passable]

    def costs_along(self, path: np.ndarray) -> np.ndarray:
        """経路`path`（区間の番号の並び）の、隣り合う区間の遷移の費用（区間の数−1個）。遷移が無ければ無限大。"""
        return _transition_costs_along(self.indptr, self.target, self.cost, kernel_array(path, np.int32))


@njit(cache=True, nogil=True)
def _transition_costs_along(indptr: np.ndarray, target: np.ndarray, cost: np.ndarray, path: np.ndarray) -> np.ndarray:
    costs = np.full(max(len(path) - 1, 0), np.inf)
    for position in range(len(costs)):
        for entry in range(indptr[path[position]], indptr[path[position] + 1]):
            if target[entry] == path[position + 1]:
                costs[position] = cost[entry]
                break
    return costs


@dataclass(frozen=True)
class Entries:
    """探索を始める区間と、そこへ入る費用（手前の区間から曲がる分。手前が無ければ0）。"""

    states: np.ndarray
    cost: np.ndarray

    @staticmethod
    def of(states: np.ndarray, cost: np.ndarray | None = None) -> "Entries":
        states = kernel_array(states, SEARCH_INDEX_DTYPE)
        return Entries(states, kernel_array(np.zeros(len(states)) if cost is None else cost, np.float64))


@njit(cache=True, nogil=True)
def _grow_tree(
    indptr: np.ndarray, target: np.ndarray, turn_cost: np.ndarray, cost: np.ndarray, length_m: np.ndarray,
    entry: np.ndarray, entry_cost: np.ndarray, node_of: np.ndarray, beyond_m: np.ndarray, limit_m: float, cost_limit: float,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, float]:
    """`build_tree`の本体。戻りは状態ごとの費用・親・道のりと、確定した費用（`SearchTree.settled_cost`）。"""
    count = length_m.shape[0]
    best = np.full(count, np.inf)
    dist = np.full(count, np.nan)
    predecessor = np.full(count, -1, dtype=np.int32)
    # 待ち行列にある、使う範囲の状態（`wanted`）の数が0になったら止める。
    wanted = np.zeros(count, dtype=np.bool_)
    settled = np.zeros(count, dtype=np.bool_)
    waiting = 0
    heap = empty_heap(HEAP_INITIAL_CAPACITY, False)
    size = 0
    for i in range(entry.shape[0]):
        state = entry[i]
        g = entry_cost[i] + cost[state]
        if not g < best[state] or g > cost_limit:
            continue
        near = length_m[state] + beyond_m[node_of[state]] <= limit_m
        waiting += int(near) - int(wanted[state])
        wanted[state] = near
        best[state] = g
        dist[state] = length_m[state]
        heap, size = heap_push(heap, size, g, state)
    reached = 0.0
    while size > 0 and waiting > 0:
        g, state, size = heap_pop(heap, size)
        if g > best[state]:
            continue
        reached = g
        waiting -= int(wanted[state])
        wanted[state] = False
        settled[state] = True
        for at in range(indptr[state], indptr[state + 1]):
            nxt = target[at]
            next_g = g + cost[nxt] + turn_cost[at]
            if not next_g < best[nxt] or next_g > cost_limit:
                continue
            d = dist[state] + length_m[nxt]
            near = d + beyond_m[node_of[nxt]] <= limit_m
            waiting += int(near) - int(wanted[nxt])
            wanted[nxt] = near
            best[nxt] = next_g
            dist[nxt] = d
            predecessor[nxt] = state
            heap, size = heap_push(heap, size, next_g, nxt)
    if size == 0:
        reached = cost_limit
    for state in range(count):
        if not settled[state] and best[state] < np.inf:
            best[state] = np.inf
            dist[state] = np.nan
            predecessor[state] = -1
    return best, predecessor, dist, reached


@njit(cache=True, nogil=True)
def _node_best_states(node_of: np.ndarray, state_cost: np.ndarray, node_count: int) -> np.ndarray:
    """Nodeごとに、費用が有限で最小の状態（無ければ-1）。同じ費用なら番号の小さい状態を残す（厳密な`<`で先に見たものを残す）。

    numpyの`ufunc.at`は群ごとの最小の値までしか取れず、その番号を並べ替えずに取る標準の関数が無いので、1回の走査で持つ。
    """
    best_state = np.full(node_count, -1, dtype=np.int32)
    for state in range(len(state_cost)):
        if not state_cost[state] < np.inf:
            continue
        held = best_state[node_of[state]]
        if held < 0 or state_cost[state] < state_cost[held]:
            best_state[node_of[state]] = state
    return best_state


@dataclass(frozen=True)
class SearchTree:
    """有向の区間を状態にした、費用が最小の道の木。`state_*`は区間の番号順、`node_*`はNodeの番号順。

    前向きの木は始点から各区間を走り終えるまで、後ろ向きの木は各区間を走り始めてから終点まで。始点のNode自身の値は
    「始点へ戻ってくる道」の値になる（「まだ走っていない」という状態は無い）。
    """

    # 費用と、同じ道の道のり（m）。届いていない区間は無限大・NaN。
    state_cost: np.ndarray
    state_length_m: np.ndarray
    # 木の親の区間（始点の区間・届いていない区間は-1）。
    predecessor: np.ndarray = field(repr=False)
    # Nodeごとの最小の費用と道のりと、その区間（前向きは着く区間、後ろ向きは出る区間。無ければ-1）。
    node_cost: np.ndarray
    node_length_m: np.ndarray
    node_best_state: np.ndarray
    # 木が確定した所の費用。届いていない区間の費用は、これを下回らない（無限大なら、届かない区間へは道が無い）。
    settled_cost: float

    def path_to(self, state: int) -> np.ndarray:
        """木の始まりから区間`state`までの区間の番号の並び（前向きの木なら進む順）。"""
        return walk_predecessors(self.predecessor, state)[::-1]


def build_tree(
    transitions: Transitions, cost: np.ndarray, length_m: np.ndarray, entries: Entries, node_of: np.ndarray, node_count: int,
    *, beyond_m: np.ndarray | None = None, limit_m: float = np.inf, cost_limit: float = np.inf,
) -> SearchTree:
    """`entries`から広げた、費用が最小の道の木。後ろ向きの木は、終点へ入る区間を`entries`に、`Transitions.reversed`を
    `transitions`に渡す。`node_of`は区間ごとのNode（前向きは終点、後ろ向きは始点）。

    `beyond_m`（Nodeごとの、そこから先に少なくとも要る道のり）を渡すと、「木の道のり＋そこから先」が`limit_m`以下の区間が全部
    確定した所で止める。確定した区間の値は、最後まで広げた木と同じになる。`cost_limit`を超える道は木に入れない。
    """
    node_of = kernel_array(node_of, SEARCH_INDEX_DTYPE)
    state_cost, predecessor, state_length_m, settled_cost = _grow_tree(
        transitions.indptr, transitions.target, transitions.cost, kernel_array(cost, EDGE_VALUE_DTYPE),
        kernel_array(length_m, np.float64), entries.states, entries.cost, node_of,
        kernel_array(np.zeros(node_count) if beyond_m is None else beyond_m, np.float64), float(limit_m), float(cost_limit),
    )
    node_best_state = _node_best_states(node_of, state_cost, node_count)
    reached = np.flatnonzero(node_best_state >= 0)
    best = node_best_state[reached]
    node_cost, node_length_m = np.full(node_count, np.inf), np.full(node_count, np.nan)
    node_cost[reached], node_length_m[reached] = state_cost[best], state_length_m[best]
    return SearchTree(state_cost=state_cost, state_length_m=state_length_m, predecessor=predecessor, node_cost=node_cost,
                      node_length_m=node_length_m, node_best_state=node_best_state, settled_cost=float(settled_cost))


@njit(cache=True, nogil=True)
def walk_predecessors(predecessor: np.ndarray, state: int) -> np.ndarray:
    """`state`から探索の始まりまで親（-1で終わる）を辿った区間の番号の並び。"""
    count = 0
    current = state
    while current >= 0:
        count += 1
        current = predecessor[current]
    edges = np.empty(count, dtype=np.int32)
    current = state
    for position in range(count):
        edges[position] = current
        current = predecessor[current]
    return edges


@njit(cache=True, nogil=True)
def _shortest_lengths_to(indptr: np.ndarray, tail: np.ndarray, weight: np.ndarray, goal: int, limit_m: float) -> np.ndarray:
    best = np.full(len(indptr) - 1, np.inf)
    best[goal] = 0.0
    heap = empty_heap(HEAP_INITIAL_CAPACITY, False)
    heap, size = heap_push(heap, 0, 0.0, goal)
    while size > 0:
        g, node, size = heap_pop(heap, size)
        if g > best[node]:
            continue
        for entry in range(indptr[node], indptr[node + 1]):
            d = g + weight[entry]
            if d <= limit_m and d < best[tail[entry]]:
                best[tail[entry]] = d
                heap, size = heap_push(heap, size, d, tail[entry])
    return best


def shortest_lengths_to(edge_from: np.ndarray, edge_to: np.ndarray, length_m: np.ndarray, passable: np.ndarray, node_count: int,
                        goal: int, limit_m: float) -> np.ndarray:
    """Nodeごとの、`goal`までの一番短い道のり（m）。曲がりの禁止は見ないので、実際に走れる道より長くはならない。`limit_m`より遠い
    Nodeと、行けないNodeは無限大。"""
    order = np.argsort(edge_to, kind="stable")
    indptr = np.zeros(node_count + 1, dtype=np.int32)
    np.cumsum(np.bincount(edge_to, minlength=node_count), out=indptr[1:])
    weight = np.where(passable, np.asarray(length_m, dtype=np.float64), np.inf)
    return _shortest_lengths_to(indptr, kernel_array(edge_from[order], SEARCH_INDEX_DTYPE), kernel_array(weight[order], np.float64),
                                int(goal), float(limit_m))


@njit(cache=True, inline="always")
def turn_between(indptr: np.ndarray, target: np.ndarray, turn_cost: np.ndarray, state: int, then: int) -> float:
    """区間`state`から`then`へ曲がる費用。曲がれなければ無限大。"""
    for entry in range(indptr[state], indptr[state + 1]):
        if target[entry] == then:
            return turn_cost[entry]
    return np.inf


@njit(cache=True, nogil=True)
def _nearest_path(
    indptr: np.ndarray, target: np.ndarray, turn_cost: np.ndarray, edge_to: np.ndarray, cost: np.ndarray,
    x: np.ndarray, y: np.ndarray, z: np.ndarray, seconds_per_m: float, potential: np.ndarray, offset: float,
    entry: np.ndarray, entry_cost: np.ndarray, goal: int, cost_limit: float,
    onward: int, onward_indptr: np.ndarray, onward_target: np.ndarray, onward_cost: np.ndarray,
    best: np.ndarray, predecessor: np.ndarray, touched: np.ndarray,
) -> tuple[int, float, int]:
    """`PathSearch.shortest`の本体。戻りは、着いた区間（道が無ければ-1）・そこまでの費用・触った区間の数（`touched`の先頭からの数）。
    `onward`は着いたあとに走る区間（無ければ-1）。"""
    reached, reached_cost = -1, np.inf
    heap = empty_heap(HEAP_INITIAL_CAPACITY, True)
    size = 0
    count = 0
    gx, gy, gz = x[goal], y[goal], z[goal]
    for i in range(entry.shape[0]):
        state = entry[i]
        g = entry_cost[i] + cost[state]
        if not g < best[state]:
            continue
        node = edge_to[state]
        rest = max(seconds_per_m * math.sqrt((x[node] - gx) ** 2 + (y[node] - gy) ** 2 + (z[node] - gz) ** 2),
                   potential[state] + offset)
        if not g + rest <= cost_limit:
            continue
        if best[state] == np.inf:
            touched[count] = state
            count += 1
        best[state] = g
        heap, size = heap_push(heap, size, g + rest, state, g)
    # 列の先頭が、着いた道の費用を下回らなくなったら終わり。
    while size > 0 and heap[0][0] < reached_cost:
        g, state, size = heap_pop(heap, size)
        if g > best[state]:
            continue
        if edge_to[state] == goal:
            if onward < 0:
                return state, g, count
            # 曲がれない・曲がりの重い着き方なら、別の着き方（`goal`を通り過ぎて戻る道も含む）のほうが軽くなりうる。
            total = g + turn_between(onward_indptr, onward_target, onward_cost, state, onward)
            if total < reached_cost:
                reached, reached_cost = state, total
                cost_limit = min(cost_limit, total)
        for first in range(indptr[state], indptr[state + 1]):
            previous, at, previous_g = state, first, g
            # 行き先が1つしか無い区間は、待ち行列に積まずにそのまま先へたどる。
            while True:
                nxt = target[at]
                next_g = previous_g + cost[nxt] + turn_cost[at]
                if not next_g < best[nxt]:
                    break
                node = edge_to[nxt]
                rest = max(seconds_per_m * math.sqrt((x[node] - gx) ** 2 + (y[node] - gy) ** 2 + (z[node] - gz) ** 2),
                           potential[nxt] + offset)
                if not next_g + rest <= cost_limit:
                    break
                if best[nxt] == np.inf:
                    touched[count] = nxt
                    count += 1
                best[nxt] = next_g
                predecessor[nxt] = previous
                if node != goal and indptr[nxt + 1] - indptr[nxt] == 1:
                    previous, at, previous_g = nxt, indptr[nxt], next_g
                    continue
                heap, size = heap_push(heap, size, next_g + rest, nxt, next_g)
                break
    return (reached, reached_cost, count) if reached_cost <= cost_limit else (-1, np.inf, count)


@njit(cache=True, nogil=True)
def _wipe(touched: np.ndarray, count: int, best: np.ndarray, predecessor: np.ndarray) -> None:
    for i in range(count):
        best[touched[i]] = np.inf
        predecessor[touched[i]] = -1


#: 地球の半径（m）。`PathSearch`が、2点の直線距離を超えない距離（球の中を通る弦）を引くのに使う。
_EARTH_RADIUS_M = 6_371_000.0


class PathSearch:
    """2点の間の、費用が最小の道の探索（A*）。作業の場所を持ち、使った分だけを毎回戻す。1つを同時に2つのスレッドから使わない。"""

    def __init__(self, latitudes: np.ndarray, longitudes: np.ndarray, edge_to: np.ndarray):
        lat, lon = np.radians(np.asarray(latitudes, dtype=np.float64)), np.radians(np.asarray(longitudes, dtype=np.float64))
        self._position = (_EARTH_RADIUS_M * np.cos(lat) * np.cos(lon), _EARTH_RADIUS_M * np.cos(lat) * np.sin(lon),
                          _EARTH_RADIUS_M * np.sin(lat))
        self._edge_to = kernel_array(edge_to, SEARCH_INDEX_DTYPE)
        count = len(self._edge_to)
        self._no_potential = np.zeros(count)
        self._best = np.full(count, np.inf)
        self._predecessor = np.full(count, -1, dtype=np.int32)
        self._touched = np.empty(count, dtype=np.int32)

    def shortest(
        self, transitions: Transitions, cost: np.ndarray, entries: Entries, goal: int, seconds_per_m: float, *,
        cost_limit: float = np.inf, bound: tuple[np.ndarray, float] | None = None, onward: tuple[Transitions, int] | None = None,
    ) -> tuple[np.ndarray, float] | None:
        """`entries`の区間から`goal`へ着くまでの、費用が最小の道（区間の番号の並び、進む順）と、その費用。道が無いか、費用が
        `cost_limit`を超える道しか無ければNone。`seconds_per_m`は直線距離1mあたりの費用の下界。`bound`は区間ごとの値と足す数の組で、
        その和が「その区間を走り終えてから`goal`まで」の費用を超えないもの。`onward`は`goal`のあとに走る区間と、そこへ曲がる遷移で、
        渡せば、その曲がりの分まで含めて費用が最小の道を返す（費用にも含む）。"""
        potential, offset = (self._no_potential, -np.inf) if bound is None else bound
        after, then = (transitions, -1) if onward is None else onward
        end, spent, touched = _nearest_path(
            transitions.indptr, transitions.target, transitions.cost, self._edge_to, kernel_array(cost, EDGE_VALUE_DTYPE),
            *self._position, float(seconds_per_m), potential, float(offset), entries.states, entries.cost, int(goal),
            float(cost_limit), int(then), after.indptr, after.target, after.cost, self._best, self._predecessor, self._touched,
        )
        found = None if end < 0 else (walk_predecessors(self._predecessor, end)[::-1], float(spent))
        _wipe(self._touched, touched, self._best, self._predecessor)
        return found


@njit(cache=True, nogil=True)
def _grow_relay_tree(
    indptr: np.ndarray, target: np.ndarray, turn_cost: np.ndarray, cost: np.ndarray, length_m: np.ndarray, edge_to: np.ndarray,
    entry: np.ndarray, entry_cost: np.ndarray, home_m: np.ndarray, limit_m: float, join_m: float,
    last: int, arriving_best: np.ndarray, arriving_predecessor: np.ndarray,
    best: np.ndarray, dist: np.ndarray, predecessor: np.ndarray, usable: np.ndarray, waits: np.ndarray, touched: np.ndarray,
    through: np.ndarray, seen: np.ndarray,
) -> int:
    """`RelayTree.grow`の本体。戻りは触った区間の数。

    usable: 0=触っていない・1=使える・2=使えない。親から子へ受け継ぎ、使えない親から使える子は生まれないので、使える区間が待ち行列に
    無くなったら、そこから先に使える区間は無い。waits: 待ち行列にある区間の印（使えるなら1）。through: 手前の木の区間が`last`を
    通るか（0=まだ見ていない・1=通る・2=通らない）。"""
    count = 0
    seen_count = 0
    waiting = 0
    heap = empty_heap(HEAP_INITIAL_CAPACITY, False)
    size = 0
    for i in range(entry.shape[0]):
        state = entry[i]
        g = entry_cost[i] + cost[state]
        if not g < best[state] or not length_m[state] + home_m[state] <= limit_m:
            continue
        if usable[state] == 0:
            touched[count] = state
            count += 1
        elif waits[state] == 1:
            waiting -= 1
        best[state] = g
        dist[state] = length_m[state]
        mark = 1
        if length_m[state] >= join_m:
            mark, seen_count = _joins_naturally(state, edge_to, last, arriving_best, arriving_predecessor, through, seen, seen_count)
        usable[state] = mark
        waits[state] = mark
        waiting += int(mark == 1)
        heap, size = heap_push(heap, size, g, state)
    while size > 0 and waiting > 0:
        g, state, size = heap_pop(heap, size)
        if g > best[state]:
            continue
        waiting -= int(waits[state] == 1)
        waits[state] = 0
        for first in range(indptr[state], indptr[state + 1]):
            previous, at, previous_g = state, first, g
            # 行き先が1つしか無い区間は、待ち行列に積まずにそのまま先へたどる。
            while True:
                nxt = target[at]
                next_g = previous_g + cost[nxt] + turn_cost[at]
                d = dist[previous] + length_m[nxt]
                if not next_g < best[nxt] or not d + home_m[nxt] <= limit_m:
                    if previous != state:
                        # たどってきた区間は、費用がここまで下がりきったと分かるまで使えるかが決まらないので、端を積んで待つ。
                        waits[previous] = usable[previous]
                        waiting += int(usable[previous] == 1)
                        heap, size = heap_push(heap, size, previous_g, previous)
                    break
                mark = usable[previous]
                if mark == 1 and dist[previous] < join_m <= d:
                    mark, seen_count = _joins_naturally(
                        nxt, edge_to, last, arriving_best, arriving_predecessor, through, seen, seen_count)
                if usable[nxt] == 0:
                    touched[count] = nxt
                    count += 1
                elif waits[nxt] == 1:
                    waiting -= 1
                best[nxt] = next_g
                dist[nxt] = d
                predecessor[nxt] = previous
                usable[nxt] = mark
                if indptr[nxt + 1] - indptr[nxt] == 1:
                    waits[nxt] = 0
                    previous, at, previous_g = nxt, indptr[nxt], next_g
                    continue
                waits[nxt] = mark
                waiting += int(mark == 1)
                heap, size = heap_push(heap, size, next_g, nxt)
                break
    for i in range(seen_count):
        through[seen[i]] = 0
    return count


@njit(cache=True, inline="always")
def _joins_naturally(
    state: int, edge_to: np.ndarray, last: int, arriving_best: np.ndarray, arriving_predecessor: np.ndarray,
    through: np.ndarray, seen: np.ndarray, seen_count: int,
) -> tuple[int, int]:
    """手前の木で、区間`state`の終点へ着く一番軽い道が、途中の点へ着く区間`last`を通るなら1、通らなければ2。たどった区間を`through`に
    覚えて`seen`へ積み、積んだ数を一緒に返す。"""
    begin = seen_count
    current = arriving_best[edge_to[state]]
    while current >= 0 and through[current] == 0 and current != last:
        seen[seen_count] = current
        seen_count += 1
        through[current] = 2
        current = arriving_predecessor[current]
    if current >= 0 and (current == last or through[current] == 1):
        for i in range(begin, seen_count):
            through[seen[i]] = 1
        return 1, seen_count
    return 2, seen_count


@njit(cache=True, nogil=True)
def _fold_touched(touched: np.ndarray, count: int, edge_to: np.ndarray, best: np.ndarray, node_best: np.ndarray, nodes: np.ndarray) -> int:
    """触った区間から、Nodeごとの費用が最小の区間（同じ費用なら番号の小さいほう）を`node_best`へ、触ったNodeを`nodes`へ入れる。"""
    node_count = 0
    for i in range(count):
        state = touched[i]
        node = edge_to[state]
        held = node_best[node]
        if held < 0:
            nodes[node_count] = node
            node_count += 1
            node_best[node] = state
        elif best[state] < best[held] or (best[state] == best[held] and state < held):
            node_best[node] = state
    return node_count


@njit(cache=True, nogil=True)
def _clear_relay_tree(
    touched: np.ndarray, count: int, nodes: np.ndarray, node_count: int, best: np.ndarray, predecessor: np.ndarray,
    usable: np.ndarray, waits: np.ndarray, node_best: np.ndarray,
) -> None:
    for i in range(count):
        state = touched[i]
        best[state] = np.inf
        predecessor[state] = -1
        usable[state] = 0
        waits[state] = 0
    for i in range(node_count):
        node_best[nodes[i]] = -1


class RelayTree:
    """途中の点から先の、費用が最小の道の木。使える道の枝が残る間だけ広げる。作業の場所を持ち、次に広げるときに前の分を戻す。
    1つを同時に2つのスレッドから使わない。

    使える道は、途中の点から先の`join_m`の所まで、手前の木でも途中の点を通る道が一番軽いもの（途中の点へ寄らなくても通る道なので、
    途中の点で折れ曲がらない）。
    """

    def __init__(self, edge_to: np.ndarray, node_count: int):
        self._edge_to = kernel_array(edge_to, SEARCH_INDEX_DTYPE)
        count = len(self._edge_to)
        # 区間ごとの費用・道のり・親と、使えるか（1なら使える）。触っていない区間の費用は無限大。
        self.state_cost = np.full(count, np.inf)
        self.state_length_m = np.zeros(count)
        self.predecessor = np.full(count, -1, dtype=np.int32)
        self.usable = np.zeros(count, dtype=np.int8)
        # Nodeごとの、一番軽く着く区間（無ければ-1）と、触ったNode。
        self.node_best_state = np.full(node_count, -1, dtype=np.int32)
        self._nodes = np.empty(node_count, dtype=np.int32)
        self._waits = np.zeros(count, dtype=np.int8)
        self._touched = np.empty(count, dtype=np.int32)
        self._through = np.zeros(count, dtype=np.int8)
        self._seen = np.empty(count, dtype=np.int32)
        self._touched_count = 0
        self._node_count = 0

    def grow(
        self, transitions: Transitions, entries: Entries, cost: np.ndarray, length_m: np.ndarray, arriving: SearchTree, last: int,
        home_m: np.ndarray, limit_m: float, join_m: float,
    ) -> np.ndarray:
        """手前の木`arriving`の区間`last`で着いた途中の点から`entries`で走り出して広げ、触ったNodeを返す。`home_m`は区間ごとの、走り終えて
        から終点までの一番短い道のりで、道のりとの和が`limit_m`を超える道はたどらない。"""
        _clear_relay_tree(self._touched, self._touched_count, self._nodes, self._node_count, self.state_cost, self.predecessor,
                          self.usable, self._waits, self.node_best_state)
        self._touched_count = _grow_relay_tree(
            transitions.indptr, transitions.target, transitions.cost, kernel_array(cost, EDGE_VALUE_DTYPE),
            kernel_array(length_m, np.float64), self._edge_to, entries.states, entries.cost,
            kernel_array(home_m, np.float64), float(limit_m), float(join_m), int(last), arriving.node_best_state,
            arriving.predecessor, self.state_cost, self.state_length_m, self.predecessor, self.usable, self._waits, self._touched,
            self._through, self._seen,
        )
        self._node_count = _fold_touched(
            self._touched, self._touched_count, self._edge_to, self.state_cost, self.node_best_state, self._nodes)
        return self._nodes[:self._node_count]

"""Route Engine。

Road Graph（domain/graph.py）とEdge Cost（domain/leg_costs.py）を使って、2点間の
最小コスト経路を探索する。アルゴリズムは教科書どおりのDijkstra/A*で、独自のものは作らない。

探索の状態は**Nodeではなく有向Edge**で、遷移は`domain/turn_structure.py: TurnExpandedStructure`が持つ。

2点間探索も一対全の最短経路木も、numbaでJITした探索で求める（優先度キューはnumpy配列の
バイナリヒープ）。ライブラリ（scipy等）へ委ねられないのは**到達時刻をラベルとして
持ち回る**ためで、コストが辺の静的な属性である前提のライブラリでは時刻で変わるコストを
表せない。

Pythonから呼ぶ探索のJITはGILを放してコンパイルする（`nogil=True`）。`asyncio.to_thread`で流す間も
イベントループとほかの生成の探索が動くので、探索は渡された配列を読むだけにし、書く配列は関数の中で作る。

JITの中から呼ぶJIT（ヒープ等の部品）は、呼ぶ側と同じファイルに置く。`cache=True`のキャッシュはそのファイルが
変わったときだけ捨てられ、別のファイルにある呼び先の変更には気づかず、古い呼び先を焼いたまま読む。

Route Engineは、Costの中身（勾配がきつい、路面が悪い等）を一切知らない。ここで扱うのは
Road Graphのトポロジーと、既に計算済みのEdge Costのみ。
"""
import logging
import math
from dataclasses import dataclass, field
from typing import NamedTuple

import numpy as np
from numba import njit
from app.domain.stopwatch import elapsed_ms, start_timer
from app.domain.search_graph import (
    EDGE_VALUE_DTYPE,
    SEARCH_INDEX_DTYPE,
    kernel_array,
)
from app.domain.turn_structure import TurnExpandedStructure

logger = logging.getLogger("ridecompass.graph")


# --- 一対全最短経路木（フロンティア方式の周回生成の共通基盤） ---


# 優先度キューの初期容量（種の数＋この余裕）。満杯になれば倍へ伸びるため上限を当てる必要は
# 無く、**当ててはいけない**——コストが時刻で変わると押し込み回数が遷移数で頭打ちにならない。
# 小さく始めることで、伸長の経路が普通の探索で毎回通る（使われない分岐にしない）。
HEAP_INITIAL_SLACK = 64

# `tree_cost_table`が最初に並べる区間の数。帯の上限の距離は、たいていこの数の区間で埋まる
# （全区間を並べ替えるより部分の選び出しのほうが速い）。足りなければ4倍ずつ広げる。
_TREE_BOUND_FIRST_K = 4096
# `tree_cost_bound`の和と探索の和は足す順が違い、浮動小数の丸めの分だけずれうる。そのずれを覆う相対の余裕。
_TREE_BOUND_ROUNDING = 1e-9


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

    **満杯なら倍へ伸ばす**。コストが時刻で変わると「各状態は一度だけ確定する」が成り立たず
    （確定済みの状態が、後から別の時刻ビンを通る安い経路で更新されうる）、押し込み回数が
    遷移数で頭打ちにならない。JITは配列の境界を検査しないため、上限を決め打つと超えた瞬間に
    例外ではなく範囲外書き込みになる。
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


def time_bin_of(travelled: float, bin_seconds: float, bin_count: int) -> int:
    """出発からの経過時間`travelled`（秒）が落ちる時刻ビン。範囲外は端のビンへ寄せる。区間の表示も経路を
    たどってこれで同じビンを選ぶ（探索と表示が別のビンを読むと、同じ区間の風が食い違う）。

    探索の中では同じ本体をJITした`_time_bin_of_kernel`を展開する。Pythonから呼ぶ側がJITの版を呼ぶと、
    プロセスで最初の呼び出しがイメージに焼いていないコンパイルを払う。
    """
    time_bin = int(travelled / bin_seconds)
    if time_bin >= bin_count:
        return bin_count - 1
    if time_bin < 0:
        return 0
    return time_bin


_time_bin_of_kernel = njit(cache=True, inline="always")(time_bin_of)


@njit(cache=True, nogil=True)
def _turn_expanded_dijkstra(
    indptr: np.ndarray,
    target_state: np.ndarray,
    turn_seconds: np.ndarray,
    turn_cost: np.ndarray,
    edge_cost: np.ndarray,
    edge_seconds: np.ndarray,
    edge_length_m: np.ndarray,
    bin_seconds: float,
    entry_states: np.ndarray,
    cost_limit: float,
    node_of_state: np.ndarray,
    node_lower_bound: np.ndarray,
    capacity: int,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """状態＝有向区間・辺＝ターンの一対全Dijkstra（JITコンパイル）。

    `entry_states`（始点から出る区間、または目的地へ入る区間）をその区間自身のコストで
    種にし、コストに状態のNode（`node_of_state`）の下限`node_lower_bound`を足した値が`cost_limit`を超える状態を木に入れない。
    実距離と素の所要時間は緩和のたびにそのまま積むため、前任者を遡り直す積算が要らない。

    `edge_cost`・`edge_seconds`は`(時刻ビン, 状態)`。`_turn_expanded_astar`と同じ1ラベル法で、
    状態ごとにコスト最小の1本だけを保つ。
    """
    state_count = edge_length_m.shape[0]
    bin_count = edge_cost.shape[0]
    best = np.full(state_count, np.inf)
    arrival = np.full(state_count, np.inf)
    length = np.full(state_count, np.nan)
    predecessor = np.full(state_count, -1, dtype=np.int64)
    heap = empty_heap(capacity, False)
    size = 0

    for i in range(entry_states.shape[0]):
        state = entry_states[i]
        g = edge_cost[0, state]
        if not np.isfinite(g) or g + node_lower_bound[node_of_state[state]] > cost_limit or g >= best[state]:
            continue
        best[state] = g
        arrival[state] = edge_seconds[0, state]
        length[state] = edge_length_m[state]
        heap, size = heap_push(heap, size, g, state)

    while size > 0:
        g, state, size = heap_pop(heap, size)
        if g > best[state]:
            continue
        travelled = arrival[state]
        time_bin = _time_bin_of_kernel(travelled, bin_seconds, bin_count)
        for entry in range(indptr[state], indptr[state + 1]):
            nxt = target_state[entry]
            cost = edge_cost[time_bin, nxt]
            if not np.isfinite(cost):
                continue
            next_g = g + cost + turn_cost[entry]
            if next_g + node_lower_bound[node_of_state[nxt]] > cost_limit or next_g >= best[nxt]:
                continue
            best[nxt] = next_g
            arrival[nxt] = travelled + edge_seconds[time_bin, nxt] + turn_seconds[entry]
            length[nxt] = length[state] + edge_length_m[nxt]
            predecessor[nxt] = state
            heap, size = heap_push(heap, size, next_g, nxt)
    return best, predecessor, length, arrival


@dataclass
class TurnExpandedTree:
    """状態＝有向Edgeの一対全最短経路木。`state_*`は区間の番号順、
    `node_*`はNode index順。

    「起点Nodeのコスト0」という状態を持たない——状態の空間に
    「まだ走っていない」が無いため、起点Nodeの`node_cost`は「起点へ戻ってくるコスト」に
    なる。起点を0として扱いたい呼び出し元は自分で上書きする。
    """

    # 仮想始点から各状態への最小コスト。到達不能はinf。
    state_cost: np.ndarray
    # 木に沿った実距離（m）の積算。到達不能はNaN。
    state_length_m: np.ndarray
    # 木に沿った所要時間（秒）の積算。到達不能はinf。
    state_seconds: np.ndarray
    # Nodeごとの最小コストと、そのコストでNodeへ入る状態（到達不能は-1）。
    node_cost: np.ndarray
    node_best_state: np.ndarray
    # `node_best_state`に対応する実距離（m）・所要時間（秒）。到達不能はNaN。
    node_length_m: np.ndarray
    node_seconds: np.ndarray
    # 木の親となる状態。始点の区間・到達不能は-1。既定値を持たせない——省略できると、渡し忘れた木が黙って
    # 「どの状態からも経路が1本も辿れない」ふるまいになる。
    predecessor: np.ndarray = field(repr=False, compare=False)


def build_turn_expanded_tree(
    structure: TurnExpandedStructure,
    edge_cost: np.ndarray,
    edge_length_m: np.ndarray,
    entry_state_indices: np.ndarray,
    node_count: int,
    *,
    reverse: bool = False,
    cost_limit: float = np.inf,
    node_lower_bound: np.ndarray | None = None,
    edge_seconds: np.ndarray,
    bin_seconds: float = np.inf,
    transition_cost: np.ndarray,
) -> TurnExpandedTree:
    """状態＝有向Edgeの一対全Dijkstra（numba、前任者付き）。

    `reverse=True`は遷移の向きだけを反転する（ターンの時間と費用は元の進行方向のまま）。費用には遷移ごとの費用
    `transition_cost`（前向きの遷移の並び。区間の費用と同じく呼び手が値で渡す）、時間にはターンの時間
    （`TurnExpandedStructure.turn_seconds`）を足す。
    「その区間から目的地まで」のコストが求まる。

    `edge_cost`は1次元（時刻に依存しない）か`(時刻ビン, 状態)`の2次元で、素の所要時間
    `edge_seconds`を同じ形で渡す。ビンが2本以上なら`bin_seconds`も渡す（`turn_expanded_shortest_path`と
    同じ契約）。**逆向きの木は時刻ビンを使えない**——目的地から遡るため各状態の到達時刻が決まらない。
    呼び出し元は1本のビンで呼ぶこと（`reverse=True`へ複数ビンを渡すと`ValueError`）。

    `cost_limit`を超える状態は木に入れない。`node_lower_bound`（Node index順）を渡すと、状態の費用にその状態のNode（前向きは
    着くNode、逆向きは出るNode）の値を足して`cost_limit`と比べる。そこから先の費用の一貫した下界（区間`u→v`で下限(u) ≤
    区間の費用＋下限(v)）を渡すと、木の費用＋下限(n)が`cost_limit`以下のNode nの費用は、渡さない木と同じになる。
    """
    state_count = structure.state_count
    cost_bins, seconds_bins = time_bin_arrays(
        "build_turn_expanded_tree", edge_cost, edge_seconds, bin_seconds
    )
    if reverse and cost_bins.shape[0] > 1:
        # 逆向きの木の`arrival`は「そこから目的地までの残り時間」で、出発からの経過時間では
        # ない。ビンを引くとその残り時間で引かれ、例外もNaNも出ないまま時刻が反転した条件で
        # 評価した経路が返る。
        raise ValueError(
            "build_turn_expanded_tree(reverse=True) cannot use time bins: "
            f"got {cost_bins.shape[0]} bins (pass a single bin; the reverse tree has no arrival clock)"
        )
    transition_seconds = structure.turn_seconds
    if reverse:
        indptr, target_state, order = structure.reverse_transitions()
        transition_seconds, transition_cost = transition_seconds[order], np.asarray(transition_cost)[order]
    else:
        indptr, target_state = structure.indptr, structure.target_state
    # Nodeごとに最小コストの状態を1つ選ぶ（正方向はNodeへ入る状態、逆方向は出る状態）。
    incoming = structure.edge_from if reverse else structure.edge_to
    if node_lower_bound is None:
        node_lower_bound = np.zeros(node_count)
    started = start_timer()
    state_cost, predecessor, state_length_m, state_seconds = _turn_expanded_dijkstra(
        kernel_array(indptr, SEARCH_INDEX_DTYPE), kernel_array(target_state, SEARCH_INDEX_DTYPE),
        kernel_array(transition_seconds, EDGE_VALUE_DTYPE), kernel_array(transition_cost, EDGE_VALUE_DTYPE),
        kernel_array(cost_bins, EDGE_VALUE_DTYPE), kernel_array(seconds_bins, EDGE_VALUE_DTYPE),
        kernel_array(edge_length_m, np.float64), float(bin_seconds),
        kernel_array(entry_state_indices, np.int64), float(cost_limit),
        kernel_array(incoming, np.int64), kernel_array(node_lower_bound, np.float64),
        len(entry_state_indices) + HEAP_INITIAL_SLACK,
    )
    dijkstra_ms = elapsed_ms(started)

    fold_started = start_timer()
    node_best_state = _node_best_states(kernel_array(incoming, np.int64), state_cost, int(node_count))
    reached = np.flatnonzero(node_best_state >= 0)
    best = node_best_state[reached]
    node_cost = np.full(node_count, np.inf)
    node_length_m = np.full(node_count, np.nan)
    node_seconds = np.full(node_count, np.nan)
    node_cost[reached] = state_cost[best]
    node_length_m[reached] = state_length_m[best]
    node_seconds[reached] = state_seconds[best]

    logger.info(
        "turn_expanded_tree reverse=%s states=%d bins=%d dijkstra_ms=%d fold_ms=%d",
        reverse, state_count, cost_bins.shape[0], dijkstra_ms,
        elapsed_ms(fold_started),
    )
    return TurnExpandedTree(
        state_cost=state_cost, state_length_m=state_length_m,
        state_seconds=state_seconds, node_cost=node_cost, node_best_state=node_best_state,
        node_length_m=node_length_m, node_seconds=node_seconds,
        predecessor=predecessor,
    )


@njit(cache=True, nogil=True)
def _node_best_states(node_of_state: np.ndarray, state_cost: np.ndarray, node_count: int) -> np.ndarray:
    """Nodeごとに、費用が有限で最小の状態（無ければ-1）。同じ費用なら番号の小さい状態を残す（厳密な`<`で先に見たものを残す）。

    numpyの`ufunc.at`は群ごとの最小の値までしか取れず、その番号を並べ替えずに取る標準の関数が無いので、1回の走査で持つ。
    """
    best_state = np.full(node_count, -1, dtype=np.int64)
    best_cost = np.full(node_count, np.inf)
    for state in range(len(state_cost)):
        node = node_of_state[state]
        if state_cost[state] < best_cost[node]:
            best_cost[node] = state_cost[state]
            best_state[node] = state
    return best_state


@dataclass(frozen=True)
class TreeCostTable:
    """区間ごとの重さ（どの時刻ビンの費用の最大＋入る遷移の費用の最大）を重さ/実距離の大きい順に並べた、先頭からの累積の
    実距離`length_m`と累積の重さ`weight`（`tree_cost_table`）。`complete`なら全区間を並べ終えている（でなければ、並べた分の
    累積の実距離が作るときに渡した長さに届いている）。

    木の経路は同じ区間を2度通らないので、実距離L以内で届く状態の木の費用は、区間を丸ごと足してLに届かせた和
    （`tree_cost_bound`）以下になる。重さを実距離Lまで分数で詰めた最大（`fractional_at`）は、その和以下になる。"""

    length_m: np.ndarray
    weight: np.ndarray
    complete: bool

    def covers(self, length_m: float) -> bool:
        return self.complete or (len(self.length_m) > 0 and float(self.length_m[-1]) >= length_m)

    def fractional_at(self, length_m: float) -> float:
        """重さを実距離`length_m`まで分数で詰めた最大（並べた分で足りること。`covers`）。"""
        if length_m <= 0 or len(self.length_m) == 0:
            return 0.0
        full = int(np.searchsorted(self.length_m, length_m, side="right"))
        packed_m = float(self.length_m[full - 1]) if full else 0.0
        packed = float(self.weight[full - 1]) if full else 0.0
        if full == len(self.length_m):
            return packed
        # 丸ごと入らない次の区間は、累積がlength_mを超えるので実距離が正。その重さ/実距離で残りを詰める。
        size = float(self.length_m[full]) - packed_m
        return packed + (length_m - packed_m) * (float(self.weight[full]) - packed) / size


def tree_cost_table(
    structure: TurnExpandedStructure, edge_cost: np.ndarray, edge_length_m: np.ndarray, length_m: float,
    transition_cost: np.ndarray,
) -> TreeCostTable:
    """前向きの`build_turn_expanded_tree`へ同じ`edge_cost`・`transition_cost`を渡したときの`TreeCostTable`を、累積の実距離が
    `length_m`に届くまで並べたもの。費用の合成（割り増し・密度・罰）・待ち・走行モデルの形に依らず成り立つ。"""
    cost_bins = _as_time_bins("tree_cost_table", edge_cost)
    finite = np.isfinite(cost_bins)
    reachable = finite.any(axis=0)
    entry_cost = np.zeros(structure.state_count)
    # 通れない遷移（費用が無限大）は木に入らないので、上界に数えない。
    transition_cost = np.asarray(transition_cost, dtype=np.float64)
    np.maximum.at(entry_cost, structure.target_state, np.where(np.isfinite(transition_cost), transition_cost, 0.0))
    weight = (np.max(cost_bins, axis=0, initial=0.0, where=finite) + entry_cost)[reachable]
    size = np.asarray(edge_length_m, dtype=np.float64)[reachable]
    ratio = np.divide(weight, size, out=np.full(weight.shape, np.inf), where=size > 0)
    k = _TREE_BOUND_FIRST_K
    while True:
        top = np.argpartition(-ratio, k - 1)[:k] if k < len(ratio) else np.arange(len(ratio))
        top = top[np.argsort(-ratio[top], kind="stable")]
        cumulative_m = np.cumsum(size[top])
        complete = len(top) == len(ratio)
        if complete or cumulative_m[-1] >= length_m:
            return TreeCostTable(cumulative_m, np.cumsum(weight[top]), complete)
        k *= 4


def tree_cost_bound(
    structure: TurnExpandedStructure, edge_cost: np.ndarray, edge_length_m: np.ndarray, length_m: float,
    transition_cost: np.ndarray,
) -> float:
    """前向きの`build_turn_expanded_tree`へ同じ`edge_cost`・`transition_cost`を渡したとき、実距離`length_m`以内で届く状態の
    木の費用を下回らない値（`cost_limit`に渡すと、その状態を1つも打ち切らない上界）。`TreeCostTable`の重さを大きい順に、
    実距離の合計が`length_m`に届くまで区間を丸ごと足した和（貪欲）。"""
    table = tree_cost_table(structure, edge_cost, edge_length_m, length_m, transition_cost)
    if len(table.length_m) == 0:
        return 0.0
    filled = min(int(np.searchsorted(table.length_m, length_m, side="left")), len(table.length_m) - 1)
    return float(table.weight[filled]) * (1.0 + _TREE_BOUND_ROUNDING)


@njit(cache=True, nogil=True)
def walk_predecessors(predecessor: np.ndarray, state: int) -> np.ndarray:
    """`state`から探索の始点まで前任者（-1で終わる）を辿った状態（＝Edge index）の列。"""
    count = 0
    current = state
    while current >= 0:
        count += 1
        current = predecessor[current]
    edges = np.empty(count, dtype=np.int64)
    current = state
    for position in range(count):
        edges[position] = current
        current = predecessor[current]
    return edges


def walk_from_source(predecessor: np.ndarray, state_index: int) -> list[int]:
    """前向きの探索で、始点→`state_index`の経路を進行順に返す。"""
    return walk_predecessors(predecessor, int(state_index))[::-1].tolist()

def _as_time_bins(caller: str, values: np.ndarray) -> np.ndarray:
    """1次元のEdge配列を`(1, 状態)`の時刻ビン形式へ揃える（2次元ならそのまま）。

    3次元以上は送出する。黙って`(1, n)`へ潰すと、後段のビン数の食い違いの検査もすり抜け、
    JITした探索が範囲外を読む。
    """
    array = np.asarray(values, dtype=EDGE_VALUE_DTYPE)
    if array.ndim > 2:
        raise ValueError(f"{caller}: expected a 1-D or 2-D array, got {array.shape}")
    return array if array.ndim == 2 else array.reshape(1, -1)


def time_bin_arrays(
    caller: str, edge_cost: np.ndarray, edge_seconds: np.ndarray, bin_seconds: float
) -> tuple[np.ndarray, np.ndarray]:
    """コスト配列と素の所要時間配列を`(時刻ビン, 状態)`へ揃え、時刻で引く契約を確かめる。

    ビンが2本以上あるとき、探索は出発からの経過時間でビンを選ぶ。そのためビンの幅が要り、
    欠けると全区間が先頭のビンに落ちて**時刻ごとの風が黙って効かなくなる**——例外もNaNも
    出さずに結果だけが変わる。

    2つの配列の形が違えば送出する。JITした探索は配列の境界を検査しないため、ビン数が
    食い違うと範囲外の読み出しになる。
    """
    cost_bins = _as_time_bins(caller, edge_cost)
    if cost_bins.shape[0] > 1:
        if not math.isfinite(bin_seconds) or bin_seconds <= 0:
            raise ValueError(
                f"{caller}: time-binned edge_cost needs a positive finite bin_seconds "
                f"(got {bin_seconds}; every state would fall into the first bin)"
            )
    seconds_bins = _as_time_bins(caller, edge_seconds)
    if seconds_bins.shape != cost_bins.shape:
        raise ValueError(
            f"{caller}: edge_seconds{seconds_bins.shape} does not match edge_cost{cost_bins.shape}"
        )
    return cost_bins, seconds_bins


@njit(cache=True, nogil=True)
def _turn_expanded_astar(
    indptr: np.ndarray,
    target_state: np.ndarray,
    turn_seconds: np.ndarray,
    turn_cost: np.ndarray,
    edge_to: np.ndarray,
    edge_cost: np.ndarray,
    edge_seconds: np.ndarray,
    bin_seconds: float,
    node_heuristic: np.ndarray,
    origin_states: np.ndarray,
    goal_node: int,
    capacity: int,
) -> tuple[np.ndarray, int]:
    """状態＝有向区間・辺＝ターンのA*（JITコンパイル）。

    ヒープには`f = g + 目的地までの費用の下界`をキーとして、積んだ時点の`g`と一緒に
    積み、取り出したときに`g`が`best`より大きければ古いエントリとして捨てる。戻り値は
    前任者の配列と、目的地へ入った状態（到達不能なら-1）。

    `edge_cost`・`edge_seconds`は`(時刻ビン, 状態)`の2次元で、出発からの経過時間を
    `bin_seconds`で割ったビンの行を引く。時刻に依存しない探索はビン1本で呼ぶ。
    **状態ごとに保つラベルはコスト最小の1本だけ**（1ラベル法）——コストは時間そのものでは
    ないため、「コストは高いが早く着く」経路が後でコスト最小になる可能性を捨てる近似になる。
    """
    state_count = edge_to.shape[0]
    bin_count = edge_cost.shape[0]
    best = np.full(state_count, np.inf)
    arrival = np.full(state_count, np.inf)
    predecessor = np.full(state_count, -1, dtype=np.int64)
    heap = empty_heap(capacity, True)
    size = 0

    for i in range(origin_states.shape[0]):
        state = origin_states[i]
        g = edge_cost[0, state]
        if not np.isfinite(g) or g >= best[state]:
            continue
        best[state] = g
        arrival[state] = edge_seconds[0, state]
        f = g + node_heuristic[edge_to[state]]
        heap, size = heap_push(heap, size, f, state, g)

    goal_state = -1
    while size > 0:
        g, state, size = heap_pop(heap, size)
        if g > best[state]:
            continue
        if edge_to[state] == goal_node:
            goal_state = state
            break
        travelled = arrival[state]
        time_bin = _time_bin_of_kernel(travelled, bin_seconds, bin_count)
        for entry in range(indptr[state], indptr[state + 1]):
            nxt = target_state[entry]
            cost = edge_cost[time_bin, nxt]
            if not np.isfinite(cost):
                continue
            next_g = g + cost + turn_cost[entry]
            if next_g >= best[nxt]:
                continue
            best[nxt] = next_g
            arrival[nxt] = travelled + edge_seconds[time_bin, nxt] + turn_seconds[entry]
            predecessor[nxt] = state
            next_f = next_g + node_heuristic[edge_to[nxt]]
            heap, size = heap_push(heap, size, next_f, nxt, next_g)
    return predecessor, goal_state


def turn_expanded_shortest_path(
    structure: TurnExpandedStructure,
    edge_cost: np.ndarray,
    node_heuristic: np.ndarray,
    origin_states: np.ndarray,
    goal_node_index: int,
    edge_seconds: np.ndarray,
    bin_seconds: float = np.inf,
    *,
    transition_cost: np.ndarray,
) -> list[int] | None:
    """起点から出る区間`origin_states`から`goal_node_index`までの最小コスト経路を、
    Edge index列（進行順）で返す。到達不能ならNone。

    **コストの単位は秒**（`edge_cost`は区間ごとの体感所要時間、遷移ごとの費用`transition_cost`も秒）。素の所要時間で
    選ぶなら、`edge_cost`に所要時間、`transition_cost`にターンの時間に罰を足した探索の重み
    （`domain/turn_structure.py: turn_search_seconds`。罰は所要時間で選ぶ経路も越えない）を渡す。
    `node_heuristic`はNodeごとの目的地までの費用（`edge_cost`と`transition_cost`の和）の下界（秒）で、呼び出し元が
    作る（`domain/route_search.py: heuristic_seconds`）。

    `edge_cost`は1次元（時刻に依存しない）か`(時刻ビン, 状態)`の2次元で、素の所要時間
    `edge_seconds`を同じ形で渡す——探索が出発からの経過時間を持ち回り、その時刻のビンから
    コストと所要時間を引く。ビンが2本以上なら幅`bin_seconds`も渡す。
    """
    cost_bins, seconds_bins = time_bin_arrays(
        "turn_expanded_shortest_path", edge_cost, edge_seconds, bin_seconds
    )
    capacity = len(origin_states) + HEAP_INITIAL_SLACK
    predecessor, goal_state = _turn_expanded_astar(
        kernel_array(structure.indptr, SEARCH_INDEX_DTYPE), kernel_array(structure.target_state, SEARCH_INDEX_DTYPE),
        kernel_array(structure.turn_seconds, EDGE_VALUE_DTYPE), kernel_array(transition_cost, EDGE_VALUE_DTYPE),
        kernel_array(structure.edge_to, np.int64),
        kernel_array(cost_bins, EDGE_VALUE_DTYPE), kernel_array(seconds_bins, EDGE_VALUE_DTYPE), float(bin_seconds),
        kernel_array(node_heuristic, np.float64),
        kernel_array(origin_states, np.int64), int(goal_node_index), capacity,
    )
    if goal_state < 0:
        return None
    return walk_from_source(predecessor, goal_state)


class RelaxedGraph(NamedTuple):
    """下界を求める緩めた道路網（`relaxed_graph`）。Nodeごとの入ってくる区間（`indptr`の範囲）の始点`tail`と重み`weight`。"""

    indptr: np.ndarray
    tail: np.ndarray
    weight: np.ndarray


def relaxed_graph(edge_from: np.ndarray, edge_to: np.ndarray, edge_cost: np.ndarray, node_count: int) -> RelaxedGraph:
    """`edge_cost`（1次元か`(時刻ビン, 区間)`）の区間ごとのビンの最小を重みにし、曲がる所の費用と禁止を除いた道路網を、
    行き先から後ろ向きにたどれる形で組む。行き先に依らないので、同じ費用で何か所へ下界を求めても1回だけ組む。"""
    # 探索と同じ丸めの費用から作る——丸める前の値で作ると、丸めで下がった区間の分だけ下界が探索の費用を超えうる。
    cheapest = np.asarray(edge_cost, dtype=EDGE_VALUE_DTYPE)
    if cheapest.ndim == 2:
        cheapest = cheapest.min(axis=0)
    order = np.argsort(edge_to, kind="stable")
    indptr = np.zeros(node_count + 1, dtype=np.int64)
    np.cumsum(np.bincount(edge_to, minlength=node_count), out=indptr[1:])
    return RelaxedGraph(indptr, kernel_array(edge_from[order], np.int64), kernel_array(cheapest[order], np.float64))


def cost_lower_bounds_to(graph: RelaxedGraph, goal_node_index: int, stop_node_index: int = -1) -> np.ndarray:
    """Nodeごとの`goal_node_index`までの費用の下界（秒）。到達できないNodeはinf。

    緩めた道路網（`relaxed_graph`）を終点から後ろ向きにたどるNodeのDijkstra。遷移の費用は0以上で、禁止を除くと通れる経路が
    増えるだけなので、どの時刻に通っても真の費用を上回らない。さらに区間`u→v`について下界(u) ≤ 区間の最小の費用＋下界(v)が
    成り立つ（一貫する）ので、`turn_expanded_shortest_path`の`node_heuristic`に渡すと、状態を開き直さない探索のままで
    最小の経路を返す。

    `stop_node_index`（探索の出発のNode）を渡すと、そこを確定した所で打ち切り、確定していないNodeを打ち切った所の値 B に
    する。確定していないNodeの最短は B 以上なので下界のままで、確定したNode（値は B 以下）との区間でも一貫は崩れない。
    出発から行き先への探索が開くのは、ほぼ下界が B より小さい所なので、道路網の全体をたどらずに済む。
    """
    return _backward_node_dijkstra(graph.indptr, graph.tail, graph.weight, int(goal_node_index), int(stop_node_index))


@njit(cache=True, nogil=True)
def _backward_node_dijkstra(indptr: np.ndarray, tail: np.ndarray, weight: np.ndarray, goal: int, stop: int) -> np.ndarray:
    """終点`goal`から入ってくる区間（Nodeごとに`indptr`の範囲、始点`tail`・重み`weight`）を逆にたどるDijkstra。`stop`
    （0以上）を確定したら打ち切り、確定していないNodeをその値にする。"""
    best = np.full(indptr.shape[0] - 1, np.inf)
    settled = np.zeros(indptr.shape[0] - 1, dtype=np.bool_)
    best[goal] = 0.0
    heap = empty_heap(HEAP_INITIAL_SLACK, False)
    heap, size = heap_push(heap, 0, 0.0, goal)
    while size > 0:
        g, node, size = heap_pop(heap, size)
        if g > best[node]:
            continue
        settled[node] = True
        if node == stop:
            return np.where(settled, best, g)
        for entry in range(indptr[node], indptr[node + 1]):
            cost = weight[entry]
            if not np.isfinite(cost):
                continue
            nxt = tail[entry]
            next_g = g + cost
            if next_g < best[nxt]:
                best[nxt] = next_g
                heap, size = heap_push(heap, size, next_g, nxt)
    return best

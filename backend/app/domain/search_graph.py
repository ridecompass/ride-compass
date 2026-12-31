"""探索用グラフ（区間の番号の並び）と、同じ番号を持つCSRの構造。"""
from dataclasses import dataclass
from functools import cached_property

import numpy as np
from numba import njit
from numpy.typing import ArrayLike, NDArray


@dataclass
class LazyRoadGraph:
    """探索グラフのトポロジ表現。

    Node・区間とも番号で扱う。区間の番号（`edge_rows`の添字）は探索の状態でもあり、
    `(始点, 終点)`の昇順に並ぶ。コストは持たない——リクエストごとに変わるため、探索へは別に
    合成した配列を渡す。同じノード対を結ぶ道が何本あっても、全部を別の区間として持つ（元の行の順に並ぶ）。
    """

    node_count: int
    # 区間の番号→元の区間の行（探索の材料の表の行）。
    edge_rows: np.ndarray
    edge_from: np.ndarray
    edge_to: np.ndarray


def build_lazy_road_graph(edge_from: np.ndarray, edge_to: np.ndarray, node_count: int) -> LazyRoadGraph:
    """区間の始点・終点（元の行の順）から`LazyRoadGraph`を組む（Hard Constraint自体は
    評価しない。除外は呼び出し元がcost=math.infで表現する）。"""
    tail = np.asarray(edge_from, dtype=np.int64)
    head = np.asarray(edge_to, dtype=np.int64)
    order = np.argsort(tail * node_count + head, kind="stable")
    return LazyRoadGraph(node_count=node_count, edge_rows=order, edge_from=tail[order], edge_to=head[order])


def range_positions(start: np.ndarray, counts: np.ndarray) -> np.ndarray:
    """範囲`[start[i], start[i] + counts[i])`を順につないだ位置。"""
    start, counts = np.asarray(start, dtype=np.int64), np.asarray(counts, dtype=np.int64)
    return np.repeat(start - (np.cumsum(counts) - counts), counts) + np.arange(int(counts.sum()), dtype=np.int64)


def range_members(start: np.ndarray, counts: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """範囲を順につないだときの、（何番目の範囲か, 位置）。"""
    return np.repeat(np.arange(len(counts)), counts), range_positions(start, counts)


def row_starts(rows: np.ndarray, count: int) -> np.ndarray:
    """行の番号`rows`（0〜`count`-1）の順に並べたときの、行ごとの範囲の境目（`count`+1個）。"""
    return np.concatenate([[0], np.cumsum(np.bincount(rows, minlength=count))])


@njit(cache=True, nogil=True)
def sorted_position(values: np.ndarray, low: int, high: int, value: int) -> int:
    """昇順の`values[low:high]`で、`value`より小さくない最初の位置（無ければ`high`）。"""
    while low < high:
        middle = (low + high) >> 1
        if values[middle] < value:
            low = middle + 1
        else:
            high = middle
    return low


@njit(cache=True, nogil=True)
def reversed_rows(start: np.ndarray, to: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """行ごとに行き先を並べた表を、行き先から引く表へ直した`(行き先ごとの範囲, 元の行, 元の並びでの位置)`。元の行は昇順。"""
    begin = np.zeros(len(start), dtype=np.int64)
    for row in to:
        begin[row + 1] += 1
    begin = np.cumsum(begin)
    at = begin.copy()
    source, position = np.empty(len(to), dtype=np.int32), np.empty(len(to), dtype=np.int32)
    for row in range(len(start) - 1):
        for k in range(start[row], start[row + 1]):
            source[at[to[k]]], position[at[to[k]]] = row, k
            at[to[k]] += 1
    return begin, source, position


def kept_rows(start: np.ndarray, values: np.ndarray, keep: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """行ごとに並べた表`(範囲, 値)`の、`keep`が真の値だけの表。"""
    return np.concatenate([[0], np.cumsum(keep)])[start], values[keep]


def run_starts(sorted_values: np.ndarray) -> np.ndarray:
    """並べ替えた配列で、同じ値が続く並びの先頭の位置を真にした真偽配列。"""
    first = np.ones(len(sorted_values), dtype=bool)
    first[1:] = sorted_values[1:] != sorted_values[:-1]
    return first


# 探索の構造（CSR・ターン構造）の番号の列のdtype。Node数・Edge数・遷移の数はint32の値域に対して
# 桁違いに小さく、生成1回ぶんの一時的なメモリを半減できる。
SEARCH_INDEX_DTYPE = np.int32
# 区間・遷移ごとに持つ値の列（費用・所要時間・ターンの待ち・点数・材料の値）のdtype。足し合わせはfloat64で行う
# ——float32の桁で足すと、長い経路ほど誤差が積もる。
EDGE_VALUE_DTYPE = np.float32
#: `EDGE_VALUE_DTYPE`の配列の型注釈。欄をこれで注釈すると、要素の型が静的に分かる配列（型を書いて作った配列）のうち、ほかの型の
#: ものを入れたときに型検査が断る（`np.ndarray`と注釈した配列から作ったものは、要素の型が分からないので断らない）。
EdgeValues = NDArray[EDGE_VALUE_DTYPE]


def kernel_array(values: ArrayLike, dtype: type) -> np.ndarray:
    """JIT（numba）へ渡す配列を、1つの型（dtype・C順・書き込み可）へ揃える。揃っている配列は写さない。

    numbaは引数の型（dtype・並び・読み取り専用か）ごとに別々にコンパイルする。揃えずに渡すと、
    イメージの組み立てで焼いたコンパイル結果（`domain/route_kernels.py: compile_route_kernels`）と型の違う呼び出しが、
    本番の最初のルート生成でコンパイルを払う。呼び手から受けた配列をJITへ渡す所は、どれもこれを通す（JITが返した配列は
    型が決まっているので、そのまま渡してよい）。
    """
    array: np.ndarray = np.ascontiguousarray(values, dtype=dtype)
    return array if array.flags.writeable else array.copy()


@dataclass
class CsrGraphStructure:
    """`LazyRoadGraph`と同じNode/区間の番号を持つCSR（圧縮行格納）表現の**構造のみ**。

    Edge重み（コスト）はリクエストごとに変わるため持たない。区間は`(始点, 終点)`の昇順に並ぶので、CSRのエントリの位置が
    そのまま区間の番号（コスト配列の行）で、各行の中は終点の昇順。
    """

    # 標準CSR: 行（from Node index）ごとのエントリ範囲。長さはNodeの数+1。
    indptr: np.ndarray
    # CSRエントリ順のto Node index（各行内で昇順）。
    indices: np.ndarray

    @cached_property
    def arriving(self) -> tuple[np.ndarray, np.ndarray]:
        """Nodeごとの範囲と、そこへ着く区間の番号（各行内で昇順）。"""
        begin, _, edges = reversed_rows(self.indptr, self.indices)
        return begin, edges


def _build_csr_structure(lazy_graph: LazyRoadGraph) -> CsrGraphStructure:
    """`LazyRoadGraph`（区間は`(始点, 終点)`の昇順）からCSR構造を組む。"""
    return CsrGraphStructure(
        indptr=row_starts(lazy_graph.edge_from, lazy_graph.node_count).astype(SEARCH_INDEX_DTYPE),
        indices=lazy_graph.edge_to.astype(SEARCH_INDEX_DTYPE),
    )


def reverse_edge_indices(lazy_graph: LazyRoadGraph, road_key: np.ndarray) -> np.ndarray:
    """区間ごとの、同じ道を逆に走る区間の番号（無ければ-1。一方通行等）。`road_key`は元の行の順の、道の番号（行きと帰りの2本だけが
    同じ番号を持つ。`domain/road_network.py: edge_key`）。"""
    key = np.asarray(road_key)[lazy_graph.edge_rows]
    order = np.argsort(key, kind="stable")
    paired = np.flatnonzero(key[order][1:] == key[order][:-1])
    there, back = order[paired], order[paired + 1]
    reverse = np.full(len(key), -1, dtype=SEARCH_INDEX_DTYPE)
    reverse[there], reverse[back] = back, there
    return reverse


@dataclass
class SearchGraphStatics:
    """探索用グラフの静的な派生物一式。リクエストごとに変わる値（コスト配列）は含めない。"""

    csr: CsrGraphStructure
    # 区間の番号順の実距離（m）。
    edge_length_m: np.ndarray
    # 区間ごとの、同じ道を逆に走る区間の番号（無ければ-1。`reverse_edge_indices`）。
    reverse_edge: np.ndarray


def build_search_graph_statics(lazy_graph: LazyRoadGraph, distance_m: np.ndarray, road_key: np.ndarray) -> SearchGraphStatics:
    """探索用の静的な派生物一式を組む。`distance_m`と`road_key`（`reverse_edge_indices`）は元の行の順。"""
    return SearchGraphStatics(
        csr=_build_csr_structure(lazy_graph),
        edge_length_m=np.asarray(distance_m, dtype=float)[lazy_graph.edge_rows],
        reverse_edge=reverse_edge_indices(lazy_graph, road_key),
    )

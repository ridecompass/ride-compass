"""行って帰るのに、来た道を戻るしかない所（行き止まりの道と、先に輪のある袋小路）を見分ける。"""

from collections.abc import Sequence

import numpy as np
from numba import njit
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import breadth_first_order


def beyond_one_road(edge_from: np.ndarray, edge_to: np.ndarray, road_of_edge: np.ndarray, usable: np.ndarray, outside: np.ndarray,
                    pointed: Sequence[int] | np.ndarray) -> np.ndarray:
    """区間ごとの、利用者の指した交差点`pointed`（1つ目は出発地）のどれも奥に無い袋小路の道か。

    1本でも除くと道路網が2つに分かれる道（橋）の先のうち、`pointed`も、輪でつながった一番大きなまとまりも無い側を、奥とする。`road_of_edge`は区間ごとの道の番号
    （行きと帰りが同じ番号）、`usable`は通れる区間、`outside`は交差点ごとの、切り出した範囲の外か（外の道はどれもつながっているとみなす）。"""
    count = len(outside)
    _, at = np.unique(road_of_edge[usable], return_index=True)
    # 範囲の外の交差点は、2本の道で1つの点へつなぐ。どの1本を除いても分かれない。
    beyond = np.repeat(np.flatnonzero(outside), 2)
    start = np.concatenate([edge_from[usable][at], beyond]).astype(np.int64)
    end = np.concatenate([edge_to[usable][at], np.full(len(beyond), count)]).astype(np.int64)
    order, parent = breadth_first_order(csr_matrix((np.ones(len(start), dtype=np.int8), (start, end)), shape=(count + 1, count + 1)),
                                        int(pointed[0]), directed=False)
    # 木の道1本を除いて分かれるのは、その先から木の外の道が1本も出ていない時。木の外の道ごとの乱数を両端に置き、先のものを排他的論理和で
    # 足すと、出ていく道が無い時だけ0になる（両端とも先にある道は打ち消し合う。違うのに0になる見込みは2の64乗分の1）。
    marks = np.random.default_rng(0).integers(1, 2**64 - 1, size=len(start), dtype=np.uint64)
    pins = np.zeros(count + 1, dtype=np.int64)
    pins[np.asarray(pointed, dtype=np.int64)] = 1
    dead = _dead(order.astype(np.int64), parent.astype(np.int64), start, end, marks, pins)
    return dead[edge_from] | dead[edge_to]


@njit(cache=True, nogil=True)
def _dead(order, parent, start, end, marks, pins):
    crossing, in_tree = np.zeros(len(parent), dtype=np.uint64), np.zeros(len(parent), dtype=np.bool_)
    for road in range(len(start)):
        a, b = start[road], end[road]
        child = b if parent[b] == a else a if parent[a] == b else -1
        if child >= 0 and not in_tree[child]:
            in_tree[child] = True
        elif a != b:
            crossing[a] ^= marks[road]
            crossing[b] ^= marks[road]
    for node in order[:0:-1]:
        crossing[parent[node]] ^= crossing[node]
    # 橋で分けたまとまりの大きさ。
    group, size = np.arange(len(parent)), np.zeros(len(parent), dtype=np.int64)
    for node in order:
        if node != order[0] and crossing[node] != 0:
            group[node] = group[parent[node]]
        size[group[node]] += 1
    pins[np.argmax(size)] += 1
    for node in order[:0:-1]:
        pins[parent[node]] += pins[node]
    dead = np.zeros(len(parent), dtype=np.bool_)
    for node in order[1:]:
        dead[node] = dead[parent[node]] or (crossing[node] == 0 and pins[node] == 0)
    return dead

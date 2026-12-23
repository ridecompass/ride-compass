"""道路網の区間のつながりと、道なりに続く先の道（標高の派生が、道に沿った平均と、橋・トンネルのまわりを決めるのに読む）。"""

import math
from dataclasses import dataclass

import numpy as np
from numba import njit
from numpy.typing import NDArray

#: まっすぐ続くとみなす、進む向きの差の上限の余弦（45度。直進と直角に曲がる道の真ん中）。
STRAIGHT_COS = math.cos(math.radians(45))


@dataclass(frozen=True)
class RoadGraph:
    """区間は並びの位置で、区間の端は「区間×2（終わりの端は＋1）」で、頂点は0からの番号で指す。"""

    #: 端ごとの、頂点と、端を出る向き（北からの角度、ラジアン。向きの決まらない端は NaN で、どこへも続かない）。
    node: NDArray[np.int64]
    leaving_rad: NDArray[np.float64]
    #: 区間ごとの長さ。
    length_m: NDArray[np.float64]
    #: 頂点`n`に接する端は`ends[first[n]:first[n + 1]]`。
    first: NDArray[np.int64]
    ends: NDArray[np.int64]

    @classmethod
    def of(cls, node: NDArray[np.int64], leaving_rad: NDArray[np.float64], length_m: NDArray[np.float64]) -> "RoadGraph":
        """`node`は頂点の名（どんな整数でもよい）。"""
        names, numbered = np.unique(node, return_inverse=True)
        numbered = numbered.ravel()
        return cls(numbered, leaving_rad, length_m, np.r_[0, np.cumsum(np.bincount(numbered, minlength=len(names)))],
                   np.argsort(numbered, kind="stable"))

    @property
    def nodes(self) -> int:
        return len(self.first) - 1

    def ends_at(self, nodes: NDArray[np.int64]) -> tuple[NDArray[np.int64], NDArray[np.int64]]:
        """頂点`nodes`に接する端と、それぞれが`nodes`の何番目の頂点のものか。"""
        count = self.first[nodes + 1] - self.first[nodes]
        which = np.repeat(np.arange(len(nodes)), count)
        offset = np.arange(int(count.sum())) - np.repeat(np.cumsum(count) - count, count)
        return self.ends[self.first[nodes][which] + offset], which

    def beyond(self, ends: NDArray[np.int64], reach_m: float) -> tuple[NDArray[np.int64], NDArray[np.int64]]:
        """端`ends`ごとの、その端の先へ一番まっすぐ続く道（`STRAIGHT_COS`）を、道のりが`reach_m`に届くまでたどった並び。返すのは、
        端ごとの始まりの位置（最後に全部の数を足したもの）と、離れていく順に並べた、区間に入る端。一度通った区間には戻らない。"""
        return _beyond(ends, reach_m, STRAIGHT_COS, self.node, self.leaving_rad, self.length_m, self.first, self.ends)


@njit(cache=True, nogil=True)
def _beyond(starts: np.ndarray, reach_m: float, straight_cos: float, node: np.ndarray, leaving: np.ndarray, length: np.ndarray,
            first: np.ndarray, ends: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    start_of = np.zeros(len(starts) + 1, dtype=np.int64)
    entered = [0 for _ in range(0)]
    for p in range(len(starts)):
        came, begin, reached = starts[p], len(entered), 0.0
        while reached < reach_m:
            best, chosen = straight_cos, -1
            for i in range(first[node[came]], first[node[came] + 1]):
                end = ends[i]
                straight = -np.cos(leaving[end] - leaving[came])
                if end >> 1 != came >> 1 and straight > best:
                    best, chosen = straight, end
            passed = chosen < 0 or chosen >> 1 == starts[p] >> 1
            for i in range(begin, len(entered)):
                passed = passed or entered[i] >> 1 == chosen >> 1
            if passed:
                break
            entered.append(chosen)
            reached += length[chosen >> 1]
            came = chosen ^ 1
        start_of[p + 1] = len(entered)
    return start_of, np.array(entered, dtype=np.int64)

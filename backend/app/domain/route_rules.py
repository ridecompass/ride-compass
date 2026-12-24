"""候補のルートが守る決まり: 同じ所を2回走る長さ・候補どうしの重なり・遠回り。

どれも、出発地から最後に置いた点まで（頼まれた部分）ではなく、アプリが道を選ぶ部分を見る。長さの基準は、長さの指定があれば目標の
長さ、無ければ選ぶ部分の一番軽い道の長さ（`RouteRules.of`へ渡す）。
"""

import math
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass

import numpy as np
from numba import njit

from app.domain.geo import LatLon, plane_m
from app.domain.routing import Entries, PathSearch, Transitions
from app.domain.search_graph import kernel_array
from app.domain.tuning import DIVIDED_NAMED_GAP_ID, Tuning


def same_place_m(tuning: Tuning) -> float:
    """同じ所とみなす幅（m）。同じ道路の上り線と下り線とみなす間隔と同じ値——来た道を戻れる道路を往復すれば、同じ所を2回走る。"""
    return tuning.checked(DIVIDED_NAMED_GAP_ID, lambda v: v > 0, "0より大きい")


@dataclass(frozen=True)
class RouteRules:
    """1回の生成で当てる決まりの値（長さはm）。"""

    # 遠回りを見る区間の長さと、その区間の費用のうち、一番軽い道に替えて減らせる割合の上限。
    detour_window_m: float
    detour_max_ratio: float
    # 同じ所とみなす幅。
    same_place_m: float
    # 一度離れてから同じ所へ戻って走る長さの上限。
    retrace_max_m: float
    # 候補どうしの重なりの上限（割合）。
    max_overlap_ratio: float
    # 途中の点の前後で、途中の点へ寄らなくても通る道であることを見る長さ。
    join_m: float

    @staticmethod
    def of(base_m: float, tuning: Tuning) -> "RouteRules":
        def ratio(name: str) -> float:
            return tuning.checked(name, lambda v: 0 < v <= 1, "0より大きく1以下")

        return RouteRules(
            detour_window_m=base_m * ratio("search.detour_window_ratio"), detour_max_ratio=ratio("search.detour_max_ratio"),
            same_place_m=same_place_m(tuning), retrace_max_m=base_m * ratio("search.retrace_max_ratio"), max_overlap_ratio=ratio("search.loop_max_overlap_ratio"),
            join_m=base_m * ratio("search.relay_join_ratio"),
        )


#: 通る所を表す点の間隔（同じ所とみなす幅に対する割合）。
_POINT_STEP = 0.5
#: 戻ってきたとみなすまでに走る長さ（同じ所とみなす幅の倍数）。続けて走っているだけの前後の点を、戻ったと数えない。
_RETURN_AFTER = 3.0
#: 同じ所とみなす高さの差（m）。つづら折りの坂の隣の段は、横に近くても高さが違うので、戻ったと数えない（差がまだ小さい、折り返しの
#: 近くは数える。段が短く坂が緩いほど長い）。
_SAME_HEIGHT_M = 10.0


@njit(cache=True, nogil=True)
def _comes_near(point: np.ndarray, others: np.ndarray, width_m: float, step_m: float) -> bool:
    """道に沿って`step_m`ごとに並ぶ`others`のどれかが、`point`と同じ所か（東・北・高さ、m）。高さがNaNなら横だけで決める。"""
    at = 0
    while at < len(others):
        apart_m = math.hypot(others[at, 0] - point[0], others[at, 1] - point[1])
        if apart_m <= width_m and not abs(others[at, 2] - point[2]) >= _SAME_HEIGHT_M:
            return True
        # 隣の点は`step_m`より離れないので、幅まで近づくのに要る数だけ飛ばせる。
        at += max(int((apart_m - width_m) / step_m), 1)
    return False


@njit(cache=True, nogil=True)
def _count_near(points: np.ndarray, others: np.ndarray, width_m: float, step_m: float) -> int:
    """`others`のどれかと同じ所にある`points`の数。"""
    found = 0
    for i in range(len(points)):
        found += _comes_near(points[i], others, width_m, step_m)
    return found


@njit(cache=True, nogil=True)
def _count_returned(points: np.ndarray, apart: int, width_m: float, step_m: float) -> int:
    """`apart`個以上手前の点のどれかと同じ所にある点の数。"""
    found = 0
    for i in range(apart, len(points)):
        found += _comes_near(points[i], points[:i - apart + 1], width_m, step_m)
    return found


@dataclass(frozen=True)
class RoadUse:
    """道の列が通る所を、道に沿って等間隔に取った点で表す。同じ所を通るかは、道の番号でなく場所で見る——すぐ隣に並ぶ道は、番号が
    違っても、走る人には同じ所になる。"""

    # 点ごとの東・北・高さ（m）。
    points: np.ndarray
    # 同じ所とみなす幅。
    same_place_m: float
    # 一度離れてから同じ所へ戻って走る長さ。
    repeated_m: float

    @staticmethod
    def of(latitudes: np.ndarray, longitudes: np.ndarray, elevations_m: np.ndarray, origin: LatLon, same_place_m: float) -> "RoadUse":
        """`latitudes`・`longitudes`・`elevations_m`は道の形の点の並び。`origin`は、比べる`RoadUse`どうしで同じものを渡す。"""
        x, y = plane_m(latitudes, longitudes, origin)
        along_m = np.concatenate([[0.0], np.cumsum(np.hypot(np.diff(x), np.diff(y)))])
        width_m = float(same_place_m)
        step_m = width_m * _POINT_STEP
        at_m = np.arange(0.0, along_m[-1], step_m)
        points = kernel_array(np.column_stack([np.interp(at_m, along_m, values) for values in (x, y, elevations_m)]), np.float64)
        return RoadUse(points, width_m, _count_returned(points, round(_RETURN_AFTER / _POINT_STEP), width_m, step_m) * step_m)

    def overlap_ratio(self, other: "RoadUse") -> float:
        """`other`と同じ所を走る長さの、全長に占める割合（0〜1）。"""
        width_m = self.same_place_m
        return _count_near(self.points, other.points, width_m, width_m * _POINT_STEP) / max(len(self.points), 1)


@dataclass(frozen=True)
class LegWeights:
    """レグの、道を選ぶ部分を探す重み: 区間の費用・遷移・直線距離1mあたりの費用の下界と、`goal`（Nodeの番号）までの費用の下界
    （`domain/routing.py: PathSearch.shortest`の`bound`。無ければNone）。"""

    cost: np.ndarray
    transitions: Transitions
    seconds_per_m: float
    bound_to: Callable[[int], tuple[np.ndarray, float] | None] = lambda goal: None


@dataclass(frozen=True)
class Piece:
    """経路のうち、置いた点から置いた点までの並び（区間の位置`start`〜`stop`）。`lightest`なら、両端を結ぶ一番軽い道だと分かっている。"""

    start: int
    stop: int
    lightest: bool


class DetourCheck:
    """経路`path`の、どこかの区間（長さ`RouteRules.detour_window_m`）が、同じ所を結ぶ一番軽い道より重すぎないか。

    区間の中に置いた点があれば、その点を通る道と比べる（`pieces`ごとに、置いた点の間だけを替える）。区間は、始まりの区間のレグの重みで
    測る。ただし1つの重みで測るのは道を選ぶ部分（`chosen`番の`pieces`）の中だけで、ほかは走るレグの重みのまま。
    """

    def __init__(
        self, search: PathSearch, weights: Mapping[int, LegWeights], turns: Transitions, edge_from: np.ndarray, edge_to: np.ndarray,
        length_m: np.ndarray, path: np.ndarray, leg_of_edge: np.ndarray, pieces: Sequence[Piece], chosen: int,
        chosen_entries: Entries, rules: RouteRules,
    ):
        """`turns`は経路の曲がりの費用（どのレグの禁止も当てない）、`chosen_entries`は道を選ぶ部分の走り出し。`pieces`の最初は、道を選ぶ
        部分か、一番軽い道だと分かっている部分。"""
        self._search, self._weights, self._turns = search, weights, turns
        self._edge_from, self._edge_to = edge_from, edge_to
        self._path, self._legs, self._pieces, self._chosen = path, leg_of_edge, pieces, pieces[chosen]
        self._chosen_entries, self._limit, self._width = chosen_entries, rules.detour_max_ratio, rules.detour_window_m
        count = len(path)
        self._at_m = np.concatenate([[0.0], np.cumsum(length_m[path])])
        # 区間の始まりは、残りの長さが足りる所まで。経路が区間より短ければ、経路の全体を1つの区間とみなす。
        self._last = max(int(np.searchsorted(self._at_m, self._at_m[-1] - self._width, "right")) - 1, 0)
        self._end = np.minimum(np.searchsorted(self._at_m, self._at_m[:count] + self._width, "left"), count)
        # 位置ごとの、手前の区間から曲がる費用（最初は0）。
        self._turn_in = np.concatenate([[0.0], turns.costs_along(path)])
        self._sums = {leg: self._cost_sums(leg) for leg in np.unique(leg_of_edge[self._chosen.start:self._chosen.stop]).tolist()}

    def _cost_sums(self, leg: int) -> np.ndarray:
        """道を選ぶ部分を`leg`の重みで測ったときの、費用（曲がる分を含む）の先頭からの和。"""
        priced = self._legs.copy()
        priced[self._chosen.start:self._chosen.stop] = leg
        cost = np.empty(len(self._path))
        for used in np.unique(priced).tolist():
            at = priced == used
            cost[at] = self._weights[used].cost[self._path[at]]
        return np.concatenate([[0.0], np.cumsum(cost + self._turn_in)])

    def _leg_at(self, position: int) -> int:
        """`position`から始まる区間を測るレグ。"""
        return int(self._legs[min(max(position, self._chosen.start), self._chosen.stop - 1)])

    def _saving(self, piece: Piece, start: int, stop: int, leg: int, worth: float) -> float:
        """`piece`の中の`start`〜`stop`を、同じ所を結ぶ一番軽い道に替えて減る費用。`worth`に届かなければ0。"""
        path, sums = self._path, self._sums[leg]
        priced = self._weights[leg if piece is self._chosen else int(self._legs[start])]
        leaving = float(self._turn_in[stop]) if stop < len(path) else 0.0
        old = float(sums[stop] - sums[start]) + leaving
        tail, head = int(self._edge_from[path[start]]), int(self._edge_to[path[stop - 1]])
        # 置いた点（`piece`の両端）では、来た道へ戻ってもよい。
        after = priced.transitions if stop < piece.stop else self._turns
        if tail == head:
            if start == 0 or stop == len(path):
                return old
            skipped = float((self._turns if start == piece.start else after).costs_along(path[[start - 1, stop]])[0])
            if math.isfinite(skipped):
                return max(old - skipped, 0.0)
        entries = self._chosen_entries if start == self._chosen.start else Entries.of(
            *(self._turns if start == piece.start else priced.transitions).leaving(int(path[start - 1])))
        found = self._search.shortest(
            priced.transitions, priced.cost, entries, head, priced.seconds_per_m, cost_limit=old - worth + 1e-6,
            bound=priced.bound_to(head) if piece is self._chosen else None, onward=(after, int(path[stop])) if stop < len(path) else None,
        )
        return 0.0 if found is None else max(old - found[1], 0.0)

    def _savings(self, start: int, stop: int, leg: int, worth: float) -> float:
        """`start`〜`stop`を、置いた点を通ったまま替えて減る費用（置いた点の間ごとの和）。"""
        inside = [(piece, max(start, piece.start), min(stop, piece.stop)) for piece in self._pieces
                  if not piece.lightest and max(start, piece.start) < min(stop, piece.stop)]
        # 替える所が1つだけなら、足りない道を途中であきらめられる。
        return sum(self._saving(piece, a, b, leg, worth if len(inside) == 1 else 0.0) for piece, a, b in inside)

    def _window_cost(self, start: np.ndarray | int, leg: int) -> np.ndarray:
        sums = self._sums[leg]
        return sums[self._end[start]] - sums[start] - self._turn_in[start]

    def _is_detour(self, start: int) -> bool:
        """`start`から始まる区間が遠回りか。"""
        leg = self._leg_at(start)
        worth = self._limit * float(self._window_cost(start, leg))
        return self._savings(start, int(self._end[start]), leg, worth) >= worth

    def _may_hold_detour(self, first: int, last: int) -> bool:
        """`first`〜`last`から始まる区間のどれかが遠回りでありうるか。まとめた範囲を1回替えて減る分は、どの区間を替えて減る分も下回らない。"""
        leg = self._leg_at(first)
        worth = self._limit * float(self._window_cost(np.arange(first, last + 1), leg).min())
        return self._savings(max(first - 1, 0), min(int(self._end[last]) + 1, len(self._path)), leg, worth) >= worth

    def crossing(self, joints: Sequence[int]) -> tuple[int, int]:
        """位置`joints`の一番前のものをまたぐ区間から、一番後ろのものをまたぐ区間までの、始まりの範囲（両端を含む）。"""
        return int(np.searchsorted(self._end, min(joints), "right")), min(max(joints), self._last)

    @property
    def everywhere(self) -> tuple[int, int]:
        """全部の区間の、始まりの範囲（両端を含む）。"""
        return 0, self._last

    def finds_detour(self, starts: tuple[int, int], joints: Sequence[int]) -> bool:
        """始まりが`starts`の範囲の区間に、遠回りが1つでもあるか。`joints`を真ん中に置く区間（一番ありそうな所）から見る。"""
        for joint in joints:
            middle = float(self._at_m[joint]) - self._width / 2
            if self._is_detour(min(max(int(np.searchsorted(self._at_m, middle, "right")) - 1, 0), self._last)):
                return True
        pending = []
        first, stop = starts
        while first <= stop:
            last = first
            while (last < stop and self._leg_at(last + 1) == self._leg_at(first)
                   and self._at_m[last + 1] - self._at_m[first] <= self._width):
                last += 1
            pending.append((first, last))
            first = last + 1
        while pending:
            first, last = pending.pop()
            if first == last:
                if self._is_detour(first):
                    return True
            elif self._may_hold_detour(first, last):
                middle_start = (first + last) // 2
                pending += [(middle_start + 1, last), (first, middle_start)]
        return False

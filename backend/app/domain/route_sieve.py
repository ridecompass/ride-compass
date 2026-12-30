"""ふるい。地図をマスに分け、「先にマスA、後でマスB」を通るルートを、線を超える組を落として、軽そうな順に並べる。

組の重さは、AのどれかからBのどれかを通って次の点へ着く一番軽い道の重さで、その組を通るどのルートもこれより軽くならない。正確に量る・似たルートを束ねる・
道を替えるのは、受け取る側（`route_finding.py`）がする。
"""

import heapq
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from functools import partial

import numpy as np
from numba import njit

from app.domain.road_costs import RoadCosts
from app.domain.route_dots import RoadDots, metres_again
from app.domain.route_rules import RouteRules, effective_m
from app.domain.route_starts import Gap
from app.domain.shortcut_costs import ROOTS_AT_ONCE, Around, ShortcutCosts


class Sieve:
    def __init__(self, costs: RoadCosts, table: ShortcutCosts, dots: RoadDots, place: tuple[np.ndarray, np.ndarray], rules: RouteRules, *,
                 gaps: Sequence[Gap], stops: Sequence[int], target_m: float, line: float, pool: ThreadPoolExecutor):
        """`costs`は着く時刻の値で、通れない所をつなぎ直すのに使う。`gaps`は置いた点`stops`の間ごと、`place`は区間ごとの真ん中の位置（平面のm）、`line`は落とす単位コスト。"""
        self._costs, self._table, self._dots, self._rules = costs, table, dots, rules
        self._stops, self._target_m, self._line = stops, target_m, line
        found: dict[bytes, tuple[np.ndarray, float, float, float]] = {}
        for gap in gaps:
            cell = self._cells(gap, place)
            around, at_of = table.around(cell >= 0), np.full(len(cell), -1, dtype=np.int64)
            at_of[around.edges[around.edges >= 0]] = np.flatnonzero(around.edges >= 0)
            # マスごとの区間（区間の番号の順）と、`around`の並びの順の、マス（入らなければ-1）と次の点までの重さ・長さ。どの束も同じものを読む。
            roots = np.split(np.argsort(cell, kind="stable"), np.cumsum(np.bincount(cell + 1)))[1:-1]
            home = np.where(around.edges >= 0, cell[around.edges], -1), gap.back.cost[around.edges], gap.back.metres[around.edges]
            for some in pool.map(partial(self._from, gap, cell, around, at_of, roots, home), range(0, len(roots), ROOTS_AT_ONCE)):
                for path, cost, length_m, least in some:
                    key = path.tobytes()
                    found[key] = path, cost, length_m, min(least, found[key][3]) if key in found else least
        self._paths = list(found.values())
        #: まだ渡していない道の、軽さの見込み（単位コスト）・戻って走る長さを引いた値か・`_paths`の番号。見込みは引くと重くなるだけなので、
        #: 引いていない値で並べ、先頭に来たものだけ引いて並べ直せば、全部を引いて並べた順と同じになる。
        self.left = [(cost / float(effective_m(length_m, target_m)), False, at) for at, (_, cost, length_m, _) in enumerate(self._paths)]
        heapq.heapify(self.left)

    def take(self, count: int, line: float) -> list[np.ndarray]:
        """単位コスト`line`を超える組を一覧から外し、先頭の`count`本を渡す。無くなれば空。着く時刻に通れない所は、つなぎ直す。"""
        taken: list[np.ndarray] = []
        self._line = line
        self.left = [one for one in self.left if self._paths[one[2]][3] <= self._heaviest]
        heapq.heapify(self.left)
        while self.left and len(taken) < count:
            if not self.left[0][1]:
                self._subtract(count)
                continue
            path = self._costs.opened(self._paths[heapq.heappop(self.left)[2]][0], self._stops)
            if path is not None:
                taken.append(path)
        return taken

    def _subtract(self, count: int) -> None:
        """先頭から、まだ引いていないものが続く`count`本までの見込みを、戻って走る長さを引いた値にする。"""
        first = list[int]()
        while self.left and not self.left[0][1] and len(first) < count:
            first.append(heapq.heappop(self.left)[2])
        paths, costs, lengths, _ = zip(*(self._paths[at] for at in first), strict=True)
        again = metres_again(np.concatenate(paths), np.cumsum([0, *map(len, paths)]), self._dots.table, self._rules.away_m)
        for at, cost, left_m in zip(first, costs, np.array(lengths) - again, strict=True):
            heapq.heappush(self.left, (cost / float(effective_m(left_m, self._target_m)), True, at))

    @property
    def _heaviest(self) -> float:
        """線を超えないルートの、一番大きい重さ。"""
        return self._line * float(effective_m(self._rules.longest_m(self._target_m), self._target_m))

    def _cells(self, gap: Gap, place: tuple[np.ndarray, np.ndarray]) -> np.ndarray:
        """区間ごとのマスの番号。着けない区間と、そこを通るだけで線を超える区間は-1。"""
        cost = gap.there.cost + gap.back.cost + gap.rest_cost
        inside = np.flatnonzero(np.isfinite(cost) & (cost <= self._heaviest))
        column, row = (np.floor(some[inside] / self._rules.cell_m(self._target_m)).astype(np.int64) for some in place)
        cell = np.full(len(gap.back.cost), -1, dtype=np.int64)
        if len(inside):
            number = (column - column.min()) * (row.max() - row.min() + 1) + row - row.min()
            cell[inside] = (np.cumsum(np.bincount(number) > 0) - 1)[number]
        return cell

    def _from(self, gap: Gap, cell: np.ndarray, around: Around, at_of: np.ndarray, roots: list[np.ndarray],
              home: tuple[np.ndarray, np.ndarray, np.ndarray], first: int) -> list[tuple[np.ndarray, float, float, float]]:
        """`first`番から`ROOTS_AT_ONCE`個のマスを先に通る組ごとの、一番軽いルート・その重さと長さ・組の重さ。
        `at_of`は、区間ごとの、`around`の並びでの番号。`roots`は、マスごとの区間。`home`は、`around`の並びの順の、マス（入らなければ-1）と、
        そこから次の点までの重さと長さ。"""
        costs, longest, cells = self._table.costs, self._rules.longest_m(self._target_m), len(roots)
        owns = range(first, min(first + ROOTS_AT_ONCE, cells))
        lightest, along = self._table.spread([(some, gap.there.cost[some], gap.there.metres[some]) for some in roots[first:first + ROOTS_AT_ONCE]], around,
                                             np.ones(len(around.orders), dtype=np.bool_), to_root=False)
        found = []
        for own, onward, metres in zip(owns, lightest, along, strict=False):
            least, best, end, length = _lightest_in(onward, metres, around.edges, *home, cells, gap.rest_cost, gap.rest_m,
                                                    self._target_m * (1 - self._rules.margin), longest)
            kept = np.flatnonzero((least <= self._heaviest) & (end >= 0))
            path, start = _joined(end[kept], onward, at_of, cell, own, gap.there.cost, gap.there.nearer, gap.back.nearer, gap.before, gap.after,
                                  self._table.arriving, costs.turn_cost[0], costs.cost[0], costs.reverse_edge)
            found += [(path[start[index]:start[index + 1]], float(best[at]), float(length[at]), float(least[at])) for index, at in enumerate(kept)
                      if start[index + 1] > start[index]]
        return found


@njit(cache=True, nogil=True)
def _lightest_in(onward, metres, edges, cell, home, home_m, cells, rest, rest_m, shortest, longest):
    """マスごとの、そこを通る一番軽い重さと、長さが`shortest`〜`longest`になる一番軽いものの重さ・区間（無ければ-1）・長さ。`onward`・`metres`は、
    区間`edges`へ着くまで、`cell`・`home`・`home_m`は、`edges`の並びの順の、マス（入らなければ-1）と、そこから次の点まで、`rest`・`rest_m`は、
    ほかの間の重さと長さ。"""
    least, best = np.full(cells, np.inf), np.full(cells, np.inf)
    end, length = np.full(cells, -1, dtype=np.int64), np.zeros(cells)
    for index in range(len(edges)):
        at = cell[index]
        if at < 0:
            continue
        cost, whole = onward[index] + home[index] + rest, metres[index] + home_m[index] + rest_m
        least[at] = min(least[at], cost)
        if cost < best[at] and shortest <= whole <= longest:
            best[at], end[at], length[at] = cost, edges[index], whole
    return least, best, end, length


@njit(cache=True, nogil=True)
def _joined(edges, onward, at_of, cell, own, there, out, back, before, after, arriving, turn_cost, cost, reverse_edge):
    """`edges`のそれぞれを通るルートの区間を続けて並べたものと、それぞれの始まり（丸めでたどれないものは空）。`onward`は、先に通るマス`own`から
    の重さ（始まりは`there`。`at_of`は、区間ごとの、その並びでの番号）、`out`・`back`は、出発側・着く側の、根に1つ近い区間。"""
    path, start = [edge for edge in before[:0]], np.zeros(len(edges) + 1, dtype=np.int64)
    begin, near, entry = arriving
    for index in range(len(edges)):
        path.extend(before)
        at, first = edges[index], len(path)
        while not (cell[at] == own and onward[at_of[at]] >= there[at]):
            path.append(np.int64(at))
            best, found = np.inf, -1
            for position in range(begin[at], begin[at + 1]):
                other = near[position]
                # 丸めで、互いに相手を根に近いとする組を作らない。
                if at_of[other] >= 0 and onward[at_of[other]] < onward[at_of[at]] and other != reverse_edge[at]:
                    value = onward[at_of[other]] + turn_cost[entry[position]] + cost[at]
                    if value < best:
                        best, found = value, other
            at = found
            if at < 0:
                break
        if at < 0:
            del path[start[index]:]
            start[index + 1] = len(path)
            continue
        while at >= 0:
            path.append(np.int64(at))
            at = out[at]
        path[first:] = path[first:][::-1]
        at = back[edges[index]]
        while at >= 0:
            path.append(np.int64(at))
            at = back[at]
        path.extend(after)
        start[index + 1] = len(path)
    return np.array(path, dtype=np.int64), start

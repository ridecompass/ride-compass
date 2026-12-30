"""ルート1本を量る: ルート距離・費用・所要時間・負荷・重複距離・迂回距離・有効距離・単位コスト。

余計に走った分は、ルートの一部を、その両端を結び、間の経由地を同じ順に通る一番軽い道と比べ、
安全マージンを超えた費用の割合を、その一部の距離に掛けて求める。比べる時は、両方とも時刻で変わらない値（`road_costs.py: RoadCosts.unchanging`）で数え、ルートの
費用・所要時間・負荷と通れるかは、実際に着く時刻の値で数える。

見積もりは、同じ計算で、比べる所だけを減らしたもの。引く合計が一番大きい組を選ぶので、比べる所を減らすと引く分は同じか小さくなり、単位コストは同じか
軽くなる。見積もりが線を超えたルートは、量っても線を超える。
"""

from collections.abc import Sequence
from dataclasses import dataclass, field

import numpy as np
from numba import njit

from app.domain.road_costs import RoadCosts
from app.domain.road_shapes import RoadShapes
from app.domain.route_dots import same_place
from app.domain.route_rules import RouteRules, effective_m, longest_detour_share
from app.domain.shortcut_costs import ShortcutRows, between


@dataclass(frozen=True)
class MeasuredRoute:
    path: tuple[int, ...]
    #: 一定の間隔の点（平面のm。最後は終点）。
    x: np.ndarray
    y: np.ndarray
    length_m: float
    cost: float
    seconds: float
    burden: float
    repeated_m: float
    #: 有効距離1mあたりの費用。目標距離が無ければ費用そのもの。
    unit: float
    #: 迂回として引いた部分の、始まりと終わりの長さ（m）と引いた長さ。
    detours: tuple[tuple[float, float, float], ...] = ()
    #: 区間ごとの、余計に走ったとして引いた長さ（m）。引いていなければ空。
    lost_m: np.ndarray = field(default_factory=lambda: np.zeros(0))

    def goes_back_and_forth(self, margin: float) -> bool:
        """往復のルートか。"""
        return self.length_m > (1 + margin) * (self.length_m - self.repeated_m)


@njit(cache=True, nogil=True)
def _points(path, along_end, x, y, start, step_m):
    """ルートを`step_m`おきの点にする: 点ごとの、何番目の区間か・位置。"""
    total = along_end[-1]
    count = int(np.ceil(total / step_m - 1e-9)) + 1
    index_of, px, py = np.empty(count, dtype=np.int64), np.empty(count), np.empty(count)
    index = 0
    for k in range(count):
        at = min(k * step_m, total)
        while index < len(path) - 1 and along_end[index] <= at:
            index += 1
        edge, before = path[index], along_end[index - 1] if index > 0 else 0.0
        part = min(1.0, max(0.0, (at - before) / (along_end[index] - before)))
        index_of[k] = index
        # 線の上の位置は、線の長さの割合で取る。
        first, last = start[edge], start[edge + 1] - 1
        whole = 0.0
        for i in range(first, last):
            whole += np.hypot(x[i + 1] - x[i], y[i + 1] - y[i])
        left = part * whole
        px[k], py[k] = x[last], y[last]
        for i in range(first, last):
            piece = np.hypot(x[i + 1] - x[i], y[i + 1] - y[i])
            if left <= piece and piece > 0:
                px[k] = x[i] + (x[i + 1] - x[i]) * left / piece
                py[k] = y[i] + (y[i + 1] - y[i]) * left / piece
                break
            left -= piece
    return index_of, px, py


@njit(cache=True, nogil=True)
def _light(book, cost, reverse_edge, uturn_cost, first, last, turning):
    """区間`first`を走り終えた所から`last`を走り終えた所までの一番軽い費用。`turning`なら、両端でその場で折り返すものも比べる。"""
    best = between(book, first, last)
    if turning:
        back, opposite = reverse_edge[first], reverse_edge[last]
        leaving = uturn_cost + cost[back] if back >= 0 else np.inf
        if leaving < np.inf:
            best = min(best, leaving + between(book, back, last))
        if opposite >= 0 and cost[opposite] < np.inf:
            arriving = uturn_cost - cost[opposite]
            if opposite != first:
                best = min(best, between(book, first, opposite) + arriving)
            if leaving < np.inf and opposite != back:
                best = min(best, leaving + between(book, back, opposite) + arriving)
    return best


@njit(cache=True, nogil=True)
def _light_along(book, path, cost, reverse_edge, uturn_cost, following, previous, chain, a, b, turning):
    """`a`番の区間の終わりから`b`番の区間の終わりまでの一番軽い費用。間に指した所があれば、そこを通る。"""
    first, last = following[a], previous[b]
    if first <= b and first <= last:
        light = _light(book, cost, reverse_edge, uturn_cost, path[a], path[first], turning) + chain[last] - chain[first]
        if last < b:
            light += _light(book, cost, reverse_edge, uturn_cost, path[last], path[b], turning)
        return light
    return _light(book, cost, reverse_edge, uturn_cost, path[a], path[b], turning)


@njit(cache=True, nogil=True)
def _extra(book, path, end, cost, reverse_edge, uturn_cost, allowed, following, previous, chain, a, b, turning):
    """`a`番の区間の終わりから`b`番の区間の終わりまでの、余計に走った割合。"""
    actual = end[b] - end[a]
    if not actual > 0:
        return 0.0
    return max(0.0, 1.0 - allowed * _light_along(book, path, cost, reverse_edge, uturn_cost, following, previous, chain, a, b, turning) / actual)


@njit(cache=True, nogil=True)
def _extras(book, path, end, cost, reverse_edge, uturn_cost, allowed, following, previous, chain, along, spots, shortest, longest, half, rounding,
            first_of, offset):
    """`spots`の組（前`i`、後`j`）ごとの、余計に走った長さ。`offset[j] + i - first_of[j]`番に置く。

    広く取るほど余計な重さは増えるので、組のまとまりを外側の端で測り、中のどの組も余計に走ったと言えなければ、まとめて飛ばす。言えるかもしれなければ、半分に分けて見る。"""
    value = np.zeros(offset[-1])
    # 余計に走ったと言えるのは、余計な重さが、走った重さのこの割合を超える時だけ。表の値の丸めの分だけ緩める。
    least = 1.0 - 1.0 / allowed - rounding
    waiting = [(0, len(spots), 0, len(spots))]
    while len(waiting):
        i, i_end, j, j_end = waiting.pop()
        a, b, inner_a, inner_b = spots[i], spots[j_end - 1], spots[i_end - 1], spots[j]
        if a >= b or along[b] - along[a] < shortest or along[inner_b] - along[inner_a] > longest:
            continue
        if i_end - i == 1 and j_end - j == 1:
            if not along[a] < half < along[b]:
                value[offset[j] + i - first_of[j]] = (along[b] - along[a]) * _extra(
                    book, path, end, cost, reverse_edge, uturn_cost, allowed, following, previous, chain, a, b, False)
            continue
        if inner_a < inner_b and end[b] - end[a] - _light_along(
                book, path, cost, reverse_edge, uturn_cost, following, previous, chain, a, b, False) <= least * (end[inner_b] - end[inner_a]):
            continue
        if i_end - i > j_end - j:
            middle = (i + i_end) // 2
            waiting.append((i, middle, j, j_end))
            waiting.append((middle, i_end, j, j_end))
        else:
            middle = (j + j_end) // 2
            waiting.append((i, i_end, j, middle))
            waiting.append((i, i_end, middle, j_end))
    return value


@njit(cache=True, nogil=True)
def _chained(book, path, following, previous):
    """指した所ごとの、最初の指した所から順に一番軽い道で着くまでの費用（指した所でない区間は0）。"""
    chain = np.zeros(len(path))
    for index in range(len(path)):
        later = following[index]
        if previous[index] == index and later < len(path):
            chain[later] = chain[index] + between(book, path[index], path[later])
    return chain


@njit(cache=True, nogil=True)
def _repeated(book, path, end, cost, reverse_edge, uturn_cost, allowed, following, previous, chain, index_of, x, y, width, away, all_pairs):
    """点（`_points`）ごとの、一度離れてから同じ道へ戻って走った割合。`all_pairs`でなければ、一番早く通った所とだけ比べる。"""
    share = np.zeros(len(index_of))
    if not all_pairs:
        column, row = ((x - x.min()) // width).astype(np.int64) + 1, ((y - y.min()) // width).astype(np.int64) + 1
        columns = column.max() + 2
        latest, earlier = np.full(columns * (row.max() + 2), -1, dtype=np.int64), np.empty(len(index_of), dtype=np.int64)
        for q in range(away, len(index_of)):
            entered = q - away
            cell = row[entered] * columns + column[entered]
            earlier[entered], latest[cell] = latest[cell], entered
            first, middle = len(index_of), row[q] * columns + column[q]
            for beside in (-columns, 0, columns):
                for cell in range(middle + beside - 1, middle + beside + 2):
                    p = latest[cell]
                    while p >= 0:
                        if p < first and index_of[p] < index_of[q] and same_place(x[p], y[p], x[q], y[q], width):
                            first = p
                        p = earlier[p]
            if first < len(index_of):
                share[q] = _extra(book, path, end, cost, reverse_edge, uturn_cost, allowed, following, previous, chain,
                                  index_of[first], index_of[q], True)
        return share
    for q in range(away, len(index_of)):
        seen = -1
        for p in range(q - away + 1):
            if index_of[p] == seen or index_of[p] >= index_of[q] or not same_place(x[p], y[p], x[q], y[q], width):
                continue
            seen = index_of[p]
            share[q] = max(share[q], _extra(book, path, end, cost, reverse_edge, uturn_cost, allowed, following, previous, chain,
                                            seen, index_of[q], True))
    return share


@njit(cache=True, nogil=True)
def _taken(book, path, end, cost, reverse_edge, uturn_cost, allowed, following, previous, chain, along, spots, repeated,
           shortest, longest, half, rounding):
    """`spots`（区間の番号。昇順、最後は終点）の間の部分だけを比べた時の、引く合計が一番大きい組。`repeated`は、`spots`ごとの、1つ前からの重複の長さ。

    その場の折り返しは、選んだ部分にだけ後から当てる（当てると余計な分は減るだけなので、選び直しが要るのは選んだものが減った時だけ）。"""
    count = len(spots)
    first_of = np.empty(count, dtype=np.int64)
    begin = 0
    for j in range(count):
        while along[spots[j]] - along[spots[begin]] > longest:
            begin += 1
        first_of[j] = begin
    offset = np.zeros(count + 1, dtype=np.int64)
    for j in range(count):
        offset[j + 1] = offset[j] + j - first_of[j]
    value = _extras(book, path, end, cost, reverse_edge, uturn_cost, allowed, following, previous, chain, along, spots, shortest, longest, half,
                    rounding, first_of, offset)
    checked = np.zeros(offset[-1], dtype=np.bool_)
    best, came = np.zeros(count), np.full(count, -1, dtype=np.int64)
    while True:
        for j in range(1, count):
            best[j], came[j] = best[j - 1] + repeated[j], -1
            for i in range(first_of[j], j):
                k = offset[j] + i - first_of[j]
                if value[k] > 0 and best[i] + value[k] > best[j]:
                    best[j], came[j] = best[i] + value[k], i
        settled, j, chosen = True, count - 1, [(0, 0, 0.0) for _ in range(0)]
        while j > 0:
            i = came[j]
            if i < 0:
                j -= 1
                continue
            k = offset[j] + i - first_of[j]
            if not checked[k]:
                turned = (along[spots[j]] - along[spots[i]]) * _extra(
                    book, path, end, cost, reverse_edge, uturn_cost, allowed, following, previous, chain, spots[i], spots[j], True)
                settled, checked[k] = settled and turned >= value[k], True
                value[k] = min(value[k], turned)
            chosen.append((spots[i], spots[j], value[k]))
            j = i
        if settled:
            return best[-1], chosen


class RouteMeasurer:
    """同じ検索のルートを量る。"""

    def __init__(self, costs: RoadCosts, shapes: RoadShapes, rows: ShortcutRows | None, rules: RouteRules, *, target_m: float | None,
                 origin: int, stops: Sequence[int]):
        """`stops`は順に通る置いた点（最後は終点）。`rows`は、目標距離が無ければ要らない。"""
        self._costs, self._shapes, self.rows, self._rules, self._target_m = costs, shapes, rows, rules, target_m
        self._stops = list(stops)
        self._loop = stops[-1] == origin

    def measure(self, path: Sequence[int] | np.ndarray) -> MeasuredRoute | None:
        """ルートの値。走る時刻に通れない所があればNone。"""
        return self._value(path, None)

    def estimate(self, path: Sequence[int] | np.ndarray, spacing_m: float) -> MeasuredRoute | None:
        """`measure`と同じか軽く出る見積もり。迂回は、`spacing_m`おきの所の間だけを比べる。"""
        return self._value(path, spacing_m)

    def _unit(self, cost: float, left_m: float) -> float:
        """単位コスト。`left_m`は、余計に走った分を引いた長さ。"""
        if self._target_m is None:
            return cost
        effective = float(effective_m(left_m, self._target_m))
        return cost / effective if effective > 0 else np.inf

    def _value(self, path: Sequence[int] | np.ndarray, spacing_m: float | None) -> MeasuredRoute | None:
        costs, rules = self._costs, self._rules
        edges = np.asarray(path, dtype=np.int64)
        ridden = costs.ride(edges)
        if ridden.closed.any():
            return None
        along = np.cumsum(costs.length_m[edges])
        index_of, x, y = _points(edges, along, self._shapes.x, self._shapes.y, self._shapes.start, rules.step_m)
        length, cost, seconds, burden = float(along[-1]), float(ridden.spent[-1]), ridden.seconds, ridden.burden
        if self._target_m is None or self.rows is None:
            return MeasuredRoute(tuple(edges.tolist()), x, y, length, cost, seconds, burden, 0.0, cost)
        following, previous = self._pointed(edges)
        half, table = length / 2 if self._loop else np.inf, self.rows.costs
        given = (self.rows.book, edges, table.costs.ride(edges).spent, table.costs.cost[0], costs.reverse_edge, costs.uturn_cost, 1 + rules.margin,
                 following, previous, _chained(self.rows.book, edges, following, previous))
        share = _repeated(*given, index_of, x, y, rules.same_place_m, round(rules.away_m / rules.step_m), spacing_m is None)
        steps = np.diff(np.minimum(np.arange(len(index_of)) * rules.step_m, length), prepend=0.0)
        spots = np.arange(len(edges)) if spacing_m is None else self._spots(along, spacing_m, half)
        repeated = np.bincount(np.searchsorted(spots, index_of), weights=steps * share, minlength=len(spots))
        taken, chosen = _taken(*given, along, spots, repeated, rules.margin * self._target_m, longest_detour_share(rules.margin) * length, half,
                               table.rounding)
        lost = np.bincount(index_of, weights=steps * share, minlength=len(edges))
        for a, b, metres in chosen:
            lost[a + 1:b + 1] = costs.length_m[edges[a + 1:b + 1]] * metres / (along[b] - along[a])
        return MeasuredRoute(tuple(edges.tolist()), x, y, length, cost, seconds, burden, float(steps @ share), self._unit(cost, length - taken),
                             tuple((float(along[a]), float(along[b]), float(m)) for a, b, m in chosen[::-1]), lost)

    @staticmethod
    def _spots(along: np.ndarray, spacing_m: float, half: float) -> np.ndarray:
        """`spacing_m`おきの所と、半分の地点の前後と、終点。始めの半分は出発から、後の半分は終点から測るので、始めか終わりの道が同じルートどうしは、
        同じ所になる。"""
        steps, last = np.arange(0.0, along[-1] / 2, spacing_m), len(along) - 1
        at = np.searchsorted(along, np.r_[steps, along[-1] - steps])
        middle = [int(np.searchsorted(along, half))] if half < along[-1] else []
        return np.unique(np.r_[np.minimum(at, last), middle, [index - 1 for index in middle if index > 0], last]).astype(np.int64)

    def _pointed(self, edges: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        """区間ごとの、それより後で最初に指した所を通り終える区間と、それまでで最後に指した所を通り終えた区間。指した所は、順番の来た経由地。"""
        pointed, at = np.zeros(len(edges), dtype=bool), 0
        for index, node in enumerate(self._costs.edge_to[edges].tolist() if len(self._stops) > 1 else ()):
            while at < len(self._stops) - 1 and node == self._stops[at]:
                pointed[index], at = True, at + 1
        order = np.arange(len(edges))
        previous = np.maximum.accumulate(np.where(pointed, order, -1))
        following = np.minimum.accumulate(np.where(pointed, order, len(edges))[::-1])[::-1]
        return np.r_[following[1:], len(edges)], previous

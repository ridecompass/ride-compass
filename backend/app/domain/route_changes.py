"""ルートの途中の2か所の間を、別の道に替えて軽くする。

替える道は、間に通る区間を1本決めて前後を一番軽い道で結んだものか、ほかのルートの道。替えたあとの単位コストが今の単位コスト`unit`より
軽いことは、得`unit × 有効距離 − 重さ`が正であることと同じ。
"""

import math
from collections.abc import Callable, Collection, Iterable, Iterator, Sequence
from dataclasses import dataclass, field

import numpy as np
from numba import njit

from app.domain.route_dots import RoadDots, indices_beside, mark_edges_beside
from app.domain.route_measure import MeasuredRoute
from app.domain.route_rules import RouteRules, longest_detour_share
from app.domain.shortcut_costs import ROOTS_AT_ONCE, Around, Cells, ShortcutCosts, ShortcutRows, between


@dataclass(frozen=True)
class _Line:
    """直すルート1本。`spent`・`along`・`kept`の`i`番は、`i`番の区間を走り始める所までの、重さ・長さ・余計に走った分を除いた長さ。`spent`と`unit`は、道を探す時の
    重さ（`ShortcutCosts.costs`）で数える。"""

    path: np.ndarray
    spent: np.ndarray
    along: np.ndarray
    kept: np.ndarray
    #: 置いた点に着く区間の番号。替える道は、置いた点をまたがない。
    fixed: np.ndarray
    unit: float
    #: 置いた点の間ごとの、前に通った交差点へ戻る回数。
    returns: list[int]
    #: 全部の区間ごとの、同じ道とみなすこのルートの区間の、一番小さい番号と一番大きい番号。
    lowest: np.ndarray
    highest: np.ndarray
    #: 替える道の両端の、先祖までの重さ（`ShortcutCosts.way`へ渡す）。
    climbs: dict[tuple[int, int], tuple[np.ndarray, np.ndarray]] = field(default_factory=dict)


@dataclass(frozen=True)
class Surroundings:
    """直すルート1本のまわりと、そこで調べたこと。間隔を細かくして見直す時に使い回す。"""

    around: Around
    cells: Cells
    #: まとまりの外だけの範囲。
    coarse: Around
    #: 所（区間の番号）と向きごとの、まとまりの外の区間への重さと長さ。
    known: dict[tuple[int, bool], tuple[np.ndarray, np.ndarray]] = field(default_factory=dict)


@dataclass(frozen=True)
class Change:
    """替え方1つ: ルートの`first`番目から`last`番目の前までの区間を、`piece`に替える。"""

    gain: float
    first: int
    last: int
    piece: np.ndarray


def changed(path: Sequence[int] | np.ndarray, changes: Iterable[Change]) -> np.ndarray:
    """区間の列`path`の、重ならない所を`changes`で替えたもの。"""
    parts, at = [], 0
    for change in sorted(changes, key=lambda change: change.first):
        parts += [path[at:change.first], change.piece]
        at = change.last
    return np.concatenate([*parts, path[at:]]).astype(np.int64)


class RouteChanges:
    def __init__(self, table: ShortcutCosts, dots: RoadDots, place: tuple[np.ndarray, np.ndarray], rules: RouteRules, *,
                 target_m: float, stops: Sequence[int], dead: np.ndarray, held: Collection[int] = frozenset()):
        """`place`は区間ごとの真ん中の位置（平面のm）、`stops`は順に通る置いた点（出発地と終点を含む）、`dead`は区間ごとの、袋小路の奥か。
        `held`は、替えない置いた点の間の番号。"""
        self._dead, self._held = dead, held
        # 道を借りる相手の、区間と、区間ごとの、そこを走り終えるまでの重さと長さ。
        self._lent: list[tuple[np.ndarray, np.ndarray, np.ndarray]] = []
        costs = table.costs
        self._costs, self._table, self._dots, self._rules, self._target_m, self._stops = costs, table, dots, rules, target_m, list(stops)
        # 出発地から走り始める区間と、終点へ着く区間。
        self._leaving, self._arriving = costs.leaving(self._stops[0]), costs.arriving(self._stops[-1])
        # 区間ごとの、一辺`away_m`の升。
        column, row = (((some - some.min()).astype(np.float64) / rules.away_m).astype(np.int32) for some in (np.asarray(some, dtype=np.float32) for some in place))
        self._squares = column, row, row * (column.max() + 1) + column

    def surroundings(self, route: MeasuredRoute) -> Surroundings:
        """`through`へ渡す、`route`のまわり。"""
        near = _near(*self._squares, np.array(route.path, dtype=np.int64), math.ceil(self._rules.aside_m(route.length_m) / self._rules.away_m))
        around = self._table.around(near)
        cells = self._table.cells(around)
        return Surroundings(around, cells, around.only(cells.of < 0))

    def through(self, line: _Line, route: MeasuredRoute, seen: Surroundings, rows: ShortcutRows, spacing_m: float, taken: Sequence[Change]) -> Iterator[Change]:
        """`spacing_m`おきの所の間を、どこか1区間を通る一番軽い道に替える替え方のうち、軽くなりそうなもの。得の大きい順。
        取り出す間に`taken`へ足された替え方と重なるものは飛ばす。"""
        rules = self._rules
        spots, longest_m = self._spots(line, route, spacing_m), longest_detour_share(rules.margin) * route.length_m
        lightest = _lightest_between(rows.book, line.path, line.along, spots, longest_m)
        around, outer, batches = self._reached(line, spots, lightest, seen)
        edges = around.edges
        place = np.full(len(self._costs.length_m), -1, dtype=np.int32)
        place[edges[edges >= 0]] = np.flatnonzero(edges >= 0)
        gain, first, last = np.zeros(len(edges), dtype=np.float32), np.full(len(edges), -2, dtype=np.int32), np.full(len(edges), -2, dtype=np.int32)
        # 始めの所の表は、終わりの所が`longest_m`より遠くなるまで持つ。
        held: list[tuple[int, tuple[np.ndarray, np.ndarray]]] = []
        for at, ((leaves, from_outer), (arrives, to_outer)) in zip(range(0, len(spots), ROOTS_AT_ONCE), batches, strict=True):
            some = spots[at:at + ROOTS_AT_ONCE]
            held = [(begin, table) for begin, table in held if line.along[min(some[0], len(line.path))] - line.along[spots[begin + ROOTS_AT_ONCE - 1] + 1] <= longest_m]
            held.append((at, self._spread(line, some, around, leaves, to_root=False, settled=(outer, from_outer))))
            arriving = self._spread(line, some, around, arrives, to_root=True, settled=(outer, to_outer))
            for begin, leaving in held:
                _pair(spots, begin, at, len(some), lightest, longest_m, self._stops[0] == self._stops[-1], edges, place, leaving, arriving, line.spent,
                      line.along, line.kept, line.fixed, line.unit, self._target_m, rules.margin, self._costs.indptr, self._costs.target_state,
                      self._costs.turn_cost[0], self._costs.cost[0], self._costs.length_m, line.lowest, line.highest, rules.away_m, self._table.rounding, gain,
                      first, last)
        gain[(edges >= 0) & self._dead[edges]] = 0.0
        return self._chosen(line, edges, gain, first, last, taken)

    def _reached(self, line: _Line, spots: np.ndarray, lightest: np.ndarray, seen: Surroundings) \
            -> tuple[Around, np.ndarray, list[list[tuple[np.ndarray, tuple[np.ndarray, np.ndarray]]]]]:
        """まわり`seen`のうち、`spots`のどれかの組の間を、両端を結ぶ一番軽い道の`1 + margin`倍以内で通りうる区間だけの範囲と、そのうちまとまりの
        外の区間（並びの順の真偽）と、`ROOTS_AT_ONCE`個の`spots`ごとの、そこから・そこまでの道を見る区間（同）とまとまりの外への重さと長さ。まとまりの中の区間への重さは、入口までの重さより小さくならない。"""
        around, cells, coarse = seen.around, seen.cells, seen.coarse
        outer, everywhere = cells.of < 0, np.ones(len(coarse.orders), dtype=np.bool_)
        for to_root in (False, True):
            new = np.array([spot for spot in spots.tolist() if (spot, to_root) not in seen.known], dtype=np.int64)
            for at in range(0, len(new), ROOTS_AT_ONCE):
                some = new[at:at + ROOTS_AT_ONCE]
                cost, metres = self._spread(line, some, coarse, everywhere, to_root=to_root)
                seen.known.update({(spot, to_root): (cost[index].copy(), metres[index].copy()) for index, spot in enumerate(some.tolist())})
        gates = (np.cumsum(outer) - 1)[cells.gates]
        cell_of = np.full(len(self._costs.length_m), -1, dtype=np.int64)
        cell_of[around.edges[~outer]] = cells.of[~outer]
        from_low, to_low = (np.empty((len(spots), len(cells.start) - 1), dtype=np.float32) for _ in range(2))
        tables = []
        for at in range(0, len(spots), ROOTS_AT_ONCE):
            some = spots[at:at + ROOTS_AT_ONCE]
            both: list[tuple[np.ndarray, np.ndarray]] = []
            for back in (False, True):
                cost, metres = (np.full((ROOTS_AT_ONCE, len(coarse.orders)), np.inf, dtype=np.float32) for _ in range(2))
                for index, spot in enumerate(some.tolist()):
                    cost[index], metres[index] = seen.known[spot, back]
                both.append((cost, metres))
            tables.append(both)
            for (cost, _), low, back in zip(both, (from_low, to_low), (False, True), strict=True):
                _lowest(cost, cells.start, gates, low[at:at + len(some)])
                for index, edges in enumerate(self._roots(line, some, to_root=back)):
                    inside = cell_of[edges]
                    low[at + index, inside[inside >= 0]] = 0.0
        begins, ends = _needed(lightest, from_low, to_low, spots, line.spent[1], 1 + self._rules.margin)
        used = outer | np.append(begins.any(axis=0) | ends.any(axis=0), False)[cells.of]
        of = cells.of[used]
        return around.only(used), outer[used], [
            [(np.append(some[at * ROOTS_AT_ONCE:(at + 1) * ROOTS_AT_ONCE].any(axis=0), True)[of], table) for some, table in zip((begins, ends), both, strict=True)]
            for at, both in enumerate(tables)]

    def lend(self, path: np.ndarray) -> None:
        """`path`を、`borrowed`で道を借りる相手に加える。"""
        self._lent.append((path, self._costs.ride(path).spent, np.cumsum(self._costs.length_m[path])))

    def borrowed(self, line: _Line, since: int, taken: Sequence[Change]) -> Iterator[Change]:
        """2か所（交差点か、同じ区間）で出会う、`since`番から後の借りる相手の、その間の道に替える替え方のうち、軽くなりそうなもの。得の大きい順。
        `taken`は`through`と同じ。"""
        costs, others = self._costs, self._lent[since:]
        if not others:
            return iter(())
        flat, reached, passed = (np.concatenate(some) for some in zip(*others, strict=True))
        rows = _meetings(flat, reached, passed, np.cumsum([0, *(len(path) for path, _, _ in others)]), line.path, line.spent, line.along, line.kept, line.fixed, line.unit, self._target_m, self._rules.margin,
                         self._table.rounding, costs.indptr, costs.target_state, costs.turn_cost[0], costs.cost[0], costs.edge_from, costs.edge_to,
                         costs.length_m)
        rows = rows[np.argsort(-rows[:, 0], kind="stable")]
        begin, end, first, last = rows[:, 1:].astype(np.int64).T
        return self._gainful(line, rows[:, 0], first, last, flat, begin, end, lambda at: flat[begin[at]:end[at]].copy(), taken)

    def line(self, route: MeasuredRoute) -> _Line:
        """`through`と`borrowed`へ渡す、直すルート。"""
        costs, path = self._costs, np.array(route.path, dtype=np.int64)
        ridden = costs.ride(path)
        along = np.concatenate([[0.0], np.cumsum(costs.length_m[path])])
        fixed = costs.placed(path, self._stops)
        return _Line(path, np.concatenate([[0.0], ridden.spent]), along, along - np.concatenate([[0.0], np.cumsum(route.lost_m)]),
                     fixed, route.unit * float(ridden.spent[-1]) / route.cost, [costs.returns(gap) for gap in np.split(path, fixed + 1)],
                     *indices_beside(path, self._dots.table, len(costs.length_m)))

    def _spots(self, line: _Line, route: MeasuredRoute, spacing_m: float) -> np.ndarray:
        """替える所の両端の候補: 等間隔の所と、余計に走った所の両端。値は区間の番号で、-1は出発地、区間の数は終点。"""
        last = len(line.path)
        ends = [at for begin, end, _ in route.detours for at in (begin, end)]
        at = np.searchsorted(line.along[1:], np.concatenate([np.arange(spacing_m, line.along[-1], spacing_m), ends]))
        return np.unique(np.concatenate([[-1, last], np.minimum(at, last - 1), line.fixed])).astype(np.int64)

    def _spread(self, line: _Line, spots: np.ndarray, around: Around, wanted: np.ndarray, *, to_root: bool,
                settled: tuple[np.ndarray, tuple[np.ndarray, np.ndarray]] | None = None) -> tuple[np.ndarray, np.ndarray]:
        """`spots`ごとの、そこから（`to_root`なら、そこまでの）全部の区間の重さと長さ。"""
        costs = self._costs
        roots = [(edges, costs.cost[0, edges], costs.length_m[edges]) if spot < 0 else (edges, np.zeros(len(edges)), np.zeros(len(edges)))
                 for spot, edges in zip(spots.tolist(), self._roots(line, spots, to_root=to_root), strict=True)]
        return self._table.spread(roots, around, wanted, to_root=to_root, settled=settled)

    def _roots(self, line: _Line, spots: np.ndarray, *, to_root: bool) -> list[np.ndarray]:
        """`spots`ごとの、そこから（`to_root`なら、そこまで）の道の根にする区間。"""
        last, none = len(line.path) - 1, np.zeros(0, dtype=np.int64)
        return [(none if to_root else self._leaving) if spot < 0 else line.path[spot:spot + 1] if spot <= last else self._arriving if to_root else none
                for spot in spots.tolist()]

    def _chosen(self, line: _Line, edges: np.ndarray, gain: np.ndarray, first: np.ndarray, last: np.ndarray, taken: Sequence[Change]) -> Iterator[Change]:
        order = np.argsort(-gain, kind="stable")[:np.count_nonzero(gain > 0)]
        edges, first, last, at = edges[order], first[order], last[order], np.arange(len(order))
        return self._gainful(line, gain[order], first, last, edges, at, at + 1,
                             lambda one: self._joined(line, int(first[one]), int(last[one]), int(edges[one])), taken)

    def _gainful(self, line: _Line, gain: np.ndarray, first: np.ndarray, last: np.ndarray, edges: np.ndarray, begin: np.ndarray, end: np.ndarray,
                 way: Callable[[int], np.ndarray], taken: Sequence[Change]) -> Iterator[Change]:
        """得の大きい順の替え方のうち、残す所と同じ道を走る分を除いても得なもの。`at`番の替え方は、得`gain`、前の区間`first`、後の区間`last`、必ず通る区間
        `edges[begin:end]`、替える道`way(at)`。取り出したものが`taken`に入らなければ、同じ両端で、外れた道とは同じ道とみなさない所を通る、次に得なものを見る。
        置いた点の間で同じ交差点へ戻る回数が増えるものは、採らない。"""
        waiting = np.ones(len(gain), dtype=np.bool_)
        # 両端ごとの、もう見た道と同じ道とみなす区間か。
        failed: dict[tuple[int, int], np.ndarray] = {}
        at = known = 0
        while True:
            for other in taken[known:]:
                waiting &= ~((first + 1 < other.last) & (other.first < last) | (first + 1 == other.first) & (last == other.last))
            known, at = len(taken), at + int(np.argmax(waiting[at:])) if at < len(waiting) else at
            if at == len(waiting) or not waiting[at]:
                return
            i, k, piece = int(first[at]), int(last[at]), way(at)
            if (i, k) not in failed:
                failed[i, k] = np.zeros(len(self._costs.length_m), dtype=np.bool_)
            change = Change(float(gain[at]), i + 1, k, piece)
            comes_back = self.comes_back(line, [*taken, change])
            mark_edges_beside(failed[i, k], self._round_trip(piece) if comes_back else piece, self._dots.table)
            _pass_over(waiting, at + 1, i, k, first, last, edges, begin, end, failed[i, k])
            if not comes_back and int(np.searchsorted(line.fixed, i + 1)) not in self._held and self._worth(line, change.gain, i, k, piece):
                yield change
            at += 1

    def comes_back(self, line: _Line, changes: Sequence[Change]) -> bool:
        """`changes`の最後の替え方のある、置いた点の間で、同じ交差点へ戻る回数が増えるか。"""
        gap = int(np.searchsorted(line.fixed, changes[-1].first))
        begin, end = np.array([0, *(line.fixed + 1), len(line.path)])[gap:gap + 2].tolist()
        some = [Change(change.gain, change.first - begin, change.last - begin, change.piece) for change in changes if begin <= change.first and change.last <= end]
        return self._costs.returns(changed(line.path[begin:end], some)) > line.returns[gap]

    def _round_trip(self, piece: np.ndarray) -> np.ndarray:
        """`piece`の中で、初めて同じ交差点へ戻るまでの1周の区間。中では戻らなければ、`piece`の全部。"""
        seen: dict[int, int] = {}
        for at, node in enumerate(self._costs.nodes(piece).tolist()):
            if node in seen:
                return piece[seen[node]:at]
            seen[node] = at
        return piece

    def _joined(self, line: _Line, i: int, k: int, edge: int) -> np.ndarray:
        """`i`番の区間のあとから`k`番の区間の前まで、区間`edge`を通る一番軽い道。"""
        costs, last = self._costs, len(line.path)
        if i >= 0:
            before = self._table.way(int(line.path[i]), edge, line.climbs)[1]
        else:
            ways = [(costs.cost[0, root] + way[0], np.concatenate([[root], way[1]])) for root in self._leaving.tolist()
                    for way in [self._table.way(root, edge, line.climbs)]]
            before = min(ways, key=lambda way: way[0])[1]
        if k < last:
            after = self._table.way(edge, int(line.path[k]), line.climbs)[1][:-1]
        else:
            after = min((self._table.way(edge, end, line.climbs) for end in self._arriving.tolist()), key=lambda way: way[0])[1]
        return np.concatenate([before, after]).astype(np.int64)

    def _worth(self, line: _Line, gain: float, i: int, k: int, piece: np.ndarray) -> bool:
        """替える道`piece`が、残す所と同じ道を走る分を除いても得か。"""
        away = self._rules.away_m
        left = np.searchsorted(line.along, line.along[i + 1] - away, side="right") - 1
        right = np.searchsorted(line.along, line.along[k] + away)
        again = (line.lowest[piece] < left) | (line.highest[piece] > right)
        return gain - line.unit * float(self._costs.length_m[piece[again]].sum()) > 0


@njit(cache=True, nogil=True)
def _pass_over(waiting, start, i, k, first, last, edges, begin, end, seen):
    """`start`番から後の、両端が`i`・`k`の替え方のうち、必ず通る区間が全部`seen`（区間ごとの真偽）に入るものを、`waiting`から外す。"""
    for at in range(start, len(waiting)):
        if waiting[at] and first[at] == i and last[at] == k:
            waiting[at] = False
            for position in range(begin[at], end[at]):
                if not seen[edges[position]]:
                    waiting[at] = True
                    break


@njit(cache=True, nogil=True)
def _near(column, row, square, path, reach):
    """区間ごとの、`path`のどこかから`reach`升以内にあるか。升（`column`・`row`・通しの番号`square`）で見るので、少し広めに取る。"""
    columns, rows = column.max() + 1, row.max() + 1
    near, before = np.zeros(columns * rows, dtype=np.bool_), -1
    for edge in path:
        if square[edge] == before:
            continue
        before = square[edge]
        for beside_row in range(max(row[edge] - reach - 1, 0), min(row[edge] + reach + 2, rows)):
            for beside in range(max(column[edge] - reach - 1, 0), min(column[edge] + reach + 2, columns)):
                if max(abs(beside_row - row[edge]) - 1, 0) ** 2 + max(abs(beside - column[edge]) - 1, 0) ** 2 <= reach ** 2:
                    near[beside_row * columns + beside] = True
    found = np.empty(len(square), dtype=np.bool_)
    for edge in range(len(square)):
        found[edge] = near[square[edge]]
    return found


@njit(cache=True, nogil=True)
def _lowest(cost, start, gates, low):
    """まとまりごとの、入口の重さの一番小さいもの。"""
    for lane in range(len(low)):
        for cell in range(len(start) - 1):
            least = np.float32(np.inf)
            for k in range(start[cell], start[cell + 1]):
                least = min(least, cost[lane, gates[k]])
            low[lane, cell] = least


@njit(cache=True, nogil=True)
def _needed(lightest, from_low, to_low, spots, first_cost, allowed):
    """所ごと・まとまりごとの、そこを始め・終わりにする組のどれかが、一番軽い道の`allowed`倍以内でまとまりの中を通りうるか。"""
    begins, ends = np.zeros(from_low.shape, dtype=np.bool_), np.zeros(from_low.shape, dtype=np.bool_)
    for a in range(len(spots)):
        for b in range(a + 1, len(spots)):
            if lightest[a, b] > 0:
                limit = np.float32(allowed * (lightest[a, b] + (0.0 if spots[a] >= 0 else first_cost)))
                for cell in range(from_low.shape[1]):
                    if from_low[a, cell] + to_low[b, cell] <= limit:
                        begins[a, cell] = ends[b, cell] = True
    return begins, ends


@njit(cache=True, nogil=True)
def _lightest_between(book, path, along, spots, longest_m):
    """`spots`の前から後への、一番軽い道の重さ。間が`longest_m`より長いものは見ない（0）。出発地と終点では、今のルート`path`の
    最初と最後の区間を使う（出発地から始まるものは、最初の区間の分だけ軽く出る）。"""
    lightest, last = np.zeros((len(spots), len(spots))), len(path) - 1
    for a in range(len(spots)):
        for b in range(a + 1, len(spots)):
            if along[min(spots[b], len(along) - 1)] - along[spots[a] + 1] > longest_m:
                break
            lightest[a, b] = between(book, path[max(spots[a], 0)], path[min(spots[b], last)])
    return lightest


@njit(cache=True, nogil=True)
def _detour(spots, a, b, changed_cost, changed_m, lightest, spent, along, kept, longest_m, loop, target_m, margin, whole_m):
    """`a`番目と`b`番目の所の間を替えた時に、その前後を含む部分から遠回りとして新しく引かれる長さの、一番大きいもの。"""
    last, most = len(spent) - 2, 0.0
    new_m = whole_m - (along[spots[b]] - along[spots[a] + 1]) + changed_m
    for begin in range(a, -1, -1):
        before = along[spots[a] + 1] - along[spots[begin] + 1]
        if before + changed_m > longest_m:
            break
        for end in range(b, len(spots)):
            # `spots[end]`番の区間は、部分に含む。
            stop = min(spots[end], last) + 1
            metres = before + changed_m + along[stop] - along[spots[b]]
            if metres > longest_m:
                break
            start_m = along[spots[begin] + 1]
            if metres < margin * target_m or (loop and start_m < new_m / 2 < start_m + metres):
                continue
            cost = spent[spots[a] + 1] - spent[spots[begin] + 1] + changed_cost + spent[stop] - spent[spots[b]]
            lost = before - (kept[spots[a] + 1] - kept[spots[begin] + 1]) + (along[stop] - along[spots[b]]) - (kept[stop] - kept[spots[b]])
            if lightest[begin, end] > 0:
                most = max(most, metres * (1.0 - (1.0 + margin) * lightest[begin, end] / cost) - lost)
    return most


@njit(cache=True, nogil=True)
def _onward(edge, place, from_cost, to_cost, indptr, target_state, turn_cost, cost, slack):
    """区間`edge`を通る道が、その次の区間へも一番軽い道で着くか。行き止まりへ入って戻る道は、奥の区間から先がそうならない。"""
    at = place[edge]
    for entry in range(indptr[edge], indptr[edge + 1]):
        after, step = place[target_state[entry]], turn_cost[entry] + cost[target_state[entry]]
        if after >= 0 and from_cost[after] >= from_cost[at] + step - slack and to_cost[at] >= to_cost[after] + step - slack:
            return True
    return False


@njit(cache=True, nogil=True, fastmath={"nnan", "nsz"})
def _lows(cost, together):
    """`cost`の行ごとの、続く`together`個ずつのまとまりの、一番小さい値。"""
    low = np.empty((len(cost), (cost.shape[1] + together - 1) // together), dtype=np.float32)
    for lane in range(len(cost)):
        for block in range(low.shape[1]):
            least = np.float32(np.inf)
            for index in range(block * together, min((block + 1) * together, cost.shape[1])):
                least = min(least, cost[lane, index])
            low[lane, block] = least
    return low


@njit(cache=True, nogil=True)
def _within(from_cost, to_cost, from_low, to_low, together, limit, found):
    """`from_cost`と`to_cost`の和が`limit`以下の番号を`found`へ入れ、その数を返す。`together`個ずつのまとまりの一番小さい値（`_lows`）の和が超えるものは、
    中を見ない。"""
    size = 0
    for block in range(len(from_low)):
        if from_low[block] + to_low[block] <= limit:
            for index in range(block * together, min((block + 1) * together, len(from_cost))):
                if from_cost[index] + to_cost[index] <= limit:
                    found[size] = index
                    size += 1
    return size


@njit(cache=True, nogil=True)
def _pair(spots, first_at, last_at, lanes, lightest, longest_m, loop, edges, place, leaving, arriving, spent, along, kept, fixed, unit, target_m,
          margin, indptr, target_state, turn_cost, cost, length_m, lowest, highest, away_m, rounding, gain, first, last):
    """`spots`の`first_at`番目からを始め、`last_at`番目から`lanes`個を終わりとして、区間ごとの一番得な替え方を直す。替える道は、両端を結ぶ
    一番軽い道の`1 + margin`倍まで（それより重い道は、遠回りとして引かれる）。`leaving`・`arriving`は、そこから・そこまでの重さと長さ。"""
    whole, length, left, slack = spent[-1], along[-1], kept[-1], rounding * spent[-1]
    (from_cost, from_m), (to_cost, to_m) = leaving, arriving
    # まとまりの大きさは、まとまりの数と釣り合う所（答えには効かない）。
    found, together = np.empty(len(edges), dtype=np.int64), int(np.sqrt(len(edges))) + 1
    from_low, to_low = _lows(from_cost, together), _lows(to_cost, together)
    for a in range(first_at, min(first_at + len(from_cost), len(spots) - 1)):
        begin = spots[a]
        for b in range(max(a + 1, last_at), last_at + lanes):
            end = spots[b]
            if not lightest[a, b] > 0 or np.any((fixed > begin) & (fixed < end)):
                continue
            # 着く重さは終わりの区間（終点なら無し）を含む。残す区間なので、差し引く。
            stays = end < len(spent) - 1
            own_cost, own_m = (spent[end + 1] - spent[end], along[end + 1] - along[end]) if stays else (0.0, 0.0)
            kept_cost, kept_m = whole - (spent[end] - spent[begin + 1]) - own_cost, length - (along[end] - along[begin + 1]) - own_m
            kept_left = left - (kept[end] - kept[begin + 1]) - own_m
            lane, other = a - first_at, b - last_at
            left_at, right_at = np.searchsorted(along, along[begin + 1] - away_m, side="right") - 1, np.searchsorted(along, along[end] + away_m)
            more = 0.0 if begin >= 0 else spent[1]
            limit = np.float32((1.0 + margin) * (lightest[a, b] + more))
            for at in range(_within(from_cost[lane], to_cost[other], from_low[lane], to_low[other], together, limit, found)):
                index = found[at]
                changed, passed = from_cost[lane, index] + to_cost[other, index], from_m[lane, index] + to_m[other, index]
                effective = kept_left + passed
                value = unit * min(effective, (effective + target_m) / 2) - (kept_cost + changed)
                # 残す所と同じ道の区間は、通っても有効距離が増えない。
                if (value <= max(gain[index], slack) or edges[index] < 0 or lowest[edges[index]] < left_at or highest[edges[index]] > right_at or abs(kept_m + passed - target_m) > margin * target_m
                        or not _onward(edges[index], place, from_cost[lane], to_cost[other], indptr, target_state, turn_cost, cost, slack)):
                    continue
                effective -= max(0.0, _detour(spots, a, b, changed - own_cost, passed - own_m, lightest, spent, along, kept, longest_m, loop, target_m, margin, length))
                value = unit * min(effective, (effective + target_m) / 2) - (kept_cost + changed)
                if value > max(gain[index], slack):
                    gain[index], first[index], last[index] = value, begin, end


@njit(cache=True, nogil=True)
def _turning(before, after, indptr, target_state, turn_cost):
    """区間`before`から`after`へ曲がる重さ（つながっていなければ無限大）。"""
    for entry in range(indptr[before], indptr[before + 1]):
        if target_state[entry] == after:
            return turn_cost[entry]
    return np.inf


@njit(cache=True, nogil=True)
def _meetings(flat, reached, passed, begins, path, spent, along, kept, fixed, unit, target_m, margin, rounding, indptr, target_state, turn_cost, cost, edge_from,
              edge_to, length_m):
    """ほかのルート（`flat`の`begins`ごと。`reached`・`passed`は、区間ごとの、そこを走り終えるまでの重さと長さ）が、`path`と交差点で出会ってから次に出会うまでと、同じ区間を離れてからまた同じ区間を走るまでの道に替えると得なもの:
    (得, 始まり, 終わり, 前の区間, 後の区間)。"""
    count = len(path)
    # `path`の所は、`i`番の区間を走り始める所を`i`、終点を`count`とする。交差点ごとの一番後の所と、所ごとの、同じ交差点を1つ前に通った所。
    latest, earlier = np.full(max(edge_from.max(), edge_to.max()) + 1, -1, dtype=np.int64), np.empty(count + 1, dtype=np.int64)
    at = np.full(len(length_m), -1, dtype=np.int64)
    for index in range(count + 1):
        node = edge_from[path[index]] if index < count else edge_to[path[-1]]
        earlier[index], latest[node] = latest[node], index
        if index < count:
            at[path[index]] = index
    passed_fixed = np.zeros(count + 1, dtype=np.int64)
    for index in fixed:
        passed_fixed[index + 1:] += 1
    found = [(0.0, 0.0, 0.0, 0.0, 0.0) for _ in range(0)]
    for other in range(len(begins) - 1):
        first, last = begins[other], begins[other + 1]
        # 替え方の候補: 替える道の始まりと終わり、`path`の替える所の始まりと終わり。
        ways = [(0, 0, 0, 0) for _ in range(0)]
        met, left_road, road_at = -1, -1, 0
        for position in range(first, last + 1):
            node = edge_from[flat[position]] if position < last else edge_to[flat[last - 1]]
            if latest[node] >= 0:
                begin = latest[edge_from[flat[met]]] if met >= 0 else -1
                while begin >= 0:
                    end = latest[node]
                    while end >= begin:
                        ways.append((met, position, begin, end))
                        end = earlier[end]
                    begin = earlier[begin]
                met = position
            if position < last and at[flat[position]] >= 0:
                index = at[flat[position]]
                if left_road >= 0 and index > left_road and position > road_at:
                    ways.append((road_at, position, left_road + 1, index))
                left_road, road_at = index, position + 1
        for start, stop, begin, end in ways:
            metres = passed[stop - 1] - passed[start] + length_m[flat[start]]
            if passed_fixed[end] != passed_fixed[begin] or abs(along[-1] - (along[end] - along[begin]) + metres - target_m) > margin * target_m:
                continue
            value = spent[-1] - (spent[end] - spent[begin]) + reached[stop - 1] - reached[start] + cost[flat[start]]
            if begin > 0:
                value += _turning(path[begin - 1], flat[start], indptr, target_state, turn_cost)
            if end < count:
                value += _turning(flat[stop - 1], path[end], indptr, target_state, turn_cost)
                if end > 0:
                    value -= _turning(path[end - 1], path[end], indptr, target_state, turn_cost)
            effective = kept[-1] - (kept[end] - kept[begin]) + metres
            gain = unit * min(effective, (effective + target_m) / 2) - value
            if gain > rounding * spent[-1]:
                found.append((gain, float(start), float(stop), float(begin - 1), float(end)))
    return np.array(found).reshape(-1, 5) if len(found) else np.empty((0, 5))

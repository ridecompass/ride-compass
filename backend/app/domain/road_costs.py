"""1回の検索で使う道の値と、表を使わずに1か所から道をたどる計算。

探す状態は有向の区間、遷移は区間から次の区間への曲がり。通る時刻で変わる値は、値の変わらない時間ごとに刻み、刻みごとに持つ。
刻みの間ずっと通れない区間と曲がりの重さは無限大。着く時刻しだいで通れない所は、通れない時間を持つ（`Closed`）。
"""

import heapq
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from threading import Lock

import numpy as np
from numba import njit

from app.domain.errors import SearchAreaTooSmallError
from app.domain.search_graph import EDGE_VALUE_DTYPE, SEARCH_INDEX_DTYPE, kernel_array

#: 列の型。遷移ごとの列は数が多いので、元の列と同じ狭い型で持ち、足す時に広げる。
_COLUMNS = (
    (np.int64, ("indptr", "edge_from", "edge_to", "reverse_edge")),
    (SEARCH_INDEX_DTYPE, ("target_state",)),
    (np.float64, ("length_m", "cost", "seconds", "burden", "step_ends")),
    (EDGE_VALUE_DTYPE, ("turn_cost", "turn_seconds", "turn_burden", "momentum_seconds")),
)


@dataclass(frozen=True)
class Closed:
    """番号（区間か遷移）ごとの、着くと通れない時間（走り始めてからの秒）。`i`番の時間は`start[i]:start[i + 1]`。通れない時間が1つも無ければ、
    どの列も空。"""

    start: np.ndarray
    begin: np.ndarray
    end: np.ndarray

    @classmethod
    def of(cls, count: int, index: np.ndarray, begin: np.ndarray, end: np.ndarray) -> "Closed":
        """`index`番に`begin`〜`end`秒に着くと通れない（並びは問わない）。番号は`count`個。"""
        if not len(index):
            return cls.never()
        order = np.argsort(index, kind="stable")
        return cls(np.concatenate([[0], np.cumsum(np.bincount(index, minlength=count))]).astype(SEARCH_INDEX_DTYPE),
                   np.asarray(begin, dtype=np.float64)[order], np.asarray(end, dtype=np.float64)[order])

    @classmethod
    def never(cls) -> "Closed":
        return cls(np.zeros(0, dtype=SEARCH_INDEX_DTYPE), np.zeros(0), np.zeros(0))

    @property
    def table(self) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        return self.start, self.begin, self.end


class ClosedAhead:
    """着く時刻で通れない区間と遷移を、走り始めてから`until`秒まで調べたもの。もっと後に着くルートが出たら、そこまで調べ直す。"""

    def __init__(self, find: Callable[[float], tuple[Closed, Closed]], until: float):
        """`find`は、その秒までに着くと通れない区間と遷移を調べる。"""
        self._find, self._lock = find, Lock()
        #: 調べ終えた秒と、そこまでの表（区間・遷移）。
        self.known = until, self._tables(until)

    @classmethod
    def never(cls) -> "ClosedAhead":
        return cls(lambda _: (Closed.never(), Closed.never()), np.inf)

    def cover(self, seconds: float) -> None:
        """`seconds`秒まで調べる。何倍先まで調べても、答えは同じ。"""
        with self._lock:
            if seconds > self.known[0]:
                self.known = seconds * 2, self._tables(seconds * 2)

    def _tables(self, until: float) -> tuple[tuple[np.ndarray, ...], tuple[np.ndarray, ...]]:
        edges, turns = self._find(until)
        return edges.table, turns.table


@njit(cache=True, nogil=True)
def _shut(closed, index, seconds):
    start, begin, end = closed
    if not len(begin):
        return False
    for k in range(start[index], start[index + 1]):
        if begin[k] <= seconds < end[k]:
            return True
    return False


@dataclass(frozen=True)
class Ridden:
    """道の列を順に走った値。"""

    #: 区間ごとの、走り終えるまでの重さ（通れない所からあとは無限大）・走り終える時刻（秒）・通れないか。
    spent: np.ndarray
    ends: np.ndarray
    closed: np.ndarray
    #: 全体の所要時間と負荷（秒）。
    seconds: float
    burden: float


@dataclass(frozen=True)
class RoadCosts:
    #: 区間ごとの遷移の範囲と、遷移先の区間。
    indptr: np.ndarray
    target_state: np.ndarray
    #: 区間の始点と終点の交差点、長さ（m）、同じ道を逆に走る区間（無ければ-1）。
    edge_from: np.ndarray
    edge_to: np.ndarray
    length_m: np.ndarray
    reverse_edge: np.ndarray
    #: `(刻み, 区間)`の、重さ・所要時間・負荷（秒）。
    cost: np.ndarray
    seconds: np.ndarray
    burden: np.ndarray
    #: `(刻み, 遷移)`の重さ・負荷（秒）。前の区間の勢いで、遷移先の区間が変わる分を含む。
    turn_cost: np.ndarray
    turn_burden: np.ndarray
    #: 遷移ごとの、曲がる所の所要時間と、`(刻み, 遷移)`の、前の区間の勢いで遷移先の区間の所要時間が変わる分（秒）。
    turn_seconds: np.ndarray
    momentum_seconds: np.ndarray
    #: その場で折り返す1回の重さ（秒）。
    uturn_cost: float
    #: 刻みが替わる時刻（出発からの秒。刻みの数−1個、昇順）。
    step_ends: np.ndarray
    #: 着く時刻で通れない区間と遷移。
    closed: ClosedAhead

    def __post_init__(self) -> None:
        for dtype, names in _COLUMNS:
            for name in names:
                object.__setattr__(self, name, kernel_array(getattr(self, name), dtype))

    def ride(self, path: np.ndarray) -> Ridden:
        """区間の列`path`を順に走る。"""
        until, closed = self.closed.known
        ridden = Ridden(*_ride(np.asarray(path, dtype=np.int64), self.indptr, self.target_state, self.cost, self.seconds, self.burden,
                               self.turn_cost, self.turn_seconds, self.momentum_seconds, self.turn_burden, self.step_ends, *closed))
        if ridden.seconds <= until:
            return ridden
        self.closed.cover(ridden.seconds)
        return self.ride(path)

    def nodes(self, path: np.ndarray) -> np.ndarray:
        """区間の列`path`が、順に通る交差点。"""
        return np.append(self.edge_from[path[:1]], self.edge_to[path])

    def returns(self, path: np.ndarray) -> int:
        """区間の列`path`が、前に通った交差点へ戻る回数。"""
        nodes = self.nodes(path)
        return len(nodes) - len(np.unique(nodes))

    def placed(self, path: np.ndarray, places: Sequence[int]) -> np.ndarray:
        """`path`のうち、`places`（順に通る交差点）の両端を除くものへ、順に着く区間の番号。"""
        found, wanted = list[int](), list(places[1:-1])
        for index, node in enumerate(self.edge_to[path].tolist() if wanted else ()):
            if len(found) < len(wanted) and node == wanted[len(found)]:
                found.append(index)
        return np.array(found, dtype=np.int64)

    def returning(self, passed: np.ndarray, goal: np.ndarray, whole: float) -> np.ndarray:
        """`onward`の`extra`へ渡す、交差点`passed`へ着く区間に、1回につきルート全体の重さ`whole`を足す重さ。`goal`には足さない。それより重い道は、どのみち
        出せないので、戻る回数の一番少ない道が選ばれる。`goal`へ入る交差点は、どの道も通るので、`passed`に入れない。"""
        seen = np.zeros(int(max(self.edge_from.max(), self.edge_to.max())) + 1, dtype=np.bool_)
        seen[passed] = True
        return np.where(seen[self.edge_to] & ~goal, np.float32(whole), np.float32(0))

    def onward(self, edge: int, goal: np.ndarray, seconds: float, extra: np.ndarray | None = None, left: np.ndarray | None = None) -> np.ndarray:
        """区間`edge`を`seconds`秒に走り終えてから、`goal`（区間ごとの真偽）のどれかを走り終えるまでの、一番軽い道。無ければ空。`extra`は区間ごとに
        足す重さ、`left`は残りの重さの見積もり（着けない区間は無限大）。"""
        none = np.zeros(len(self.length_m), dtype=np.float32)
        return _onward(edge, goal, seconds, none if extra is None else extra, none if left is None else left, self.indptr, self.target_state,
                       self.cost, self.seconds, self.turn_cost, self.turn_seconds, self.momentum_seconds, self.step_ends, *self.closed.known[1])

    def opened(self, path: np.ndarray, places: Sequence[int]) -> np.ndarray | None:
        """`path`の、着く時刻に通れない所を、その直前から直後まで、置いた点の間で戻る回数の一番少ない、通れる道でつなぎ直したもの。つなげないか、`places`（順に通る交差点）が通れない
        所の中にあればNone。"""
        while (closed := (ridden := self.ride(path)).closed).any():
            # 直した所より前は変わらないので、通れない所は後ろへ進むだけで、必ず終わる。
            first = int(np.argmax(closed))
            after = first + 1 + int(np.argmin(np.append(closed[first + 1:], False)))
            if first == 0 or np.isin(self.edge_to[path[first:min(after, len(path) - 1)]], places[1:-1]).any():
                return None
            goal = np.zeros(len(self.length_m), dtype=np.bool_)
            goal[self.arriving(places[-1]) if after == len(path) else path[after]] = True
            before = path[first - 1]
            stops = self.placed(path, places)
            begin, end = max(stops[stops < first] + 1, default=0), min(stops[stops >= after] + 1, default=len(path))
            extra = self.returning(np.concatenate([self.nodes(path[begin:first]), self.edge_to[path[after:end]]]), goal, float(self.cost[:, path].min(axis=0).sum()))
            detour = self.onward(int(before), goal, float(ridden.ends[first - 1]), extra)
            if not len(detour):
                return None
            path = np.concatenate([path[:first], detour, path[after + 1:]])
        return path

    def leaving(self, node: int) -> np.ndarray:
        return np.flatnonzero((self.edge_from == node) & np.isfinite(self.cost).any(axis=0))

    def arriving(self, node: int) -> np.ndarray:
        return np.flatnonzero((self.edge_to == node) & np.isfinite(self.cost).any(axis=0))

    def into(self, edge: int) -> np.ndarray:
        """区間`edge`へ曲がって入れる、通れる区間。"""
        turns = np.flatnonzero(self.target_state == edge)
        turns = turns[np.isfinite(self.turn_cost[:, turns]).any(axis=0)]
        entering = np.searchsorted(self.indptr, turns, side="right") - 1
        return np.unique(entering[np.isfinite(self.cost[:, entering]).any(axis=0)])

    def out_of(self, edge: int) -> np.ndarray:
        """区間`edge`から曲がって入れる、通れる区間。"""
        turns = np.arange(self.indptr[edge], self.indptr[edge + 1])
        leaving = self.target_state[turns[np.isfinite(self.turn_cost[:, turns]).any(axis=0)]]
        return np.unique(leaving[np.isfinite(self.cost[:, leaving]).any(axis=0)])

    def by_length(self) -> "RoadCosts":
        """重さの代わりに長さで比べるもの。どれかの刻みで通れれば、通れるとする。"""
        return self._weighed(np.where(np.isfinite(self.cost).any(axis=0), self.length_m, np.inf)[None],
                             np.where(np.isfinite(self.turn_cost).any(axis=0), 0.0, np.inf)[None], self.step_ends[:0],
                             ClosedAhead.never())

    def by_seconds(self) -> "RoadCosts":
        """重さの代わりに所要時間で比べるもの。"""
        return self._weighed(np.where(np.isfinite(self.cost), self.seconds, np.inf),
                             np.where(np.isfinite(self.turn_cost), self.turn_seconds + self.momentum_seconds, np.inf), self.step_ends, self.closed)

    def unchanging(self) -> "RoadCosts":
        """道を探す時の、時刻で変わらない値（刻みは1つ）。出発する時の刻みのもので、その時に通れない所は、通れる一番早い刻みのもの。着く時刻に通れるかは
        見ないので、見つけた道は元の値で走り直す。"""
        edges, turns = (np.argmax(np.isfinite(some), axis=0)[None] for some in (self.cost, self.turn_cost))
        cost, seconds, burden = (np.take_along_axis(some, edges, axis=0) for some in (self.cost, self.seconds, self.burden))
        turn_cost, turn_burden, momentum = (
            np.take_along_axis(some, turns, axis=0) for some in (self.turn_cost, self.turn_burden, self.momentum_seconds))
        return replace(self, cost=cost, seconds=seconds, burden=burden, turn_cost=turn_cost, turn_burden=turn_burden,
                       momentum_seconds=momentum, step_ends=self.step_ends[:0], closed=ClosedAhead.never())

    def leaned(self, scale: np.ndarray) -> "RoadCosts":
        """区間の重さに`scale`を掛けたもの。"""
        return replace(self, cost=self.cost * scale)

    def after(self, edge: int) -> "RoadCosts":
        """区間`edge`を走り終えた所から始める時のもの。始めの区間の重さに、そこへの曲がりの重さを足し、曲がれない区間は通れないものとする。"""
        cost = self.cost.copy()
        turns = {int(self.target_state[turn]): turn for turn in range(self.indptr[edge], self.indptr[edge + 1])}
        for first in self.leaving(int(self.edge_to[edge])).tolist():
            turn = turns.get(first)
            shut = turn is None or _shut(self.closed.known[1][1], turn, 0.0)
            cost[:, first] += np.inf if shut else self.turn_cost[0, turn]
        return replace(self, cost=cost)

    def _weighed(self, cost: np.ndarray, turn_cost: np.ndarray, step_ends: np.ndarray, closed: ClosedAhead) -> "RoadCosts":
        kinds = len(cost)
        return replace(self, cost=cost, seconds=self.seconds[:kinds], burden=self.burden[:kinds], turn_cost=turn_cost, turn_burden=self.turn_burden[:kinds],
                       momentum_seconds=self.momentum_seconds[:kinds], step_ends=step_ends, closed=closed)


@njit(cache=True, nogil=True)
def _ride(path, indptr, target_state, cost, seconds, burden, turn_cost, turn_seconds, momentum_seconds, turn_burden, step_ends, closed_edges, closed_turns):
    count = len(path)
    spent, ends, closed = np.empty(count), np.empty(count), np.zeros(count, dtype=np.bool_)
    total, elapsed, burdened = 0.0, 0.0, 0.0
    for index in range(count):
        edge, turn = path[index], -1
        if index > 0:
            for entry in range(indptr[path[index - 1]], indptr[path[index - 1] + 1]):
                if target_state[entry] == edge:
                    turn = entry
                    break
            closed[index] = turn < 0
        if turn >= 0:
            elapsed += turn_seconds[turn]
        step = np.searchsorted(step_ends, elapsed, side="right")
        value = cost[step, edge] + (turn_cost[step, turn] if turn >= 0 else 0.0)
        if value == np.inf or _shut(closed_edges, edge, elapsed) or (turn >= 0 and _shut(closed_turns, turn, elapsed)):
            closed[index] = True
        total += np.inf if closed[index] else value
        if seconds[step, edge] < np.inf:
            elapsed += seconds[step, edge]
            burdened += burden[step, edge]
            if turn >= 0:
                elapsed += momentum_seconds[step, turn]
        if turn >= 0:
            burdened += turn_burden[step, turn]
        spent[index], ends[index] = total, elapsed
    return spent, ends, closed, elapsed, burdened


@njit(cache=True, nogil=True)
def _onward(edge, goal, begin, extra, left, indptr, target_state, cost, seconds, turn_cost, turn_seconds, momentum_seconds, step_ends, closed_edges, closed_turns):
    count = cost.shape[1]
    lightest, elapsed, before = np.full(count, np.inf), np.full(count, np.inf), np.full(count, -1, dtype=np.int64)
    done = np.zeros(count, dtype=np.bool_)
    lightest[edge], elapsed[edge] = 0.0, begin
    waiting = [(0.0, np.int64(edge))]
    while waiting:
        state = heapq.heappop(waiting)[1]
        if done[state]:
            continue
        done[state] = True
        if goal[state] and state != edge:
            path = [state]
            while before[path[-1]] != edge:
                path.append(before[path[-1]])
            return np.array(path[::-1], dtype=np.int64)
        for entry in range(indptr[state], indptr[state + 1]):
            target, at = target_state[entry], elapsed[state] + turn_seconds[entry]
            step = np.searchsorted(step_ends, at, side="right")
            value = lightest[state] + turn_cost[step, entry] + cost[step, target] + extra[target]
            if (value < lightest[target] and left[target] < np.inf and not done[target]
                    and not _shut(closed_edges, target, at) and not _shut(closed_turns, entry, at)):
                lightest[target], elapsed[target], before[target] = value, at + seconds[step, target] + momentum_seconds[step, entry], state
                heapq.heappush(waiting, (value + left[target], np.int64(target)))
    return np.zeros(0, dtype=np.int64)


@njit(cache=True, nogil=True)
def _walk(indptr, target_state, cost, seconds, turn_cost, turn_seconds, momentum_seconds, step_ends, roots, root_costs, root_seconds, closed_edges, closed_turns):
    lightest, elapsed = np.full(cost.shape[1], np.inf), np.full(cost.shape[1], np.inf)
    before = np.full(cost.shape[1], -1, dtype=np.int64)
    waiting = [(0.0, np.int64(0)) for _ in range(0)]
    for index in range(len(roots)):
        if root_costs[index] < lightest[roots[index]]:
            lightest[roots[index]], elapsed[roots[index]] = root_costs[index], root_seconds[index]
            heapq.heappush(waiting, (root_costs[index], roots[index]))
    while waiting:
        reached, state = heapq.heappop(waiting)
        if reached > lightest[state]:
            continue
        for entry in range(indptr[state], indptr[state + 1]):
            target, at = target_state[entry], elapsed[state] + turn_seconds[entry]
            step = np.searchsorted(step_ends, at, side="right")
            value = reached + turn_cost[step, entry] + cost[step, target]
            if value < lightest[target] and not _shut(closed_edges, target, at) and not _shut(closed_turns, entry, at):
                lightest[target], elapsed[target], before[target] = value, at + seconds[step, target] + momentum_seconds[step, entry], state
                heapq.heappush(waiting, (value, np.int64(target)))
    return lightest, elapsed, before


@dataclass(frozen=True)
class Exits:
    """切り出した範囲の外へ出る区間と、区間ごとの終わりの位置（平面のm）。"""

    edges: np.ndarray
    x: np.ndarray
    y: np.ndarray

    def may_be_lighter(self, costs: RoadCosts, walk: tuple[np.ndarray, np.ndarray, np.ndarray], roots: np.ndarray) -> bool:
        """`walk`で着いた`roots`のどれよりも、範囲の外を回って軽く着けそうか。外へ出てからは、見つけた一番軽い道か、外へ出る所までの
        道（真ん中のもの）の、軽いほうと同じ1mあたりの重さで、まっすぐ着けるものとして見積もる。`roots`が空（範囲の中では着けない）なら、外へ出られるか。"""
        lightest, _, before = walk
        if not len(roots):
            return bool(np.isfinite(lightest[self.edges]).any())
        last = int(roots[np.argmin(lightest[roots])])
        path = followed(before, last)
        ridden_m = costs.length_m[path[:-1]].sum()
        out = self.edges[np.isfinite(lightest[self.edges])]
        if not ridden_m or not len(out):
            return bool((lightest[out] < lightest[last]).any())
        begin = lightest[path[-1]]
        # 着く道が避けたい道ばかりで重い時に、外の道まで重いとみなすと、外の軽い道を見落とす。
        out_per_m = float(np.median((lightest[out] - begin) / np.maximum(self._away_m(out, path[-1]), 1.0)))
        per_m = min((lightest[last] - begin) / ridden_m, out_per_m)
        return bool((lightest[out] + per_m * self._away_m(out, last) < lightest[last]).any())

    def _away_m(self, edges: np.ndarray, end: int) -> np.ndarray:
        """区間`edges`の終わりから、区間`end`の終わりまでの直線の長さ。"""
        return np.hypot(self.x[edges] - self.x[end], self.y[edges] - self.y[end])


def followed(nearer: np.ndarray, edge: int) -> np.ndarray:
    """区間`edge`から、根に1つ近い区間`nearer`を根までたどった区間。"""
    path = []
    while edge >= 0:
        path.append(edge)
        edge = int(nearer[edge])
    return np.array(path, dtype=np.int64)


def lightest_through(costs: RoadCosts, places: Sequence[int], exits: Exits | None = None,
                     fixed: Mapping[int, np.ndarray] | None = None) -> tuple[list[np.ndarray], float]:
    """`places`の交差点を順に通る一番軽い道の、間ごとの区間の並びと重さ。着けなければ空と無限大。重さは、走って着いた時刻の刻みで数える。
    `exits`があれば、範囲の外を回るほうが軽く着けそうな時（`Exits.may_be_lighter`）は`SearchAreaTooSmallError`。
    `fixed`は、間の番号→その間を走る決まった道（`fixed_roads.py: FixedRoad.path`）。決まった道へは、その始めの区間へ曲がって入れる区間から入る。"""
    fixed = fixed or {}
    roots = costs.leaving(places[0])
    roots = roots[[not costs.ride(roots[index:index + 1]).closed[0] for index in range(len(roots))]] if len(roots) else roots
    values, seconds, walks = costs.cost[0, roots], costs.seconds[0, roots], list[tuple[np.ndarray, np.ndarray, np.ndarray] | int]()
    until, closed = costs.closed.known
    for k, place in enumerate(places[1:]):
        if k in fixed:
            road = fixed[k]
            entering = np.isin(roots, costs.into(int(road[0]))) if k else roots == road[0]
            if not entering.any():
                return [], np.inf
            best = int(np.flatnonzero(entering)[np.argmin(values[entering])])
            # 決まった道の重さは、時刻の刻みを見ずに、一番軽い刻みの値で見積もる。走った値は、出したルートを走り直して数える。
            rest = road if k else road[1:]
            values = np.array([values[best] + float(costs.cost[:, rest].min(axis=0).sum())])
            seconds = np.array([seconds[best] + float(costs.seconds[:, rest].min(axis=0).sum())])
            walks.append(int(roots[best]))
            roots = road[-1:]
            if (latest := float(seconds[0])) > until:
                costs.closed.cover(latest)
                return lightest_through(costs, places, exits, fixed)
            continue
        walk = _walk(costs.indptr, costs.target_state, costs.cost, costs.seconds, costs.turn_cost, costs.turn_seconds, costs.momentum_seconds, costs.step_ends,
                     roots, values, seconds, *closed)
        walks.append(walk)
        roots = costs.arriving(place)
        if k + 1 in fixed:
            roots = roots[np.isin(roots, costs.into(int(fixed[k + 1][0])))]
        roots = roots[np.isfinite(walk[0][roots])]
        if (latest := walk[1][roots].max(initial=0.0)) > until:
            costs.closed.cover(latest)
            return lightest_through(costs, places, exits, fixed)
        if exits is not None and exits.may_be_lighter(costs, walk, roots):
            raise SearchAreaTooSmallError
        values, seconds = walk[0][roots], walk[1][roots]
    if not len(roots):
        return [], np.inf
    state = int(roots[np.argmin(values)])
    legs: list[np.ndarray] = []
    for index, walk in reversed(list(enumerate(walks))):
        if isinstance(walk, int):
            legs.insert(0, np.array(fixed[index], dtype=np.int64))
            state = walk
            continue
        path = followed(walk[2], state)
        state = int(path[-1])
        # 2つ目からの道は、前の交差点へ着いた区間から始まる。
        legs.insert(0, path[::-1] if index == 0 else path[-2::-1])
    return legs, float(values.min())

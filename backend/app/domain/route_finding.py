"""1回の検索の進め方: ルートを作り、量り、選び、利用者への知らせを決める。どの順で・いつまで探すかは、ここだけが持つ。"""

import math
from collections.abc import Callable, Collection, Iterator, Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from heapq import merge
from queue import SimpleQueue

import numpy as np

from app.domain.errors import SequelExpiredError
from app.domain.fixed_roads import spelled_out
from app.domain.no_route_reasons import TOO_FAR_FOR_LENGTH_NOTICE, no_route_of_length_reason
from app.domain.road_costs import RoadCosts, lightest_through
from app.domain.road_shapes import RoadShapes
from app.domain.route_changes import Change, RouteChanges, Surroundings, changed
from app.domain.route_dots import RoadDots
from app.domain.route_measure import MeasuredRoute, RouteMeasurer
from app.domain.route_picking import PickedRoute, Picking
from app.domain.route_rules import RouteRules, route_direction
from app.domain.route_sieve import Sieve
from app.domain.route_starts import RouteStarts
from app.domain.shortcut_costs import ShortcutCosts, ShortcutRows
from app.domain.stopwatch import elapsed_ms, start_timer


@dataclass(frozen=True)
class RoadMap:
    """道を探すのに使う、区間の線とつながり。"""

    shapes: RoadShapes
    #: 近道の表の形（`shortcut_costs.py: shortcuts_within`）を作る。表を作る間だけ要る大きな列なので、持たずに渡す。
    shortcuts: Callable[[], dict[str, np.ndarray]]
    #: 終わりが切り出した範囲の外にある区間。範囲の外に道が無ければNone。
    exits: np.ndarray | None
    #: 区間ごとの、袋小路の奥か（`dead_ends.py: beyond_one_road`）。
    dead: np.ndarray


#: ふるいに残った組を持つ形（`route_sieve.py: Sieve.left`の1つ）。
_LEFT = np.dtype([("unit", np.float64), ("subtracted", np.bool_), ("at", np.int32)])


@dataclass(frozen=True)
class Given:
    """出したルート1本と、続きでどこから磨くか。"""

    route: MeasuredRoute
    #: 次に替え方を見る間隔の番号（`_Line.step`）。
    step: int = 0
    #: 見つけたどのルートの道を借りても、軽くならなかったか。
    lent: bool = False


@dataclass(frozen=True)
class Untried:
    """目標距離に合わせた検索の続きを探す材料。道の重さや近道の表は持たず、同じ条件で作り直した表と合わせて使う（同じ条件なら同じ表になる）。"""

    #: ふるいを作った線（単位コスト）と、ふるいが作った組の指紋（`route_sieve.py: Sieve.signature`）。作り直したふるいの指紋が違えば、道の重さか表が違う。
    line: float
    signature: bytes
    #: ふるいに残った組（`route_sieve.py: Sieve.left`の並びのまま）。
    left: np.ndarray
    #: 出したルート。出した順。続きでは、これと同じルートで、これより軽くないものは出さない。
    given: tuple[Given, ...]
    #: 出さずに残した、画面に出してよいルートの道の並びと、どこまで細かく見たか（`_Line.step`・`_Line.looked`）。
    kept: tuple[tuple[np.ndarray, int, bool], ...]
    #: 見つけたうちの一番軽い単位コスト。続きでも、出すルートの重さはこれを基準に決める。
    least: float


@dataclass(frozen=True)
class FoundRoutes:
    routes: list[PickedRoute]
    #: 目標距離に合わせて探したか。
    of_length: bool
    notices: list[str] = field(default_factory=list)
    #: 段の名前→ミリ秒。
    steps_ms: dict[str, int] = field(default_factory=dict)
    #: 画面に出してよいルートの数。
    made: int = 0
    #: 続けて探す材料。目標距離に合わせて探さなかった・1本も出せなかった・試すものが残っていなければNone。
    untried: Untried | None = None
    #: 前に出したルートのうち、軽くなったもの。何番目に出したか（`Untried.given`の番号）→替わりのルート。
    renewed: Mapping[int, MeasuredRoute] = field(default_factory=dict)
    #: 続きの時の、印（`PickedRoute.marks`）→前に出したルートも合わせて一番のものの、何番目に出したか（`routes`は、前に出したルートの後に続く）。
    best: Mapping[str, int] = field(default_factory=dict)


class _Steps:
    """段ごとの所要時間。同じ名前の段は足す。"""

    def __init__(self) -> None:
        self.ms: dict[str, int] = {}
        self._started = start_timer()

    def passed(self, name: str) -> None:
        self.ms[name], self._started = self.ms.get(name, 0) + elapsed_ms(self._started), start_timer()


@dataclass(frozen=True)
class RouteSearch:
    """1回の検索の条件。"""

    #: 道の重さ。目標距離に合う道は、時刻で変わらない値（`RoadCosts.unchanging`）で探し、見つけたルートの重さと通れるかを、実際に着く時刻の値で数える。
    costs: RoadCosts
    roads: RoadMap
    rules: RouteRules
    #: 出発地・経由地・終点の交差点。
    stops: list[int]
    count: int
    #: これより細かく見なくてよい、一番軽いルートとの重さの差の割合。
    finish_gap: float
    #: 並べて計算する数。前に出したルートを一度に磨く数にもなる。ほかの答えには効かない。
    workers: int
    #: 探すのを切り上げるよう伝えられたか。
    stopped: Callable[[], bool]
    #: 出すルートを一通り見直し終えてから、切り上げれば出せる本数を伝える。
    showable: Callable[[int], None]
    #: 前の検索が残した材料。あれば、初めのルートを作らずに、その続きから探す。
    untried: Untried | None = None
    #: 置いた点の間の番号→その間を走る決まった道（`fixed_roads.py: FixedRoad.path`）。そこは替えない。
    fixed: Mapping[int, np.ndarray] = field(default_factory=dict)

    @property
    def spelled(self) -> list[int]:
        """`stops`の、決まった道の間を、その道が通る交差点で埋めたもの。"""
        return spelled_out(self.costs, self.stops, self.fixed)

    @property
    def loop(self) -> bool:
        return self.stops[0] == self.stops[-1]

    def routes(self, target_m: float | None) -> FoundRoutes:
        """`stops`を順に通るルートを探して選ぶ。`target_m`は目標距離（指定が無ければNone）。置いた点へは着けてもその距離のルートが無い時は、
        距離の指定が無いものとして探し、知らせを付ける。"""
        steps, notices, placed = _Steps(), list[str](), len(set(self.stops)) > 1 or bool(self.fixed)
        if target_m is not None and placed and lightest_through(self.costs.by_length(), self.stops, fixed=self.fixed)[1] > target_m * (1 + self.rules.margin):
            target_m, notices = None, [TOO_FAR_FOR_LENGTH_NOTICE]
        steps.passed("reachable")
        with ThreadPoolExecutor(self.workers) as pool:
            shapes, rules = self.roads.shapes, self.rules
            dots = RoadDots.of(shapes.x, shapes.y, shapes.start, self.costs.length_m, step_m=rules.step_m, width_m=rules.same_place_m)
            steps.passed("dots")
            table = ShortcutCosts(self.roads.shortcuts(), self.costs.unchanging(), pool, self.workers)
            first, last = shapes.start[:-1], shapes.start[1:] - 1
            place = ((shapes.x[first] + shapes.x[last]) / 2, (shapes.y[first] + shapes.y[last]) / 2)
            starts = RouteStarts(self.costs, table, dots, place, rules.margin, self.roads.dead, self.fixed)
            steps.passed("tables")
            lightening = None
            if target_m is not None:
                picking, values, lightening = self._of_length(target_m, table, starts, dots, place, pool, steps)
                if not values and placed and not self.stopped() and self.untried is None:
                    notices = [no_route_of_length_reason(target_m / 1000, closes_alone=False)]
                    target_m, lightening = None, None
            if target_m is None:
                picking, values = self._free(starts, pool, steps)
            picked = picking.pick(values)
            steps.passed("pick")
        found = FoundRoutes(picked, target_m is not None, notices, steps.ms, len(values))
        if lightening is None:
            return found
        shown = lightening.shown()
        return replace(found, untried=lightening.untried(picked), renewed=lightening.renewed(),
                       best=picking.best([*shown, *(one.route for one in picked)]) if shown else {})

    def _picking(self, target_m: float | None, measured: Callable[..., MeasuredRoute | None], pool: ThreadPoolExecutor) -> Picking:
        untried = self.untried
        return Picking(self.rules, self.count, target_m=target_m,
                       measure=lambda some: pool.map(measured, [route.path for route in some]), at_once=self.workers,
                       given=() if untried is None else [one.route for one in untried.given], floor=np.inf if untried is None else untried.least)

    def _measurer(self, rows: ShortcutRows | None, target_m: float | None) -> RouteMeasurer:
        spelled = self.spelled
        return RouteMeasurer(self.costs, self.roads.shapes, rows, self.rules, target_m=target_m, origin=spelled[0], stops=spelled[1:])

    def _free(self, starts: RouteStarts, pool: ThreadPoolExecutor, steps: _Steps) -> tuple[Picking, list[MeasuredRoute]]:
        """距離の指定が無いルート: 一番軽い・一番速い・一番短い道と、途中で1か所、別の所を通る道。"""
        weights = [self.costs, self.costs.by_seconds(), self.costs.by_length()]
        lightest = pool.map(lambda some: lightest_through(some, self.stops, self.roads.exits, self.fixed), weights)
        # 一番短い道は着く時刻を見ずに探すので、通れない所をつなぎ直す。
        made = [self.costs.opened(np.concatenate(legs), self.spelled) for legs, _ in lightest if legs]
        made += starts.others(self.stops, self.count, pool)
        steps.passed("starts")
        measurer = self._measurer(None, None)
        distinct = {tuple(path.tolist()): path for path in made if path is not None and len(path)}
        values = [route for route in pool.map(measurer.measure, distinct.values()) if route is not None]
        steps.passed("measure")
        return self._picking(None, measurer.measure, pool), values

    def _of_length(self, target_m: float, table: ShortcutCosts, starts: RouteStarts, dots: RoadDots,
                   place: tuple[np.ndarray, np.ndarray], pool: ThreadPoolExecutor, steps: _Steps) -> tuple[Picking, list[MeasuredRoute], "_Lightening"]:
        """目標距離に合うルート。続きなら、初めのルートは作らない。"""
        ways = self.count
        changes = RouteChanges(table, dots, place, self.rules, target_m=target_m, stops=self.spelled, held=_held(self.stops, self.fixed),
                               dead=self.roads.dead)
        gaps = starts.gaps(self.stops, target_m, ways, pool)
        begun = [] if self.untried is not None else starts.begun(gaps, self.spelled, target_m, ways, pool)
        steps.passed("starts")

        def sifted(line: float) -> Sieve:
            return Sieve(self.costs, table, dots, place, self.rules, gaps=gaps, stops=self.spelled, target_m=target_m, line=line,
                         dead=self.roads.dead, pool=pool)

        measurers = _Measurers([self._measurer(length_rows(table, self.rules, target_m), target_m) for _ in range(self.workers)])
        picking = self._picking(target_m, measurers.measured, pool)
        lightening = _Lightening(self, target_m, changes, measurers, picking, pool)
        values = lightening.run(begun, sifted)
        steps.passed("lighten")
        return picking, values, lightening


def _held(stops: Sequence[int], fixed: Mapping[int, np.ndarray]) -> frozenset[int]:
    """`RouteSearch.spelled`の間のうち、決まった道の区間1つずつの間の番号。"""
    held, at = set[int](), 0
    for k in range(len(stops) - 1):
        count = len(fixed[k]) if k in fixed else 1
        if k in fixed:
            held.update(range(at, at + count))
        at += count
    return frozenset(held)


def length_rows(table: ShortcutCosts, rules: RouteRules, target_m: float) -> ShortcutRows:
    """目標距離`target_m`のルートを量る道具が使う、近道の表の置き場。"""
    # 一番長いルートを1本量る間に読む行の数。区間ごとに、そこから・そこまでの行を、逆向きの区間の分と合わせて読む。
    return ShortcutRows(table, 4 * math.ceil(rules.longest_m(target_m) / float(table.costs.length_m.mean())))


def measure_of_length(costs: RoadCosts, roads: RoadMap, rules: RouteRules, stops: Sequence[int], target_m: float,
                      paths: Sequence[Sequence[int]], workers: int) -> list[MeasuredRoute | None]:
    """`stops`（出発地から終点までの交差点）を順に通るルート`paths`を、目標距離`target_m`に合わせて探す検索（`RouteSearch.routes`）が
    出すルートと同じ物差しで量る。通れない所があるルートはNone。"""
    with ThreadPoolExecutor(workers) as pool:
        table = ShortcutCosts(roads.shortcuts(), costs.unchanging(), pool, workers)
    measurer = RouteMeasurer(costs, roads.shapes, length_rows(table, rules, target_m), rules, target_m=target_m, origin=stops[0], stops=stops[1:])
    return [measurer.measure(path) for path in paths]


class _Measurers:
    """並べて量るための、1つの仕事が1つずつ使う道具。"""

    def __init__(self, measurers: Sequence[RouteMeasurer]):
        self._free: SimpleQueue[RouteMeasurer] = SimpleQueue()
        for measurer in measurers:
            self._free.put(measurer)

    @contextmanager
    def one(self) -> Iterator[RouteMeasurer]:
        measurer = self._free.get()
        try:
            yield measurer
        finally:
            self._free.put(measurer)

    def measured(self, path: Sequence[int] | np.ndarray, spacing_m: float | None = None) -> MeasuredRoute | None:
        with self.one() as measurer:
            return measurer.measure(path) if spacing_m is None else measurer.estimate(path, spacing_m)


@dataclass(eq=False)
class _Line:
    """軽くしているルート1本。"""

    route: MeasuredRoute
    #: 出発地から見た方角（等分した番号）。周回でないものは、どれも0。
    way: int
    #: 次に一番軽い道でつなぐ替え方を見る間隔の番号（`route_rules.py: RouteRules.spacings_m`）。その数と同じなら、見終えた。
    step: int = 0
    #: 一番軽い道でつなぐ替え方を、どれかの間隔で見たか。軽くした元のルートが見た間隔は、数えない。
    looked: bool = False
    #: 道を借りるのを試し終えた、見つけたルートの数。
    borrowed: int = 0
    #: まわりと、そこで調べたこと。もう間隔を細かくしないものは持たない。
    seen: Surroundings | None = None


@dataclass(eq=False)
class _Card:
    """前に出したルート1本。"""

    #: 出した時のルート。
    shown: MeasuredRoute
    #: それと同じルートのうち、一番軽いもの。量った値。
    route: MeasuredRoute
    #: `route`を磨く続き。
    line: _Line


def _firsts(lines: Sequence[_Line]) -> dict[int, _Line]:
    """軽い順の`lines`の、方角ごとの、一番軽いもの。"""
    return {line.way: line for line in reversed(lines)}


class _Lightening:
    """見つけたルートの途中の道を替えて、軽くすることを繰り返す。"""

    def __init__(self, search: RouteSearch, target_m: float, changes: RouteChanges, measurers: _Measurers, picking: Picking,
                 pool: ThreadPoolExecutor):
        self._search, self._rules, self._target_m = search, search.rules, target_m
        self._changes, self._measurers, self._picking, self._pool = changes, measurers, picking, pool
        self._found = set[tuple[int, ...]]()
        #: 見積もった値。違う替え方が同じルートになることが多いので、同じルートは見積もり直さない。通れないものはNone。
        self._estimates: dict[tuple[int, ...], MeasuredRoute | None] = {}
        #: 初めのルートと、元のルートより軽くなったルート。ほかは、続きを作る材料にだけ使う。
        self._shown: dict[tuple[int, ...], MeasuredRoute] = {}
        self._lines: dict[tuple[int, ...], _Line] = {}
        #: 前に出したルート。出した順。
        self._cards: list[_Card] = []
        #: `_shown`のうち、前に出したルートの替わりになるかを見終えた数。
        self._compared = 0
        self._spacings_m = self._rules.spacings_m(target_m)
        #: 間隔の番号ごとの、見たルートの数。最後は、見終えて道を借りるだけのもの。
        self._looks = [0] * (len(self._spacings_m) + 1)
        #: 画面に出すうちの一番軽いルート、見つけたうちの一番軽い単位コスト、そこから`finish_gap`以内のルート。どれも、全部の継ぎ目で量った値で
        #: 決める（`_weigh`）。
        self._lightest: _Line | None = None
        #: 前の検索で見つけた一番軽い単位コスト。続きでも、線と細かく見なくてよい範囲は、これより重くしない。
        self._floor = np.inf if search.untried is None else search.untried.least
        self._least = self._floor
        self._near: set[tuple[int, ...]] = set()
        self._sieve: Sieve | None = None
        self._sieve_line = np.inf

    def run(self, begun: Sequence[np.ndarray], sifted: Callable[[float], Sieve]) -> list[MeasuredRoute]:
        """初めのルート`begun`と、`sifted`（線からふるいを作る）の一覧から始め、画面に出してよいルートを返す。今出すとしたら候補数に入るルートを、1段ずつ
        細かい間隔で替えては、選び直す。

        一番軽いルートが、一番粗い間隔より細かい間隔で一度見て軽くならなければ、終わる。ほかのルートが途中でも、候補数に足りなくても待たない。ほかのルートは、
        一番軽いルートから`finish_gap`以内になるか、同じように見て軽くならなければ、それより細かくは見ない。切り上げるよう伝えられたら、そこまでに見つけたもので終わる。

        前の検索の材料（`RouteSearch.untried`）があれば、`begun`の代わりに、次の順で続ける: 前に出したルートを磨き切る（`_polish`）→ 見つけたが出さなかった
        ルートを見直す → ふるいに残った組を試す。新しいルートの道を借りて、前に出したルートが軽くなれば、それを先に磨き切る。終わりを決める一番軽い
        ルートは、前に出したルートと同じでないもののうちで決める。"""
        if (untried := self._search.untried) is None:
            self._add(begun)
            self._sieve_line = self._line()
            sieve = sifted(self._sieve_line)
        else:
            self._resume(untried)
            self._sieve_line, sieve = untried.line, sifted(untried.line)
            if sieve.signature != untried.signature:
                raise SequelExpiredError
            sieve.left = untried.left.tolist()
        self._sieve, wanted, showable, ended = sieve, set[tuple[int, ...]](), False, False
        while not self._search.stopped():
            # 最後に見つけたルートの道も、終わる前に、前に出したルートへ貸す。
            if self._polish():
                continue
            # それで重さの基準が下がり、新しいルートが1本も合わなくなったら、残りの組から探し直す。
            if ended and (self._lightest is not None or not sieve.left):
                break
            if untried is None or not self._due(wanted):
                self._add(sieve.take(self._search.count, self._line()))
            self._blend()
            due = self._due(wanted)
            if not due:
                ended = self._lightest is not None or not sieve.left
                continue
            self._look(due)
            picked = self._picking.pick(list(self._shown.values()))
            shown = [self._lines[one.route.path] for one in picked if one.counted]
            wanted = {line.route.path for line in shown if self._open(line)}
            ended = self._lightest is not None and not self._open(self._lightest)
            if ended:
                continue
            # もう見直さないと決まったルートは、見直し済みに数える。
            showable = showable or bool(shown) and all(line.step or not self._open(line) for line in shown)
            if showable:
                self._search.showable(len(picked))
        return list(self._shown.values())

    def _resume(self, untried: Untried) -> None:
        """前の検索の材料からルートを加える。"""
        for given in untried.given:
            shown = given.route
            self._found.add(shown.path)
            self._changes.lend(np.array(shown.path, dtype=np.int64))
            self._lines[shown.path] = _Line(shown, self._way(shown), given.step, looked=given.step > 0)
            self._cards.append(_Card(shown, shown, self._lines[shown.path]))
        kept = list(untried.kept)
        for (_, step, looked), route in zip(kept, list(self._pool.map(self._estimate, [path for path, _, _ in kept])), strict=True):
            if route is not None:
                self._keep([route], step=step)
                if route.path in self._lines:
                    self._lines[route.path].looked = looked
        for card, given in zip(self._cards, untried.given, strict=True):
            card.line.borrowed = len(self._found) if given.lent else 0
        # 残っていたルートは、前の検索で、出したルートと比べ終えている。
        self._compared = len(self._shown)
        self._weigh()

    def renewed(self) -> dict[int, MeasuredRoute]:
        """前に出したルートのうち、軽くなったもの（`FoundRoutes.renewed`）。"""
        return {index: card.route for index, card in enumerate(self._cards) if card.route is not card.shown}

    def shown(self) -> list[MeasuredRoute]:
        """前に出したルートの、今の一番軽いもの。出した順。"""
        return [card.route for card in self._cards]

    def _polish(self) -> bool:
        """前に出したルートのうち、まだ軽くなりうるものを、軽い順に1段磨く。どれも磨き終えていればFalse（前に出したルートが無い、最初の検索も）。

        ほかのルートを見ずに、一番粗い間隔から一番細かい間隔まで替え、止まったら、ほかのルートの道を借りる。軽くなったとみなす
        （`RouteRules.lighter`）たびに、一番粗い間隔へ戻る（`_renew`）。"""
        finest = len(self._spacings_m)
        due = [card.line for card in sorted(self._cards, key=lambda card: card.route.unit)
               if card.line.step < finest or card.line.borrowed < len(self._found)][:self._search.workers]
        if not due:
            return False
        alone = [line.step < finest for line in due]
        for line, by_itself, made in zip(due, alone, list(self._pool.map(self._lighter, due, alone, [not one for one in alone])), strict=True):
            if by_itself and not self._search.stopped():
                line.step, line.looked = line.step + 1, True
            self._keep([route for route in made if route.unit < line.route.unit], line)
        self._weigh()
        polishing = [card.line for card in self._cards]
        for line in due:
            if line.step == finest or line not in polishing:
                line.seen = None
        return True

    def _renew(self) -> None:
        """まだ見ていない`_shown`のうち、前に出したルートと同じルートで、軽くなったとみなせるもの（`RouteRules.lighter`）を、その替わりにする。
        ほかの、前に出したルートと同じになるものには替えない。"""
        fresh, self._compared = list(self._shown.values())[self._compared:], len(self._shown)
        if not self._cards:
            return
        shown = [card.shown for card in self._cards]
        for route in sorted(fresh, key=lambda route: route.unit):
            if not self._rules.lighter(route.unit, max(card.route.unit for card in self._cards)) or not self._picking.fresh([route]) or (index := self._picking.most_alike(route, shown)) is None:
                continue
            card = self._cards[index]
            if not self._rules.lighter(route.unit, card.route.unit) or self._picking.goes_back(route) and not self._picking.goes_back(card.shown):
                continue
            for exact in self._picking.exact([route]):
                if self._rules.lighter(exact.unit, card.route.unit):
                    card.route, card.line = exact, self._lines[route.path]
                    card.line.step = 0
                    self._picking.give(index, exact)
                    self._floor = min(self._floor, exact.unit)

    def untried(self, picked: Sequence[PickedRoute]) -> Untried | None:
        """続けて探す材料。`picked`は今回出すルート。試すものが残っていなければNone。"""
        # 切り上げずに、新しいルートが1本も無ければ、全部を試し終えている。
        if self._sieve is None or not picked and not (self._cards and self._search.stopped()):
            return None
        given = (*(Given(card.route, card.line.step, card.line.borrowed == len(self._found)) for card in self._cards),
                 *(Given(one.route) for one in picked))
        out = {one.route.path for one in given}
        kept = tuple((np.array(path, dtype=np.int32), self._lines[path].step, self._lines[path].looked) for path in self._shown if path not in out)
        left = np.array(self._sieve.left, dtype=_LEFT)
        return Untried(self._sieve_line, self._sieve.signature, left, given, kept, self._least)

    def _way(self, route: MeasuredRoute) -> int:
        return route_direction(route.x, route.y, self._search.count) if self._search.loop else 0

    def _line(self) -> float:
        """これより重いルートは出さない単位コスト。"""
        return self._least * (1 + self._rules.margin)

    def _weigh(self) -> None:
        """前に出したルートの替わりと、一番軽いルートと、そこから`finish_gap`以内のルートを決め直す。"""
        self._renew()
        lightest, one_way = self._picking.lightest(list(self._shown.values()))
        if lightest is None:
            self._lightest, self._least = None, min(self._least, self._floor)
            return
        self._lightest, self._least = self._lines[(one_way or lightest).path], min(lightest.unit, self._floor)
        most = self._least * (1 + self._search.finish_gap)
        # 見積もりは量った値と同じか軽いので、見積もりで超えるものは量らなくてよい。
        self._near = {route.path for route in self._picking.exact([line.route for line in self._lines.values() if line.route.unit <= most])
                      if route.unit <= most}

    @staticmethod
    def _settled(line: _Line) -> bool:
        """一番粗い間隔より細かい間隔で見て、軽くならなかったか。"""
        return line.looked and line.step > 1

    def _open(self, line: _Line) -> bool:
        """`line`を、もっと細かい間隔で見るか。"""
        return line.step < len(self._spacings_m) and not self._settled(line) and (line is self._lightest or line.route.path not in self._near)

    def _apart(self) -> list[_Line]:
        """見直すルート: 同じルートを束ねた、一番軽いもの。軽い順。一番軽いものを見直しても線を超えたままの方角は、入れない。
        往復とそうでないものは、束ねない（束ねると、軽いほうだけが残って、出すルートを見直せない）。"""
        lines = sorted(self._lines.values(), key=lambda line: line.route.unit)
        given_up = {key for key, line in _firsts(lines).items() if self._settled(line) and line.route.unit > self._line()}
        together: dict[bool, list[MeasuredRoute]] = {}
        for line in lines:
            if line.way not in given_up:
                together.setdefault(self._picking.goes_back(line.route), []).append(line.route)
        return sorted((self._lines[route.path] for routes in together.values() for route in self._picking.apart(routes)), key=lambda line: line.route.unit)

    def _fits(self, route: MeasuredRoute) -> bool:
        return abs(route.length_m - self._target_m) <= self._target_m * self._rules.margin

    def _due(self, wanted: Collection[tuple[int, ...]]) -> list[_Line]:
        """次に見直すルート。一番軽いものと、方角ごとの一番軽いものと、`wanted`（候補数に入る、完成していないもの）は、全部見る。ほかは、束ねたもの（`_apart`）から、もう見たもの、
        まだ見ていないものの順に、候補数まで取る。細かい間隔ほど時間がかかるので、ほかのものは、1段前の間隔で見た数の半分までしか見ない。

        もう見たものは、軽い順に取る。まだ見ていないものは、方角ごとに1本ずつ取って、足りない分を繰り返し取る。"""
        apart = self._apart()
        waiting, firsts = [line for line in apart if self._open(line)], _firsts(apart).values()
        turns: dict[int, int] = {}
        ranked = []
        for rank, line in enumerate(waiting):
            if not line.step:
                turns[line.way] = turns.get(line.way, -1) + 1
            ranked.append((not line.step, 0 if line.step else turns[line.way], rank, line))
        due = [line for line in self._lines.values() if self._open(line) and (line is self._lightest or line in firsts or line.route.path in wanted)]
        looks, most = list(self._looks), len(due) + self._search.count
        for line in due:
            looks[line.step] += 1
        for *_, line in sorted((one for one in ranked if one[-1] not in due), key=lambda one: one[:3]):
            if len(due) == most:
                break
            if line.step and looks[line.step] >= looks[line.step - 1] // 2:
                continue
            looks[line.step] += 1
            due.append(line)
        return due

    def _look(self, due: Sequence[_Line]) -> None:
        """`due`を1段ずつ替え、できたルートを加える。できたルートは次の間隔から見る。一番細かい間隔で軽くなったら、もう一度その間隔で見る。"""
        for line, made in zip(due, list(self._pool.map(self._lighter, due)), strict=True):
            # 途中で切り上げた間隔は、続きで見直す。
            if not self._search.stopped():
                self._looks[line.step] += 1
                line.step, line.looked = min(line.step + 1, len(self._spacings_m)), True
            self._keep(made, line, min(line.step, len(self._spacings_m) - 1))
        self._weigh()
        for line in self._lines.values():
            if not self._open(line):
                line.seen = None

    def _blend(self) -> None:
        """束ねたルートの代表へ、ほかのルートの道を借りて軽くしたものを加える。次の段で見るのは、軽くなったほう。前に出したルートは、`_polish`が借りる。"""
        polishing = [card.line for card in self._cards]
        lines = [line for line in self._apart() if line.borrowed < len(self._found) and line not in polishing]
        for line, made in zip(lines, list(self._pool.map(lambda line: self._lighter(line, searching=False), lines)), strict=True):
            self._keep(made, line, line.step)
        self._weigh()

    def _lighter(self, line: _Line, searching: bool = True, borrowing: bool = True) -> list[MeasuredRoute]:
        """`line`を、得の大きい順の替え方で替えていったルート。替える道は、`searching`なら地図から探し、`borrowing`なら
        ほかのルートから借りる。軽くなった替え方だけを、重ならない所へ重ねて採る。
        切り上げるよう伝えられたら、そこまでに替えたものを返す。"""
        if self._search.stopped():
            return []
        # 表の行は量る時にも使うので、量る仕事と同じ物を同時に使わない。
        taken = list[Change]()
        with self._measurers.one() as measurer:
            own = self._changes.line(line.route)
            some = [self._changes.borrowed(own, line.borrowed, taken)] if borrowing else []
            if searching and line.step < len(self._spacings_m) and measurer.rows is not None:
                line.seen = line.seen or self._changes.surroundings(line.route)
                some.append(self._changes.through(own, line.route, line.seen, measurer.rows, self._spacings_m[line.step], taken))
        lightest, made = line.route.unit, []
        for change in merge(*some, key=lambda change: -change.gain):
            if self._search.stopped():
                break
            # 並べて取り出した替え方は、ほかを採る前のルートで見たもの。
            if taken and self._changes.comes_back(own, [*taken, change]):
                continue
            path = changed(line.route.path, [*taken, change])
            route = self._estimate(path)
            if route is not None and self._fits(route):
                made.append(route)
                if route.unit < lightest:
                    lightest = route.unit
                    taken.append(change)
        else:
            if borrowing:
                line.borrowed = len(self._found)
        return made

    def _estimate(self, path: np.ndarray) -> MeasuredRoute | None:
        key = tuple(path.tolist())
        if key not in self._estimates:
            route = self._measurers.measured(path, self._rules.away_m)
            # ルートが持つ並びをそのまま鍵にし、同じ並びを二重に持たない。
            self._estimates[key if route is None else route.path] = route
        return self._estimates[key]

    def _add(self, paths: Sequence[np.ndarray]) -> None:
        """道の列`paths`を量って加える。"""
        self._keep([route for route in self._pool.map(self._estimate, paths) if route is not None])
        self._weigh()

    def _keep(self, routes: Sequence[MeasuredRoute], of: _Line | None = None, step: int = 0) -> None:
        """ルートを、`step`番の間隔から見るものとして加える。画面に出してよいのは、替える前の`of`より軽くなったものだけ。長さの合わないものは、道を借りる相手にだけする。"""
        for route in routes:
            fits = self._fits(route)
            if fits and (of is None or route.unit < of.route.unit):
                self._shown[route.path] = route
            if route.path not in self._found:
                self._found.add(route.path)
                self._changes.lend(np.array(route.path, dtype=np.int64))
                if fits:
                    self._lines[route.path] = _Line(route, self._way(route), step)

"""見つけたルートから、出すルートを選んで並べる。

見つけたルートの値は、遠回りを見る所を減らした見積もりで、全部の継ぎ目で量った値と同じか軽い。値は量ると悪くなる一方なので、良い順に取り出し、
先頭だけを量り直して、量った後も先頭ならそれに決める。
"""

from collections.abc import Callable, Iterable, Sequence
from dataclasses import dataclass
from itertools import islice

import numpy as np

from app.domain.route_dots import beside_share, cells_around, share_at_most
from app.domain.route_measure import MeasuredRoute
from app.domain.route_rules import SAME_ROUTE_SHARE, RouteRules


@dataclass(frozen=True)
class PickedRoute:
    route: MeasuredRoute
    #: 付く印（`domain/route.py: RouteCandidate`の`is_…`の欄の名前）。
    marks: frozenset[str]
    #: 候補数のうちの1本か。違えば、印のために加わったもの。
    counted: bool


class Picking:
    """1回の選び。"""

    def __init__(self, rules: RouteRules, count: int, *, target_m: float | None,
                 measure: Callable[[Sequence[MeasuredRoute]], Iterable[MeasuredRoute | None]], at_once: int,
                 given: Sequence[MeasuredRoute] = (), floor: float = np.inf):
        """`measure`は見積もったルートを全部の継ぎ目で量る（`at_once`本ずつ渡す）。`given`は前に出したルート（量った値）で、これと同じルートは、
        それより軽くなければ選ばず、印も付けない（前に出したルートと並べて比べないと決まらない）。`floor`は前に見つけた一番軽い単位コストで、選ぶルートの重さの基準をこれより重くしない。"""
        self._rules, self._count, self._target_m = rules, count, target_m
        self._given, self._floor = list(given), floor
        #: ルートが、前に出したルートのどれかと同じルートで、それより良くないか（`fresh`）。
        self._like_given: dict[tuple[int, ...], bool] = {}
        self._measure, self._at_once = measure, at_once
        #: この割合以上が同じ道なら、同じルートとみなす。距離の指定が無ければ、作るルートが少なく、軽い道は重なるので、全部が同じ道（逆向きを含む）の時だけ。
        self._same_share = 1.0 if target_m is None else SAME_ROUTE_SHARE
        self._exact: dict[tuple[int, ...], MeasuredRoute | None] = {}
        #: 比べ終えた2本が、同じルートか。
        self._same: dict[tuple[tuple[int, ...], tuple[int, ...]], bool] = {}
        #: 比べたルートの、`route_dots.py: cells_around`の値。
        self._cells: dict[tuple[int, ...], tuple[np.ndarray, np.ndarray, int, int, np.ndarray]] = {}

    def give(self, index: int, route: MeasuredRoute) -> None:
        """前に出した`index`番目のルートが、量った値の`route`に替わった。"""
        self._given[index] = route
        self._floor = min(self._floor, route.unit)
        self._like_given.clear()

    def most_alike(self, route: MeasuredRoute, others: Sequence[MeasuredRoute]) -> int | None:
        """`others`のうち、`route`と同じルートで、同じ道が一番多いものの番号。無ければNone。"""
        same = [index for index, other in enumerate(others) if self._same_route(route, other)]
        if len(same) < 2:
            return same[0] if same else None
        return max(same, key=lambda index: beside_share(route.x, route.y, others[index].x, others[index].y, self._rules.same_place_m))

    def pick(self, found: Sequence[MeasuredRoute]) -> list[PickedRoute]:
        """`found`は、長さと通る所の条件を満たすルート。"""
        return self._pick(self.fresh(found), back_and_forth=self.lightest(found)[1] is None)

    def lightest(self, found: Sequence[MeasuredRoute]) -> tuple[MeasuredRoute | None, MeasuredRoute | None]:
        """`found`のうち、新しく出してよい（`fresh`）、量った値の一番軽いルートと、往復でない一番軽いルート（どちらも、重さの条件に合わなければNone）。
        往復のルートは、後のものが無い時だけ出す。"""
        found = self.fresh(found)
        lightest = self._best(found, lambda route: -route.unit, lambda route: np.isfinite(route.unit))
        self._base = min(np.inf if lightest is None else lightest.unit, self._floor)
        if lightest is None or not self._light(lightest):
            return None, None
        return lightest, self._best(found, lambda route: -route.unit, lambda route: self._light(route) and not self.goes_back(route))

    def exact(self, routes: Sequence[MeasuredRoute]) -> list[MeasuredRoute]:
        """`routes`を量った値。"""
        return [route for at in range(len(routes)) if (route := self._measured(routes[at:])) is not None]

    def apart(self, routes: Iterable[MeasuredRoute]) -> list[MeasuredRoute]:
        """良い順の`routes`を、同じルートどうしで束ねた、それぞれの一番良いもの。"""
        kept: list[MeasuredRoute] = []
        for route in routes:
            if not any(self._same_route(route, other) for other in kept):
                kept.append(route)
        return kept

    def fresh(self, found: Sequence[MeasuredRoute]) -> Sequence[MeasuredRoute]:
        """`found`のうち、前に出したルートのどれかと同じルートで、それより良くないものを除いたもの。良いのは、軽くなったとみなせて、往復でないルートを
        往復に替えないもの。"""
        if not self._given:
            return found
        for route in found:
            if route.path not in self._like_given:
                self._like_given[route.path] = any(self._same_route(route, other) and not self._better(route, other) for other in self._given)
        return [route for route in found if not self._like_given[route.path]]

    def _better(self, route: MeasuredRoute, other: MeasuredRoute) -> bool:
        """見積もりは量った値と同じか軽いので、軽くなったとみなせる見込みがある時だけ量る。"""
        return ((self.goes_back(other) or not self.goes_back(route)) and self._rules.lighter(route.unit, other.unit) and (exact := self._measured([route])) is not None
                and self._rules.lighter(exact.unit, other.unit))

    def _same_route(self, one: MeasuredRoute, other: MeasuredRoute) -> bool:
        """どちらに走るかは見ない。"""
        pair = (one.path, other.path) if one.path < other.path else (other.path, one.path)
        if pair not in self._same:
            width = self._rules.same_place_m
            for route in (one, other):
                if route.path not in self._cells:
                    self._cells[route.path] = cells_around(route.x, route.y, width)
            # 升で先に見れば、離れた2本を細かく比べずに済む。
            self._same[pair] = any(share_at_most(self._cells[a.path], self._cells[b.path]) >= self._same_share
                                   and beside_share(a.x, a.y, b.x, b.y, width) >= self._same_share for a, b in ((one, other), (other, one)))
        return self._same[pair]

    def _light(self, route: MeasuredRoute) -> bool:
        return route.unit <= self._base * (1 + self._rules.margin)

    def _pick(self, found: Sequence[MeasuredRoute], *, back_and_forth: bool) -> list[PickedRoute]:
        def usable(route: MeasuredRoute) -> bool:
            return back_and_forth or not self.goes_back(route)

        def light(route: MeasuredRoute) -> bool:
            return self._light(route) and usable(route)

        pool = [route for route in found if light(route)]
        chosen, left = dict[tuple[int, ...], MeasuredRoute](), pool
        while len(chosen) < self._count and (best := self._best(left, lambda route: -route.unit, light)) is not None:
            chosen[best.path] = best
            left = [route for route in left if not self._same_route(route, best)]
        counted, purposes = set(chosen), self._purposes()
        if self._target_m is None:
            # 距離の指定が無ければ、一番速い道や短い道を必ず見つけられるので、選んだどれとも同じルートでなければ足す。
            for value in purposes.values():
                best = self._best(found, value, usable)
                if best is not None and not any(self._same_route(best, route) for route in chosen.values()):
                    chosen[best.path] = best
        # 印は、出すルートの中で一番のものに付ける。
        marks = {name: max(chosen.values(), key=value).path for name, value in purposes.items() if chosen and not self._given}
        return [PickedRoute(route, frozenset(name for name, path in marks.items() if path == route.path), route.path in counted)
                for route in sorted(chosen.values(), key=lambda route: route.unit)]

    def best(self, shown: Sequence[MeasuredRoute]) -> dict[str, int]:
        """印ごとの、`shown`（量った値）のうち一番のものの番号。"""
        return {name: max(range(len(shown)), key=lambda index: value(shown[index])) for name, value in self._purposes().items()}

    def _purposes(self) -> dict[str, Callable[[MeasuredRoute], float]]:
        """印ごとの、大きいほど良い値。"""
        purposes: dict[str, Callable[[MeasuredRoute], float]] = {
            "is_lightest": lambda route: -route.unit, "is_fastest": lambda route: -route.seconds, "is_least_burden": lambda route: -route.burden}
        if (target_m := self._target_m) is None:
            return {**purposes, "is_shortest": lambda route: -route.length_m}
        return {**purposes, "is_closest": lambda route: -abs(route.length_m - target_m)}

    def _best(self, among: Sequence[MeasuredRoute], value: Callable[[MeasuredRoute], float], fits: Callable[[MeasuredRoute], bool]) -> MeasuredRoute | None:
        """`fits`に合うもののうち、`value`が一番大きいルートを量った値。"""
        waiting = {route.path: self._exact.get(route.path, route) for route in among}
        while left := [route for route in waiting.values() if route is not None and fits(route)]:
            left.sort(key=lambda route: (-value(route), route.unit))
            if left[0].path in self._exact:
                return left[0]
            self._measured(left)
            waiting |= {route.path: self._exact.get(route.path, route) for route in left}
        return None

    def _measured(self, routes: Sequence[MeasuredRoute]) -> MeasuredRoute | None:
        """先頭のルートを量った値。まだなら、続くルートのうちまだのものと一緒に量る。"""
        if routes[0].path not in self._exact:
            some = list(islice((route for route in routes if route.path not in self._exact), self._at_once))
            self._exact |= zip((route.path for route in some), self._measure(some), strict=True)
        return self._exact[routes[0].path]

    def goes_back(self, route: MeasuredRoute) -> bool:
        return self._target_m is not None and route.goes_back_and_forth(self._rules.margin)

"""見つけたルートから、どれをどの順で出すか（`domain/route_picking.py`）。値を決めたルートで、出す条件と並びを見る。"""

import numpy as np

from app.domain.route_measure import MeasuredRoute
from app.domain.route_picking import PickedRoute, Picking
from app.domain.route_rules import RouteRules

TARGET_M = 30_000.0


def _route(number: int, unit: float, *, beside: int | None = None, repeated_m: float = 0.0, seconds: float = 6000.0) -> MeasuredRoute:
    """丸い周回。番号ごとに東西へずれ、`beside`があれば、その番号のルートの30m隣を走る。"""
    around = np.linspace(0.0, 2 * np.pi, 751)
    stretch = (number if beside is None else beside) * 3000.0
    x, y = 4775 * np.sin(around) + stretch * (1 - np.cos(around)), 4775 * (1 - np.cos(around)) + (0.0 if beside is None else 30.0)
    return MeasuredRoute((number,), x, y, TARGET_M, unit * TARGET_M, seconds, 100.0 * unit, repeated_m, unit)


def _picked(routes: list[MeasuredRoute]) -> list[PickedRoute]:
    picking = Picking(RouteRules(0.15, 80.0, 0.01), 8, target_m=TARGET_M, measure=lambda some: some, at_once=2)
    return picking.pick(routes)


def _numbers(picked: list[PickedRoute]) -> list[int]:
    return [one.route.path[0] for one in picked]


def test_routes_there_and_back_are_shown_when_every_other_route_is_too_heavy():
    """軽いのは往復だけで、往復でないのは15%を超えて重い。往復を出し、重いものは、一番速くても出さない。"""
    picked = _picked([_route(1, 1.0, repeated_m=9000), _route(2, 1.05, repeated_m=9000), _route(3, 1.3, seconds=5000.0)])

    assert _numbers(picked) == [1, 2]
    assert {"is_lightest", "is_fastest"} <= picked[0].marks


def test_routes_there_and_back_are_hidden_when_another_route_is_light_enough():
    assert _numbers(_picked([_route(1, 1.0, repeated_m=9000), _route(2, 1.1)])) == [2]


def test_a_sequel_shows_only_routes_unlike_those_shown_before_and_weighs_them_against_the_lightest_found_before():
    """続きは前に出したルートを繰り返さず（30m隣を走るものも同じルート）、前の一番軽いルートより15%を超えて重いものも出さない。
    印は前のルートと比べないと決まらないので付けない。"""
    shown = _route(1, 1.0)
    picking = Picking(RouteRules(0.15, 80.0, 0.01), 8, target_m=TARGET_M, measure=lambda some: some, at_once=2, given=[shown], floor=1.0)

    picked = picking.pick([shown, _route(3, 1.05, beside=1), _route(2, 1.1), _route(4, 1.2)])

    assert _numbers(picked) == [2]
    assert picked[0].marks == frozenset()


def test_a_route_shown_before_that_became_lighter_tightens_what_a_sequel_shows():
    """前に出したルートが軽いものに替わると、それと同じルートも、替わりより15%を超えて重いものも出さない。"""
    picking = Picking(RouteRules(0.15, 80.0, 0.01), 8, target_m=TARGET_M, measure=lambda some: some, at_once=2, given=[_route(1, 1.0)], floor=1.0)
    found = [_route(2, 1.05), _route(5, 1.0, beside=4), _route(3, 1.1)]
    assert _numbers(picking.pick(found)) == [5, 2, 3]

    picking.give(0, _route(4, 0.95))

    assert _numbers(picking.pick(found)) == [2]
    # 似ていても、軽くなったとみなせる差（1%）より軽ければ、新しいルートとして出す。
    assert _numbers(picking.pick([*found, _route(7, 0.945, beside=4)])) == [2]
    assert _numbers(picking.pick([*found, _route(6, 0.9, beside=4)])) == [6]


def test_a_lighter_there_and_back_version_of_a_shown_route_is_not_shown():
    picking = Picking(RouteRules(0.15, 80.0, 0.01), 8, target_m=TARGET_M, measure=lambda some: some, at_once=2, given=[_route(1, 1.0)], floor=1.0)
    there_and_back = _route(2, 0.9, beside=1, repeated_m=9000)

    assert picking.pick([there_and_back]) == []
    # 前に出したルートも往復なら、軽いほうを出す。
    picking.give(0, _route(1, 1.0, repeated_m=9000))
    assert _numbers(picking.pick([there_and_back])) == [2]


def test_a_lighter_route_takes_the_place_of_the_shown_route_it_shares_most_roads_with():
    picking = Picking(RouteRules(0.15, 80.0, 0.01), 8, target_m=TARGET_M, measure=lambda some: some, at_once=2)
    one, other = _route(1, 1.0), _route(2, 1.0)
    # 初めの6割は`one`の隣、残りは`other`の隣を走り、どちらとも半分以上が同じになるよう、`other`の側も初めの1割を足した線。
    half = len(one.x) // 2
    mixed = MeasuredRoute((9,), np.concatenate([one.x[:half + 150], other.x[half - 40:]]), np.concatenate([one.y[:half + 150], other.y[half - 40:]]),
                          TARGET_M, 0.9 * TARGET_M, 6000.0, 90.0, 0.0, 0.9)

    assert picking.most_alike(mixed, [other, one]) == 1
    assert picking.most_alike(_route(7, 0.9), [other, one]) is None


def test_the_marks_of_a_sequel_go_to_the_best_of_every_route_on_the_screen():
    picking = Picking(RouteRules(0.15, 80.0, 0.01), 8, target_m=TARGET_M, measure=lambda some: some, at_once=2)
    best = picking.best([_route(1, 1.0, seconds=7000.0), _route(2, 1.1, seconds=5000.0), _route(3, 0.9)])
    assert (best["is_lightest"], best["is_fastest"], best["is_least_burden"]) == (2, 1, 2)

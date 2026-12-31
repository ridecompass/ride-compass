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
    picking = Picking(RouteRules(0.15, 80.0), 8, target_m=TARGET_M, measure=lambda some: some, at_once=2)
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
    picking = Picking(RouteRules(0.15, 80.0), 8, target_m=TARGET_M, measure=lambda some: some, at_once=2, given=[shown], floor=1.0)

    picked = picking.pick([shown, _route(3, 1.05, beside=1), _route(2, 1.1), _route(4, 1.2)])

    assert _numbers(picked) == [2]
    assert picked[0].marks == frozenset()

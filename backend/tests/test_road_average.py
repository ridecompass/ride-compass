"""`batch/road_average.py: averaged_elevations`——道の標高を、道に沿った`GRADE_LENGTH_M`の平均に置き換える計算。

ここで見ないもの:
- 続く先の道をどう選ぶか、置き換えた値を表へ書くこと → `test_derive_elevation.py`
"""

import numpy as np
import pytest

from app.batch.road_average import GRADE_LENGTH_M, averaged_elevations
from tests.profile_fixture import MAX_GRADE

#: 道の点の間隔（m）。
STEP_M = GRADE_LENGTH_M / 4


def average(*roads: list[float | None], beyond: dict[tuple[int, bool], list[tuple[int, bool]]] | None = None) -> list[list[float | None]]:
    """`STEP_M`おきの標高（Noneは値の無い点）の道ごとの、平均に置き換えた標高。`beyond`は（道の番号, 終わりの先か）ごとの、続く先の道と、
    その道を始まりから終わりへ離れていくか。"""
    start = np.r_[0, np.cumsum([len(road) for road in roads])]
    order = [(beyond or {}).get((r, at_end), []) for r in range(len(roads)) for at_end in (False, True)]
    flat = [step for steps in order for step in steps]
    averaged = averaged_elevations(
        start, np.concatenate([np.arange(len(road)) * STEP_M for road in roads]),
        np.array([np.nan if z is None else z for road in roads for z in road], dtype=np.float64),
        np.r_[0, np.cumsum([len(steps) for steps in order])],
        np.array([road for road, _ in flat], dtype=np.int64), np.array([forward for _, forward in flat], dtype=np.bool_), MAX_GRADE)
    return [[None if np.isnan(z) else float(z) for z in averaged[a:b]] for a, b in zip(start, start[1:])]


def test_an_error_at_one_point_makes_no_slope_steeper_than_the_error_over_the_length():
    """1点だけ1m高い平らな道の勾配は、1mを平均の長さで割った値を越えない。"""
    flat = [10.0] * 9
    [averaged] = average([*flat, 11.0, *flat])

    assert np.abs(np.diff(averaged)).max() / STEP_M <= 1.0 / GRADE_LENGTH_M
    assert (averaged[0], averaged[-1]) == (10.0, 10.0)


@pytest.mark.parametrize("points", [2, 3, 30], ids=["2点の短い道", "平均の長さに届かない道", "長い道"])
def test_an_even_slope_is_kept_to_its_ends(points):
    climb = [100.0 + 0.1 * STEP_M * k for k in range(points)]
    assert average(climb) == [pytest.approx(climb)]


def test_a_road_shorter_than_the_length_takes_the_slope_of_the_whole_of_it():
    [averaged] = average([10.0, 12.0, 11.0])
    assert np.diff(averaged) == pytest.approx([0.5, 0.5])


def test_a_road_cut_at_a_junction_reads_the_same_as_the_road_not_cut():
    """続く先の道まで平均を取るので、区間が短く切れていても、向きが逆に描かれていても、1本の道と同じ標高になる。"""
    whole = [10.0, 10.0, 11.0, 10.0, 12.0, 15.0, 15.0, 14.0, 14.0, 16.0, 13.0, 13.0]
    a, b, c = whole[:5], whole[4:6], whole[5:][::-1]
    [expected] = average(whole)

    _, middle, last = average(a, b, c, beyond={
        (1, False): [(0, False)], (1, True): [(2, False)], (2, True): [(1, False), (0, False)]})

    assert middle == pytest.approx(expected[4:6])
    assert last[::-1] == pytest.approx(expected[5:])


def test_a_step_no_road_can_climb_stays_a_step():
    """ありえない段差は、両側の平らな道をならさずに段差のまま残る（区間の中でも、続く先の道でも）。"""
    step = [10.0, 10.0, 10.0, 20.0, 20.0, 20.0]
    assert average(step) == [step]
    assert average(step[:3], step[2:], beyond={(0, True): [(1, True)]})[0] == step[:3]


def test_the_average_does_not_reach_across_a_point_without_a_value():
    left, right = [10.0] * 3, [30.0] * 3
    assert average([*left, None, *right]) == [[*left, None, *right]]
    assert average(left, [10.0, None, 30.0], beyond={(0, True): [(1, True)]})[0] == left

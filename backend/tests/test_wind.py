"""`domain/wind.py`——格子点ごとの時別の予報。

入口は`WeatherForecastSeries`。

ここで見ないもの:
- 予報を引くMSMの格子点の並び（`MsmBlock`） → `test_msm.py`
- 風で増える空気抵抗が走る速さを落とすこと（`drag_increases_m2_s2`） → `test_cycling_speed.py`
- 見込みの時刻の風を区間の費用に入れること → `test_leg_costs.py`
"""

import dataclasses
from datetime import datetime, timedelta

import numpy as np
import pytest

from app.domain.wind import WeatherForecastSeries
from tests.weather_forecast import weather_forecast

# --- 時別の予報 ---

T0 = datetime(2026, 7, 1, 9, 0)


def _series() -> WeatherForecastSeries:
    """格子点2つ・3時刻。風速は「点の番号×100＋時刻の番号」、風向は時刻の番号×10、気温は風速の10分の1。"""
    speed = np.array([[p * 100.0 + t for t in range(3)] for p in range(2)])
    return weather_forecast(T0, speed, direction_deg=[t * 10.0 for t in range(3)], temperature_c=speed / 10.0)


@pytest.mark.parametrize(
    "broken",
    [
        {"times": [T0]},
        {"speed_ms": np.zeros((2, 2))},
        {"direction_deg": np.zeros((1, 3))},
        {"temperature_c": np.zeros((1, 3))},
        {"times": [T0, T0 + timedelta(hours=3), T0 + timedelta(hours=6)]},
    ],
    ids=["時刻が1つ", "風速の形が違う", "風向の形が違う", "気温の形が違う", "1時間刻みでない"],
)
def test_a_series_refuses_values_that_do_not_line_up_with_hourly_times_and_points(broken):
    series = _series()

    with pytest.raises(ValueError):
        dataclasses.replace(series, **broken)


def test_the_nearest_hour_is_read_for_each_point():
    """毎時30分の通過は後の時刻の予報を引く（偶数丸めだと、30分ずつずれた出発が同じ時刻の風になる）。
    系列の範囲の外は端の時刻を引く（探索では値が無いより端の値の方が妥当）。"""
    series = _series()

    index = series.time_index(T0 + timedelta(hours=1), np.array([-0.4, 0.6, 0.0, -0.5, -6.0, 9.0]))
    speed, direction, temperature = series.sample_at(index, np.array([0, 1, 1, 0, 1, 1]))

    assert speed.tolist() == [1.0, 102.0, 101.0, 1.0, 100.0, 102.0]
    assert direction.tolist() == [10.0, 20.0, 10.0, 10.0, 0.0, 20.0]
    assert temperature.tolist() == [0.1, 10.2, 10.1, 0.1, 10.0, 10.2]


@pytest.mark.parametrize(
    ("latest_run_end", "hours", "expected"),
    [(2, 1.4, False), (2, 1.5, True)],
    ids=["終わりの前の時刻まで", "終わりの時刻を引く"],
)
def test_a_ride_reading_hours_after_the_latest_run_is_told(latest_run_end, hours, expected):
    """前に出たrunの風で作ったルートに、但し書きを出す。"""
    series = dataclasses.replace(_series(), latest_run_end=T0 + timedelta(hours=latest_run_end))

    assert series.previous_run_from(T0, hours) == (series.latest_run_end if expected else None)


from datetime import datetime, time, timedelta
from typing import Literal

import numpy as np

from app.domain.geo import LatLon, LatLonPoint, bearing_between, compass_degrees, haversine_distance_km
from app.domain.msm_grid import (
    PRECIPITATION_MM_DECIMALS,
    ForecastTime,
    TEMPERATURE_C_DECIMALS,
    rounded_rows,
)
from app.domain.strict_model import StrictModel

# 天気コードは観測（アメダスと推計気象分布）からだけ導く。数値予報モデル（MSM）の値から天気を計算して出すことは、
# 気象業務法の予報業務の許可の対象と気象庁の公式の説明が書いているため、しない（docs/architecture/data-sources.md
# 「気象業務法の予報業務許可」節）。
#: これ未満（mm/h）は「降っていない」。
PRECIPITATION_MIN_MM = 0.1
_PRECIPITATION_MODERATE_MM = 1.0
_PRECIPITATION_HEAVY_MM = 4.0
_SNOW_MAX_TEMPERATURE_C = 0.0

#: 推計気象分布（天気）の区分。
SuikeiWeather = Literal["clear", "cloudy", "rain", "rain_or_snow", "snow"]


def derive_observed_weather_code(
    precipitation_10min_mm: float | None, suikei: SuikeiWeather | None, temperature_c: float | None
) -> int | None:
    """アメダスの10分間の実測（降水量・気温）と推計気象分布の区分から WMO天気コードを求める。

    降水があれば10分間量を1時間あたりへ直し、気温で雨（61/63/65）と雪（71/73/75）を、1時間あたりの量で
    強さを分ける。降水が無ければ推計の区分で晴れ（0）/くもり（3）に分け、雨・雪の区分もくもりに数える
    ——降っているかは観測所の実測が決め、推計から読むのは降っていないときの空だけ。日照時間は夜は空によらず0になるため
    晴れ・くもりの材料にしない。霧・雷雨はどちらの項目からも判定できないため返さない。降っておらず空も
    分からなければNone。
    """
    hourly_mm = None if precipitation_10min_mm is None else precipitation_10min_mm * 6
    if hourly_mm is not None and hourly_mm >= PRECIPITATION_MIN_MM:
        snow = temperature_c is not None and temperature_c <= _SNOW_MAX_TEMPERATURE_C
        if hourly_mm < _PRECIPITATION_MODERATE_MM:
            return 71 if snow else 61
        if hourly_mm < _PRECIPITATION_HEAVY_MM:
            return 73 if snow else 63
        return 75 if snow else 65
    if suikei is None:
        return None
    return 0 if suikei == "clear" else 3


_DISTANCE_KM_DECIMALS = 1


class GridPointHours(StrictModel):
    """地点に最も近いMSMの格子点の、今日と明日の1時間ごとの値（`GET /api/weather`）。

    値は格子点の値のままで、地点へ補間しない。時刻の配列と値の配列の並びは揃う。
    """

    #: 地点から格子点までの距離[km]。
    distance_km: float
    #: 地点から格子点を見た方位（北=0、東=90）。
    bearing_deg: int
    #: 今の正時から明日の24時までの正時。
    times: list[ForecastTime]
    temperature_c: list[float | None]
    #: その時刻までの1時間の降水量。
    precipitation_mm: list[float | None]
    #: 最新のrunの予報の終わり（`domain/msm_grid.py: MsmGridForecast.latest_run_end`）。
    latest_run_end: ForecastTime


def _rounded(values: np.ndarray, digits: int) -> list[float | None]:
    return rounded_rows(np.asarray(values, dtype=float)[np.newaxis, :], digits)[0]


def grid_point_hours(
    location: LatLon,
    grid_point: LatLonPoint,
    times: list[datetime],
    temperature_c: np.ndarray,
    precipitation_mm: np.ndarray,
    latest_run_end: datetime,
) -> GridPointHours:
    """格子点1つの時系列（値の配列は`times`の並び）から、先頭の時刻の日とその次の日を切り出す（降水量はその時刻までの1時間の量なので、
    次の日の24時も入れる）。"""
    end = datetime.combine(times[0].date() + timedelta(days=2), time.min)
    hours = sum(1 for at in times if at <= end)
    return GridPointHours(
        distance_km=round(haversine_distance_km(location, grid_point), _DISTANCE_KM_DECIMALS),
        bearing_deg=compass_degrees(bearing_between(location, grid_point)),
        times=times[:hours],
        temperature_c=_rounded(temperature_c[:hours], TEMPERATURE_C_DECIMALS),
        precipitation_mm=_rounded(precipitation_mm[:hours], PRECIPITATION_MM_DECIMALS),
        latest_run_end=latest_run_end,
    )

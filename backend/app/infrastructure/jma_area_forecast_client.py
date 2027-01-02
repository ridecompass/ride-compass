"""気象庁の予報のページが読む、地域ごとの予報のJSONのクライアント。取得の失敗と、知らない形・語は投げる。

天気と風は一次細分区域ごとの3時間の時系列、降水確率は府県予報区ごとの予報の中の6時間の時系列から読む。
"""

import re
from datetime import datetime, timedelta

import httpx
from cachetools import TTLCache

from app.domain.geo import SIXTEEN_POINT_LABELS
from app.domain.jma_area_forecast import AreaWeather, ForecastSlot, ForecastWeather, RainChance, wind_hardness
from app.infrastructure.simple_api_client import UnexpectedShapeError, cached_fetch, get_json

JMA_AREA_WEATHER_URL_TEMPLATE = "https://www.jma.go.jp/bosai/jmatile/data/wdist/VPFD/{class10_code}.json"
JMA_FORECAST_URL_TEMPLATE = "https://www.jma.go.jp/bosai/forecast/data/forecast/{office_code}.json"

# 予報は1日3回（5時・11時・17時）に出て、天気が急に変われば出し直される。
_CACHE_TTL_SECONDS = 10 * 60

_SLOT_HOURS = 3
_RAIN_CHANCE_HOURS = 6

#: 風速の段（「6 9」。一番強い段は上の端が`INF`）。
_WIND_RANGE = re.compile(r"(\d+) (\d+|INF)")

#: 自分の予報のファイルを持たず、隣の府県予報区のファイルに入る府県予報区（十勝・奄美）。
_FORECAST_FILE_OFFICE = {"014030": "014100", "460040": "460100"}


def new_area_forecast_cache() -> TTLCache:
    """この2つの取得へ渡すキャッシュ。一次細分区域（約140）と府県予報区（約60）が退避されない大きさで、鮮度はTTLで保つ。"""
    return TTLCache(maxsize=512, ttl=_CACHE_TTL_SECONDS)


def _weather(label: str) -> ForecastWeather:
    if "雨" in label and "雪" in label:
        return "rain_or_snow"
    known: dict[str, ForecastWeather] = {"晴れ": "clear", "くもり": "cloudy", "雨": "rain", "雪": "snow"}
    if label not in known:
        raise UnexpectedShapeError(f"unknown forecast weather: {label!r}")
    return known[label]


def _time(text: str) -> datetime:
    time = datetime.fromisoformat(text)
    if time.tzinfo is None:
        raise UnexpectedShapeError(f"forecast time has no offset: {text!r}")
    return time


def _slot(define: dict, label: str, wind: dict) -> ForecastSlot:
    speeds = _WIND_RANGE.fullmatch(wind["range"])
    if define["duration"] != f"PT{_SLOT_HOURS}H" or speeds is None:
        raise UnexpectedShapeError(f"unexpected forecast slot: {define!r} {wind!r}")
    start, direction = _time(define["dateTime"]), wind["direction"]
    known = direction in SIXTEEN_POINT_LABELS
    lowest, highest = int(speeds[1]), speeds[2]
    return ForecastSlot(
        start=start,
        end=start + timedelta(hours=_SLOT_HOURS),
        weather=_weather(label),
        weather_label=label,
        wind_direction_deg=SIXTEEN_POINT_LABELS.index(direction) * 22.5 if known else None,
        wind_direction_label=direction if known else None,
        max_wind_from_ms=lowest,
        max_wind_to_ms=None if highest == "INF" else int(highest),
        wind_hardness=wind_hardness(lowest),
    )


def _parse_area_weather(payload: dict) -> AreaWeather:
    series = payload["areaTimeSeries"]
    return AreaWeather(
        reported_at=_time(payload["reportDateTime"]),
        slots=[_slot(*entry) for entry in zip(series["timeDefines"], series["weather"], series["wind"], strict=True)],
    )


def _parse_rain_chances(payload: list) -> dict[str, list[RainChance]]:
    """一次細分区域 → 降水確率の並び。過ぎたコマ等の値の無い所は飛ばす。"""
    series = next(
        (entry for entry in payload[0]["timeSeries"] if all("pops" in area for area in entry["areas"])), None
    )
    if series is None:
        raise UnexpectedShapeError("forecast has no series of rain chances")
    starts = [_time(text) for text in series["timeDefines"]]
    return {
        area["area"]["code"]: [
            RainChance(start=start, end=start + timedelta(hours=_RAIN_CHANCE_HOURS), percent=int(percent))
            for start, percent in zip(starts, area["pops"], strict=True) if percent != ""
        ]
        for area in series["areas"]
    }


async def fetch_area_weather(client: httpx.AsyncClient, class10_code: str, cache: TTLCache) -> AreaWeather:
    """一次細分区域の、3時間ごとの天気と風。"""

    async def fetch() -> AreaWeather:
        url = JMA_AREA_WEATHER_URL_TEMPLATE.format(class10_code=class10_code)
        return _parse_area_weather(await get_json(client, url, dict, "area weather is"))

    return await cached_fetch(
        "weather:jma-area-weather", fetch, cache=cache, key=("weather", class10_code), class10_code=class10_code)


async def fetch_rain_chances(
    client: httpx.AsyncClient, office_code: str, class10_code: str, cache: TTLCache
) -> list[RainChance]:
    """府県予報区`office_code`の中の、一次細分区域の降水確率。"""

    office_code = _FORECAST_FILE_OFFICE.get(office_code, office_code)

    async def fetch() -> dict[str, list[RainChance]]:
        url = JMA_FORECAST_URL_TEMPLATE.format(office_code=office_code)
        return _parse_rain_chances(await get_json(client, url, list, "forecast is"))

    chances = await cached_fetch(
        "weather:jma-rain-chances", fetch, cache=cache, key=("rain", office_code), office_code=office_code)
    if class10_code not in chances:
        raise UnexpectedShapeError(f"forecast {office_code} has no area {class10_code}")
    return chances[class10_code]

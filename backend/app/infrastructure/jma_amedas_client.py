"""JMAアメダス観測値API（公式だが非公開のエンドポイント）のクライアント。取得の失敗は投げる。"""

from dataclasses import dataclass
from datetime import datetime

import httpx
from cachetools import TTLCache

from app.domain.geo import SIXTEEN_POINT_LABELS
from app.domain.jma_amedas import WindDirection
from app.domain.time_zone import as_jst
from app.infrastructure.simple_api_client import UnexpectedShapeError, cached_fetch, get_json

AMEDAS_STATION_TABLE_URL = "https://www.jma.go.jp/bosai/amedas/const/amedastable.json"
AMEDAS_LATEST_TIME_URL = "https://www.jma.go.jp/bosai/amedas/data/latest_time.txt"
AMEDAS_OBSERVATION_URL_TEMPLATE = "https://www.jma.go.jp/bosai/amedas/data/map/{timestamp}.json"
#: 観測所1つの10分ごとの値。3時間ごとのファイルに分かれ、`hour`はその始まり。
AMEDAS_STATION_URL_TEMPLATE = "https://www.jma.go.jp/bosai/amedas/data/point/{station_id}/{day}_{hour:02d}.json"

#: 気象庁アメダスの配信間隔（毎正時から10分おき）。
AMEDAS_REFRESH_INTERVAL_MINUTES = 10

# 観測所マスタは行政区画変更等でしか変わらない。最新観測時刻は10分更新の鮮度に合わせる。
_STATION_TABLE_CACHE_TTL_SECONDS = 24 * 60 * 60
_LATEST_TIME_CACHE_TTL_SECONDS = 5 * 60

_STATION_FILE_HOURS = 3


def new_station_table_cache() -> TTLCache:
    """`fetch_station_table`へ渡すキャッシュ。"""
    return TTLCache(maxsize=1, ttl=_STATION_TABLE_CACHE_TTL_SECONDS)


def new_latest_time_cache() -> TTLCache:
    """`fetch_latest_observation_time`へ渡すキャッシュ。"""
    return TTLCache(maxsize=1, ttl=_LATEST_TIME_CACHE_TTL_SECONDS)


def new_max_gust_cache() -> TTLCache:
    """`fetch_max_gust`へ渡すキャッシュ。鍵に観測の時刻が入るので、次の観測が出れば引き直す。"""
    return TTLCache(maxsize=512, ttl=AMEDAS_REFRESH_INTERVAL_MINUTES * 60)


@dataclass(frozen=True)
class AmedasStation:
    name: str
    latitude: float
    longitude: float


@dataclass(frozen=True)
class AmedasReading:
    """1観測所の1時刻ぶんの観測値。センサーを持たない・欠測の項目はNone。"""

    temperature_c: float | None
    humidity_percent: float | None
    wind_speed_ms: float | None
    #: 静穏（方位不定）・欠測ならNone。
    wind_direction: WindDirection | None
    precipitation_10min_mm: float | None
    precipitation_24h_mm: float | None


def _degree_minute(value: list) -> float:
    """気象庁の[度, 分]を10進度にする。"""
    return value[0] + value[1] / 60


def _parse_station_table(payload: dict) -> dict[str, AmedasStation]:
    """観測所id→観測所。名前と座標（[度, 分]）の無い観測所があれば投げる（最寄りにも、画面のヘッダーにも使えない）。"""
    return {
        station_id: AmedasStation(
            name=entry["kjName"], latitude=_degree_minute(entry["lat"]), longitude=_degree_minute(entry["lon"]),
        )
        for station_id, entry in payload.items()
    }


def _first_value(pair: list | None) -> float | None:
    """[値, 品質フラグ]から値を取り出す。品質フラグの意味は判定せず、値の有無だけを見る。"""
    return pair[0] if pair else None


def _wind_direction(code: float | None) -> WindDirection | None:
    """気象庁の風向コード（0=静穏、1〜16=16方位）を、風の来る向きの角度（0=北・時計回り。
    `domain/wind.py: WeatherForecastSeries.direction_deg`と揃える）と呼び名へ。0（静穏、風速がほぼ0で方位不定）・
    欠測はNone。1〜16の範囲外なら投げる（別の方位として出すと、向かい風と追い風を取り違えさせる）。

    角度と呼び名を別々の関数で読まない——どちらも同じ1つのコードの読み替えで、分けると方位の有無の判定と
    16方位の割当が2か所に分かれ、片方だけずれても落ちない。"""
    # 番号は1=北北東からcode*22.5度で時計回りに進み、16=北で一周する。16で割った余りが北を0とした16方位の番号になる。
    if code is None or code == 0:
        return None
    if not 1 <= code <= 16:
        raise UnexpectedShapeError(f"amedas wind direction code is out of range: {code}")
    index = int(code) % 16
    return WindDirection(deg=index * 22.5, label=SIXTEEN_POINT_LABELS[index])


def _parse_reading(raw: dict) -> AmedasReading:
    return AmedasReading(
        temperature_c=_first_value(raw.get("temp")),
        humidity_percent=_first_value(raw.get("humidity")),
        wind_speed_ms=_first_value(raw.get("wind")),
        wind_direction=_wind_direction(_first_value(raw.get("windDirection"))),
        precipitation_10min_mm=_first_value(raw.get("precipitation10m")),
        precipitation_24h_mm=_first_value(raw.get("precipitation24h")),
    )


async def fetch_station_table(client: httpx.AsyncClient, cache: TTLCache) -> dict[str, AmedasStation]:
    """観測所マスタ（観測所id → 観測所）を取得する。"""

    async def fetch() -> dict[str, AmedasStation]:
        payload = await get_json(client, AMEDAS_STATION_TABLE_URL, dict, "station table is")
        return _parse_station_table(payload)

    return await cached_fetch("weather:jma-amedas-stations", fetch, cache=cache)


async def fetch_latest_observation_time(client: httpx.AsyncClient, cache: TTLCache) -> datetime:
    """最新の観測時刻を返す。応答はISO時刻文字列1個だけのプレーンテキスト（JSONではない）。"""

    async def fetch() -> datetime:
        response = await client.get(AMEDAS_LATEST_TIME_URL)
        response.raise_for_status()
        latest = response.text.strip()
        try:
            observed_at = datetime.fromisoformat(latest)
        except ValueError as exc:
            raise UnexpectedShapeError(f"latest observation time is not ISO: {latest!r}") from exc
        if observed_at.tzinfo is None:
            raise UnexpectedShapeError(f"latest observation time has no offset: {latest!r}")
        return observed_at

    # 応答はプレーンテキストで`.json()`を呼ばず、読めない時刻は`UnexpectedShapeError`へ直すため、
    # ほかにValueErrorの発生源が無い。
    return await cached_fetch("weather:jma-amedas-latest-time", fetch, cache=cache)


async def fetch_observation_map(
    client: httpx.AsyncClient, observed_at: datetime
) -> dict[str, AmedasReading]:
    """指定時刻の全観測所ぶんの観測値（観測所id → 観測値）を取得する。"""
    timestamp = as_jst(observed_at).strftime("%Y%m%d%H%M%S")

    async def fetch() -> dict[str, AmedasReading]:
        payload = await get_json(
            client,
            AMEDAS_OBSERVATION_URL_TEMPLATE.format(timestamp=timestamp),
            dict,
            "observation map is",
        )
        return {station_id: _parse_reading(raw) for station_id, raw in payload.items()}

    return await cached_fetch("weather:jma-amedas-observation", fetch, timestamp=timestamp)


async def fetch_max_gust(
    client: httpx.AsyncClient, station_id: str, observed_at: datetime, cache: TTLCache
) -> float | None:
    """観測所の、`observed_at`の日の始まりからその時刻までの最大瞬間風速（m/s）。測っていない・欠測ならNone。

    気象庁の記録は、0時0分には前の日の最大を載せ、0時10分からその日の最大になる。0時0分は、まだその日の値が無いのでNone。
    """
    time = as_jst(observed_at)
    if (time.hour, time.minute) == (0, 0):
        return None

    async def fetch() -> float | None:
        url = AMEDAS_STATION_URL_TEMPLATE.format(
            station_id=station_id, day=time.strftime("%Y%m%d"), hour=time.hour // _STATION_FILE_HOURS * _STATION_FILE_HOURS)
        payload = await get_json(client, url, dict, "station observations are")
        return _first_value(payload[time.strftime("%Y%m%d%H%M%S")].get("gust"))

    return await cached_fetch(
        "weather:jma-amedas-gust", fetch, cache=cache, key=(station_id, observed_at), station_id=station_id)

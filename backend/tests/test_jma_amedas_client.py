"""`infrastructure/jma_amedas_client.py`——気象庁アメダスの観測所マスタ・最新時刻・観測値の取得と、応答の形の解き方。

入口は`fetch_station_table`・`fetch_latest_observation_time`・`fetch_observation_map`・`fetch_max_gust`の4つで、気象庁の代役（respx）へ
本物の`httpx.AsyncClient`を向けて呼ぶ。見るのは、返る値（`AmedasStation`・`AmedasReading`（風向コードの読み替えを含む）・時刻）と、取得に失敗したときの
None、最新時刻をキャッシュ中に引き直さないこと。

ここで見ないもの:
- キャッシュの骨格（キャッシュ中は上流を引き直さない・失敗をキャッシュしない・ログの`fields`）→ `test_simple_api_client.py`。
  観測所マスタを引き直さないことは、リクエストの経路から`test_jma_amedas_service.py`が見る
- 観測値をRedisへ置く・最寄りの観測所を選ぶ・雨の履歴 → `test_jma_amedas_service.py`
- 体感温度 → `test_jma_amedas.py`
- 16方位の呼び名の並び（`domain/geo.py: SIXTEEN_POINT_LABELS`） → 1つおきの8方位は`test_geo.py`、重ならないことは宣言の読み込みの時点の検査
"""

from datetime import datetime, timedelta, timezone

import pytest
import respx

from app.domain.jma_amedas import WindDirection
from app.infrastructure import jma_amedas_client
from app.infrastructure.jma_amedas_client import new_latest_time_cache, new_max_gust_cache, new_station_table_cache
from tests.fake_http import answering, client_for


# --- 観測所マスタ ---


async def test_station_table_reads_the_name_and_degree_minute_coordinates():
    client = answering(
        json={"44132": {"kjName": "東京", "knName": "トウキョウ", "enName": "Tokyo", "lat": [35, 41.5], "lon": [139, 45.0], "alt": 25}}
    )

    stations = await jma_amedas_client.fetch_station_table(client, new_station_table_cache())

    assert stations == {
        "44132": jma_amedas_client.AmedasStation(name="東京", latitude=35 + 41.5 / 60, longitude=139.75)
    }

# --- 最新の観測時刻 ---


async def test_latest_time_is_the_offset_aware_time_in_the_plain_text():
    client = answering(text="2026-08-29T17:00:00+09:00\n")

    observed_at = await jma_amedas_client.fetch_latest_observation_time(client, new_latest_time_cache())

    assert observed_at == datetime(2026, 8, 29, 8, 0, tzinfo=timezone.utc)
    assert observed_at.utcoffset() == timedelta(hours=9)


async def test_latest_time_is_fetched_once_while_cached():
    router = respx.Router()
    route = router.get(jma_amedas_client.AMEDAS_LATEST_TIME_URL).respond(text="2026-08-29T17:00:00+09:00")
    client = client_for(router)

    cache = new_latest_time_cache()

    await jma_amedas_client.fetch_latest_observation_time(client, cache)
    await jma_amedas_client.fetch_latest_observation_time(client, cache)

    assert route.call_count == 1

# --- 観測値 ---

_FULL_READING = {
    "temp": [21.3, 0],
    "humidity": [68, 0],
    "wind": [3.2, 0],
    "windDirection": [8, 0],
    "precipitation10m": [0.5, 0],
    "sun10m": [4, 0],
    "precipitation1h": [2.0, 0],
    "precipitation24h": [12.5, 0],
}


async def test_observation_map_is_requested_by_the_jst_time():
    """URLの時刻はJSTの`YYYYMMDDHHMMSS`。UTCで渡しても同じ観測を引く。"""
    router = respx.Router()
    url = jma_amedas_client.AMEDAS_OBSERVATION_URL_TEMPLATE.format(timestamp="20260829170000")
    router.get(url).respond(json={"44132": _FULL_READING})

    readings = await jma_amedas_client.fetch_observation_map(
        client_for(router), datetime(2026, 8, 29, 8, 0, tzinfo=timezone.utc)
    )

    assert readings == {
        "44132": jma_amedas_client.AmedasReading(
            temperature_c=21.3,
            humidity_percent=68,
            wind_speed_ms=3.2,
            wind_direction=WindDirection(deg=180.0, label="南"),
            precipitation_10min_mm=0.5,
            precipitation_24h_mm=12.5,
        )
    }


async def _wind_direction(code) -> WindDirection | None:
    client = answering(json={"44132": {"windDirection": [code, 0]}})
    readings = await jma_amedas_client.fetch_observation_map(client, datetime(2026, 8, 29, 8, 0, tzinfo=timezone.utc))
    assert readings is not None
    return readings["44132"].wind_direction


@pytest.mark.parametrize("code", [None, 0])
async def test_calm_and_missing_codes_have_no_direction(code):
    """0は静穏（方位不定）。"""
    assert await _wind_direction(code) is None


async def test_the_sixteen_codes_go_round_clockwise_in_equal_steps():
    degrees = [(await _wind_direction(code)).deg for code in range(1, 17)]  # type: ignore[union-attr]
    steps = [(later - earlier) % 360 for earlier, later in zip(degrees, degrees[1:] + degrees[:1], strict=True)]
    assert steps == [22.5] * 16


# --- 最大瞬間風速 ---


@pytest.mark.parametrize(("entry", "gust"), [({"wind": [3.9, 0], "gust": [8.9, 0]}, 8.9), ({"wind": [3.9, 0]}, None)])
async def test_the_gust_is_read_from_the_stations_file_that_holds_the_time(entry, gust):
    """観測所ごとの値は、JSTの3時間ごとのファイルに10分おきに並ぶ。風を測らない観測所は欄を持たない。"""
    router = respx.Router()
    url = jma_amedas_client.AMEDAS_STATION_URL_TEMPLATE.format(station_id="44132", day="20260829", hour=15)
    router.get(url).respond(json={"20260829165000": {"gust": [20.0, 0]}, "20260829170000": entry})

    observed_at = datetime(2026, 8, 29, 8, 0, tzinfo=timezone.utc)

    assert await jma_amedas_client.fetch_max_gust(client_for(router), "44132", observed_at, new_max_gust_cache()) == gust


async def test_at_midnight_the_gust_of_the_day_before_is_not_read_as_todays():
    midnight = datetime(2026, 8, 28, 15, 0, tzinfo=timezone.utc)

    assert await jma_amedas_client.fetch_max_gust(client_for(respx.Router()), "44132", midnight, new_max_gust_cache()) is None

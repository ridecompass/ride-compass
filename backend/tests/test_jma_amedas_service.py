"""jma_amedas_service.pyのテスト。

差し替えるのはプロセス境界だけ——気象庁への取得は応答の形のままURLごとに返すrespxの経路
（アメダスのJSONと推計気象分布の時刻一覧・タイルのPNG）、Redisはfakeredis（`fake_redis`）。
応答の形を解くクライアントは本物を通す。

JMAの観測値エンドポイントは1地点だけを絞り込めず全国分を1レスポンスで返すため、取得は
`refresh_all_stations`（main.pyの定期バッチが呼ぶ）が一括で担い、`get_nearest_observation`
（リクエスト経路）はRedis読み取り専用である。推計気象分布の色を取って区分へ読み替えるクライアントと、
観測値と雨の履歴の置き場は、自分のテストを持たないのでここで入口から通す。

ここで見ないもの:
- 実測と空から天気コードを導く規則 → `test_weather_domain.py`
- 風向コード・体感温度 → `test_jma_amedas.py`
- 気象庁の応答を解くこと → `test_jma_amedas_client.py`
"""

from datetime import datetime, timedelta

import httpx
import pytest

from app.infrastructure.jma_amedas_store import AmedasUnavailableError
import respx
from PIL import Image

from app.domain.jma_amedas import apparent_temperature_from_amedas
from app.domain.route import Coordinates
from app.infrastructure import jma_amedas_client, jma_tile_client
from app.infrastructure.jma_amedas_client import new_latest_time_cache, new_max_gust_cache, new_station_table_cache
from app.infrastructure.jma_tile_client import JmaTileClient, JmaTileSharedState
from app.services.jma_amedas_service import JmaAmedasService
from app.services.nearest_point_areas import new_cells_cache
from tests.area_shapes import holds
from tests.fake_http import client_for
from tests.tile_images import encode

POINT = Coordinates(latitude=35.68, longitude=139.76)
LATEST_TIME = "2026-08-29T12:00:00+09:00"
GUST_URL = jma_amedas_client.AMEDAS_STATION_URL_TEMPLATE.format(station_id="44132", day="20260829", hour=12)

STATIONS = {
    "44132": {"lat": [35, 41.4], "lon": [139, 45.6], "kjName": "東京"},
    "99999": {"lat": [0, 0], "lon": [0, 0], "kjName": "遠い場所"},
}

OBSERVATION_MAP = {
    "44132": {
        "temp": [26.5, 0],
        "humidity": [70, 0],
        "wind": [3.5, 0],
        "windDirection": [8, 0],
        "precipitation10m": [0.0, 0],
        "precipitation24h": [2.5, 0],
    },
    "99999": {
        "temp": [10.0, 0],
        "wind": [1.0, 0],
        "windDirection": [1, 0],
        "precipitation10m": [0.0, 0],
    },
}


# 推計気象分布（天気）のタイルのパレットの色。
NO_DATA = (90, 90, 90, 255)
CLEAR = (255, 170, 0, 255)
CLOUDY = (170, 170, 170, 255)
RAIN = (0, 65, 255, 255)
RAIN_OR_SNOW = (185, 235, 255, 255)
SNOW = (242, 242, 255, 255)
SUIKEI_ROOT = f"{jma_tile_client.UPSTREAM_HOST}/bosai/jmatile/data/suikeikishou"
SUIKEI_LATEST = "20260829030000"
SUIKEI_TARGET_TIMES = [
    {"basetime": SUIKEI_LATEST, "validtime": SUIKEI_LATEST, "elements": ["temp", "wthr", "suns1h"]},
    {"basetime": "20260829020000", "validtime": "20260829020000", "elements": ["temp", "wthr", "suns1h"]},
]
# `POINT`を含む天気のタイル（パスのズーム10。512画素のタイルを1辺512枚で数える）と、その中の画素の列・行。
# 気象庁の公式の画面が東京付近で取りに行くタイルと同じ座標。
POINT_TILE = (454, 201)
POINT_PIXEL = (394, 315)


def suikei_tile(color_at_point, elsewhere=CLOUDY) -> bytes:
    """`POINT`の画素だけを`color_at_point`で、ほかを`elsewhere`で塗った、配信元と同じパレットのPNG。"""
    image = Image.new("RGBA", (512, 512), elsewhere)
    image.putpixel(POINT_PIXEL, color_at_point)
    return encode(image.convert("P"))


def _router(
    *,
    observation_map=lambda timestamp: OBSERVATION_MAP,
    gust=httpx.Response(200, json={"20260829120000": {"gust": [12.3, 0]}}),
    suikei=suikei_tile(CLOUDY),
):
    """気象庁アメダスと推計気象分布の代役。観測値は要求された時刻（URLの`YYYYMMDDHHMMSS`）ごとに
    `observation_map`が、最寄りの観測所の最大瞬間風速は`gust`が返す。推計気象分布のタイルは、最新の時刻の
    `POINT`を含むタイルだけを`suikei`（PNG）で返す。"""
    prefix, suffix = jma_amedas_client.AMEDAS_OBSERVATION_URL_TEMPLATE.split("{timestamp}")

    def observation(request):
        return httpx.Response(200, json=observation_map(str(request.url).removeprefix(prefix).removesuffix(suffix)))

    upstream = respx.Router()
    upstream.get(jma_amedas_client.AMEDAS_STATION_TABLE_URL).respond(json=STATIONS)
    upstream.get(jma_amedas_client.AMEDAS_LATEST_TIME_URL).respond(text=LATEST_TIME)
    upstream.get(url__startswith=prefix).mock(side_effect=observation)
    upstream.get(GUST_URL).mock(return_value=gust)
    upstream.get(f"{SUIKEI_ROOT}/targetTimes.json").respond(json=SUIKEI_TARGET_TIMES)
    tile = upstream.get(f"{SUIKEI_ROOT}/{SUIKEI_LATEST}/none/{SUIKEI_LATEST}/surf/wthr/10/{POINT_TILE[0]}/{POINT_TILE[1]}.png")
    tile.respond(content=suikei, headers={"content-type": "image/png"})
    return upstream


def _upstream(**answers):
    return client_for(_router(**answers))


def _service(http_client: httpx.AsyncClient) -> JmaAmedasService:
    """取得のキャッシュ（観測所マスタ・最新時刻・推計気象分布の時刻一覧）は、組み立てるたびに空から始まる。"""
    return JmaAmedasService(
        http_client,
        JmaTileClient(http_client, JmaTileSharedState()),
        station_table_cache=new_station_table_cache(),
        latest_time_cache=new_latest_time_cache(),
        max_gust_cache=new_max_gust_cache(),
        cells_cache=new_cells_cache(),
    )


#: 観測値と雨の履歴はRedisに置くので、どのテストも空のRedisから始める。
pytestmark = pytest.mark.usefixtures("fake_redis")


async def test_get_nearest_observation_reads_from_redis_without_fetching():
    upstream = _router()
    service = _service(client_for(upstream))
    # バッチ（定期実行想定）が先に全国分をキャッシュ済みという前提を再現する。
    await service.refresh_all_stations()
    upstream.reset()

    result = await service.get_nearest_observation(POINT)

    # 観測所マスタはクライアントのキャッシュから引き、全国分の観測値は気象庁へ取りに行かない（取りに行くのは推計気象分布と、最寄りの観測所の最大瞬間風速だけ）。
    assert upstream.calls
    assert all(str(call.request.url).startswith((SUIKEI_ROOT, GUST_URL)) for call in upstream.calls)
    assert result is not None
    # 観測所名と観測の時刻は、バッチが取った観測所の表と最新の観測時刻のもの。
    assert result.station_name == "東京"
    assert result.observed_at == datetime.fromisoformat(LATEST_TIME)
    assert result.temperature_c == 26.5
    assert result.apparent_temperature_c == apparent_temperature_from_amedas(26.5, 70, 3.5)
    assert result.wind_speed_ms == 3.5
    assert result.wind_direction is not None and result.wind_direction.label == "南"
    assert (result.precipitation_10min_mm, result.precipitation_24h_mm, result.max_gust_ms) == (0.0, 2.5, 12.3)
    # 日の出・日没はRedisには無く、クエリ地点に対してその場で計算される。
    assert result.twilight is not None and result.tomorrow_twilight is not None
    assert datetime.fromisoformat(result.tomorrow_twilight.sunrise).date() == datetime.fromisoformat(result.twilight.sunrise).date() + timedelta(days=1)
    # 同じ観測所の観測が当たる範囲（東京が最寄りである範囲）は、地点と東京を含み、遠い観測所を含まない。
    assert holds(result.valid_area, POINT)
    assert holds(result.valid_area, Coordinates(latitude=35 + 41.4 / 60, longitude=139 + 45.6 / 60))
    assert not holds(result.valid_area, Coordinates(latitude=0.0, longitude=0.0))


async def _nearest(**answers):
    service = _service(_upstream(**answers))
    await service.refresh_all_stations()
    return await service.get_nearest_observation(POINT)


def _raining(precipitation_10min_mm):
    return lambda timestamp: {
        **OBSERVATION_MAP,
        "44132": {**OBSERVATION_MAP["44132"], "precipitation10m": [precipitation_10min_mm, 0]},
    }


@pytest.mark.parametrize(
    ("precipitation_10min_mm", "color_at_point", "expected"),
    [
        (0.0, CLEAR, 0),  # 地点の周りはくもりで塗ってある
        (0.0, CLOUDY, 3),
        (0.0, RAIN, 3),  # 雨・雨または雪・雪の区分は、観測所が降っていなければくもりに数える
        (0.0, RAIN_OR_SNOW, 3),
        (0.0, SNOW, 3),
        (0.0, NO_DATA, None),
        (0.2, CLEAR, 63),  # 降っているかは観測所の実測が決める（10分0.2mm＝1時間1.2mm相当）
    ],
)
async def test_weather_code_takes_rain_from_the_station_and_the_sky_from_the_point(
    precipitation_10min_mm, color_at_point, expected
):
    result = await _nearest(observation_map=_raining(precipitation_10min_mm), suikei=suikei_tile(color_at_point))

    assert result is not None
    assert result.weather_code == expected


async def test_an_unreadable_gust_is_missing_without_losing_the_observation():
    """観測の時刻の値がまだ並んでいないファイル。添える値が読めないだけで、気温や風まで出せなくならない。"""
    result = await _nearest(gust=httpx.Response(200, json={"20260829115000": {"gust": [12.3, 0]}}))

    assert (result.max_gust_ms, result.wind_speed_ms) == (None, 3.5)


async def test_get_nearest_observation_says_why_when_not_yet_cached():
    service = _service(_upstream())

    # refresh_all_stationsを呼んでいない（＝定期バッチがまだ一度も成功していない）状態。
    with pytest.raises(AmedasUnavailableError, match="まだ取り込まれていない"):
        await service.get_nearest_observation(POINT)

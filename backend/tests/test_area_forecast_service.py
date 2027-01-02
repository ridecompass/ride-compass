"""`services/area_forecast_service.py`——地点が入る地域の、気象庁の予報と注意報級の時間帯。

気象庁の応答は実物の形のまま上流の代役から返し、解くクライアント・区域の境界・domainの判定は本物を通す（予報のクライアントは自分の
テストを持たない）。

ここで見ないもの:
- 区域の段の並びを選ぶ・注意報級の判定 → `test_jma_warning_timeline_domain.py`
- 地点から区域を引くこと → `test_jma_area_boundaries.py`
- 失敗を投げたときに口が返す状態 → `test_weather_route.py`
"""

from datetime import datetime, timedelta

import pytest

from app.domain.time_zone import JST
from app.infrastructure.jma_area_forecast_client import (
    JMA_AREA_WEATHER_URL_TEMPLATE,
    JMA_FORECAST_URL_TEMPLATE,
    new_area_forecast_cache,
)
from app.infrastructure.jma_warning_client import new_area_data_cache
from app.infrastructure.jma_warning_timeline_client import new_timeline_cache
from app.infrastructure.simple_api_client import UnexpectedShapeError
from app.services.area_forecast_service import AdvisorySpan, AreaForecastService
from tests.area_shapes import holds
from tests.fake_http import client_for
from tests.jma_area_fixtures import (
    CHIYODA_POINT,
    CLASS10_CODE,
    OFFICE_CODE,
    OFFSHORE_POINT,
    TIMELINE_DOCUMENT,
    area_lookup_upstream,
)

START = datetime(2026, 10, 21, 18, 0, tzinfo=JST)


def _after(hours: int) -> datetime:
    return START + timedelta(hours=hours)


def _area_weather(*slots):
    """3時間ごとの（天気の語・風向の語・風速の段）の並びの応答。"""
    return {
        "reportDateTime": "2026-10-21T17:00:00+09:00",
        "areaTimeSeries": {
            "timeDefines": [{"dateTime": _after(3 * index).isoformat(), "duration": "PT3H"} for index in range(len(slots))],
            "weather": [weather for weather, _, _ in slots],
            "wind": [{"direction": direction, "speed": 2, "range": speeds} for _, direction, speeds in slots],
        },
        "pointTimeSeries": {},
    }


def _forecast(pops, area_code):
    """府県予報区の予報。降水確率は天気の並びの次に来る。"""
    area = {"name": "東京地方", "code": area_code}
    return [{
        "timeSeries": [
            {"timeDefines": [START.isoformat()], "areas": [{"area": area, "weathers": ["晴れ"]}]},
            {"timeDefines": [_after(6 * index).isoformat() for index in range(len(pops))], "areas": [{"area": area, "pops": pops}]},
        ],
    }, {"timeSeries": []}]


async def _forecast_at(boundary_path, point, *slots, pops=(), rain_area=CLASS10_CODE):
    upstream = area_lookup_upstream(boundary_path, timeline_document=TIMELINE_DOCUMENT)
    upstream.get(JMA_AREA_WEATHER_URL_TEMPLATE.format(class10_code=CLASS10_CODE)).respond(json=_area_weather(*slots))
    upstream.get(JMA_FORECAST_URL_TEMPLATE.format(office_code=OFFICE_CODE)).respond(json=_forecast(list(pops), rain_area))
    service = AreaForecastService(
        client_for(upstream), area_data_cache=new_area_data_cache(), timeline_cache=new_timeline_cache(),
        forecast_cache=new_area_forecast_cache(),
    )
    return (await service.get_forecast(point)).forecast


async def test_the_forecast_keeps_the_agencys_slots_and_words(boundary_path):
    """天気と風は3時間、降水確率は6時間の、気象庁の区切りのまま返る。過ぎた降水確率（空の文字列）は並ばない。"""
    forecast = await _forecast_at(
        boundary_path, CHIYODA_POINT, ("晴れ", "南西", "6 9"), ("くもり", "北", "10 14"), pops=["", "60"])

    assert forecast is not None
    assert forecast.reported_at == datetime(2026, 10, 21, 17, 0, tzinfo=JST)
    assert [slot.model_dump() for slot in forecast.slots] == [
        {
            "start": _after(0), "end": _after(3), "weather": "clear", "weather_label": "晴れ", "wind_direction_deg": 225.0,
            "wind_direction_label": "南西", "max_wind_from_ms": 6, "max_wind_to_ms": 9, "wind_hardness": "hard",
        },
        {
            "start": _after(3), "end": _after(6), "weather": "cloudy", "weather_label": "くもり", "wind_direction_deg": 0.0,
            "wind_direction_label": "北", "max_wind_from_ms": 10, "max_wind_to_ms": 14, "wind_hardness": "severe",
        },
    ]
    assert [chance.model_dump() for chance in forecast.rain_chances] == [{"start": _after(6), "end": _after(12), "percent": 60}]
    assert holds(forecast.valid_area, CHIYODA_POINT)


@pytest.mark.parametrize(
    ("weather", "speeds", "expected"),
    [
        ("雨", "0 2", ("rain", 0, 2, "none")),
        ("雪", "3 5", ("snow", 3, 5, "none")),
        ("雨または雪", "20 INF", ("rain_or_snow", 20, None, "severe")),
    ],
)
async def test_each_word_of_weather_and_wind_is_read(boundary_path, weather, speeds, expected):
    forecast = await _forecast_at(boundary_path, CHIYODA_POINT, (weather, "南", speeds))

    assert forecast is not None
    [slot] = forecast.slots
    assert (slot.weather, slot.max_wind_from_ms, slot.max_wind_to_ms, slot.wind_hardness) == expected


@pytest.mark.parametrize("slot", [("霧", "南", "3 5"), ("晴れ", "南", "強い")])
async def test_an_unknown_word_fails_instead_of_showing_another_weather(boundary_path, slot):
    with pytest.raises(UnexpectedShapeError):
        await _forecast_at(boundary_path, CHIYODA_POINT, slot)


async def test_a_forecast_without_the_points_area_fails_instead_of_having_no_rain(boundary_path):
    with pytest.raises(UnexpectedShapeError):
        await _forecast_at(boundary_path, CHIYODA_POINT, ("晴れ", "南", "3 5"), rain_area="999999")


async def test_consecutive_advisory_slots_become_one_span(boundary_path):
    forecast = await _forecast_at(boundary_path, CHIYODA_POINT, ("晴れ", "南", "3 5"))

    assert forecast is not None
    assert AdvisorySpan(label="強風（注意報級）", start=_after(0), end=_after(6)) in forecast.advisories


async def test_a_point_in_no_area_has_no_forecast(boundary_path):
    assert await _forecast_at(boundary_path, OFFSHORE_POINT) is None

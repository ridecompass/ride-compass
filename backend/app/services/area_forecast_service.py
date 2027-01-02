"""地点が入る地域の、気象庁の予報（天気・風・降水確率）と注意報級の時間帯をまとめて返すサービス。"""

import asyncio
from datetime import datetime
from itertools import groupby

import httpx
from cachetools import TTLCache

from app.domain.jma_area_forecast import ForecastSlot, RainChance
from app.domain.jma_warning_timeline import TIMELINE_KINDS, TimelineKind, WarningTimeline
from app.domain.route import Coordinates
from app.domain.strict_model import StrictModel
from app.domain.valid_area import ValidArea
from app.infrastructure.jma_area_boundaries import OutsideAreas, resolve_point_area
from app.infrastructure.jma_area_forecast_client import fetch_area_weather, fetch_rain_chances
from app.infrastructure.jma_warning_timeline_client import fetch_warning_timeline
from app.services.nearest_point_areas import class20_area


class AdvisorySpan(StrictModel):
    """注意報級以上のコマが続く間。"""

    label: str
    start: datetime
    end: datetime


class AreaForecast(StrictModel):
    reported_at: datetime
    slots: list[ForecastSlot]
    rain_chances: list[RainChance]
    advisories: list[AdvisorySpan]
    #: 同じ予報が当たる範囲（地点を含む区域）。地点を含まないならNone。
    valid_area: ValidArea | None


class PointAreaForecast(StrictModel):
    #: どの地域にも入らない地点（遠い海上）はNone。
    forecast: AreaForecast | None


class AreaForecastService:
    def __init__(
        self, http_client: httpx.AsyncClient, *, area_data_cache: TTLCache, timeline_cache: TTLCache, forecast_cache: TTLCache
    ):
        self._http_client = http_client
        self._area_data_cache = area_data_cache
        self._timeline_cache = timeline_cache
        self._forecast_cache = forecast_cache

    async def get_forecast(self, point: Coordinates) -> PointAreaForecast:
        """地点が入る地域の予報。区域を引けない・どれか1つでも取れないときは投げる（欠けた項目を「無い」と読ませない）。"""
        area = await resolve_point_area(self._http_client, self._area_data_cache, point.latitude, point.longitude)
        if isinstance(area, OutsideAreas):
            return PointAreaForecast(forecast=None)
        weather, rain_chances, timeline = await asyncio.gather(
            fetch_area_weather(self._http_client, area.class10_code, self._forecast_cache),
            fetch_rain_chances(self._http_client, area.office_code, self._forecast_cache),
            fetch_warning_timeline(self._http_client, area.office_code, self._timeline_cache),
        )
        return PointAreaForecast(forecast=AreaForecast(
            reported_at=weather.reported_at,
            slots=weather.slots,
            rain_chances=rain_chances[area.class10_code],
            advisories=_advisory_spans(timeline, area.class20_code, area.class10_code),
            valid_area=await class20_area(point, area.class20_code),
        ))


def _advisory_spans(timeline: WarningTimeline, class20_code: str, class10_code: str) -> list[AdvisorySpan]:
    spans = []
    for kind in TimelineKind:
        levels = timeline.levels_for(class20_code, class10_code, kind)
        if levels is None:
            continue
        for advisory, run in groupby(zip(levels.slots, levels.advisories, strict=True), key=lambda entry: entry[1]):
            if advisory:
                slots = [slot for slot, _ in run]
                spans.append(AdvisorySpan(label=TIMELINE_KINDS[kind].advisory_label, start=slots[0].start, end=slots[-1].end))
    return spans

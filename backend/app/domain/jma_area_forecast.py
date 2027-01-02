"""気象庁が地域（一次細分区域）ごとに出す予報。3時間ごとの天気・風と、6時間ごとの降水確率。

どれも気象庁が出した値と時間の区切りのまま扱い、地点へ寄せず、区切りの間も埋めない（気象庁が出したものをそのまま伝える表示に留めるため。
docs/architecture/data-sources.md「気象業務法の予報業務許可」）。
"""

from datetime import datetime
from typing import Literal

from app.domain.strict_model import StrictModel

ForecastWeather = Literal["clear", "cloudy", "rain", "rain_or_snow", "snow"]

#: 最大風速の段の、自転車で走るつらさ。`hard`は走りにくい、`severe`はほとんど走れない。
WindHardness = Literal["none", "hard", "severe"]
#: 最大風速の段の下の端（m/s）が、これ以上ならその強さ。気象庁の段は3〜5・6〜9・10〜14のように切れている。
_HARD_FROM_MS = 6
_SEVERE_FROM_MS = 10


def wind_hardness(max_wind_from_ms: int) -> WindHardness:
    if max_wind_from_ms >= _SEVERE_FROM_MS:
        return "severe"
    return "hard" if max_wind_from_ms >= _HARD_FROM_MS else "none"


class ForecastSlot(StrictModel):
    """3時間の1コマ。"""

    start: datetime
    end: datetime
    weather: ForecastWeather
    #: 天気の、気象庁の語のまま。
    weather_label: str
    #: 風が吹いてくる方位（北=0、東=90）と呼び名。向きの定まらない風はNone。
    wind_direction_deg: float | None
    wind_direction_label: str | None
    #: コマの間の最大風速の段（m/s）。上の端の無い段は`max_wind_to_ms`がNone。
    max_wind_from_ms: int
    max_wind_to_ms: int | None
    wind_hardness: WindHardness


class RainChance(StrictModel):
    """降水確率の1コマ（6時間）。"""

    start: datetime
    end: datetime
    percent: int


class AreaWeather(StrictModel):
    """地域1つの天気と風の予報。"""

    #: 気象庁が発表した時刻。
    reported_at: datetime
    slots: list[ForecastSlot]

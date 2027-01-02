"""地図に書いた印（生成の要求の`map_marks`）と、道が印に沿う長さ。

走りたい帯は、通るのを強制しない目安。沿った距離は、帯の線に沿って、描いた向きへ前に進んだ長さ。横切る道は線に沿って進まず、逆向きは
後ろへ進むので、数に入らない。
"""

from collections.abc import Sequence
from dataclasses import dataclass
from functools import cached_property
from typing import Annotated, Literal

import numpy as np
import shapely
from pydantic import BeforeValidator, Field, field_validator
from pydantic_core import PydanticCustomError

from app.domain.geo import plane_m
from app.domain.route import Coordinates
from app.domain.strict_model import StrictModel
from app.domain.tuning import Tuning

# 要求が運べる印の数・帯1本の線の点の数・帯の幅（m）の範囲（生成物`route-generate-config.json`で画面へも配る）。
MAX_MAP_MARKS = 8
MAX_RIDE_BAND_POINTS = 1000
MIN_RIDE_BAND_WIDTH_M = 40.0
MAX_RIDE_BAND_WIDTH_M = 1000.0

RIDE_BAND_COST_MULTIPLIER_ID = "avoidance.ride_band_cost_multiplier"


class RideBandMark(StrictModel):
    """走りたい帯。`path`は描いた向きの順の線、`width_m`は帯の幅（m）。"""

    kind: Literal["ride_band"]
    path: list[Coordinates] = Field(min_length=2, max_length=MAX_RIDE_BAND_POINTS)
    width_m: float = Field(ge=MIN_RIDE_BAND_WIDTH_M, le=MAX_RIDE_BAND_WIDTH_M)

    # 画面の操作で届く上限は、制約（英語の文を返す）より先に日本語で止める。
    @field_validator("path", mode="before")
    @classmethod
    def _check_point_count(cls, value: object) -> object:
        if isinstance(value, list) and len(value) > MAX_RIDE_BAND_POINTS:
            raise PydanticCustomError("route_request", "描いた線が長すぎます。短く描き直してください。")
        return value


def _check_map_mark_count(value: object) -> object:
    if isinstance(value, list) and len(value) > MAX_MAP_MARKS:
        raise PydanticCustomError("route_request", f"地図に描けるのは{MAX_MAP_MARKS}本までです。")
    return value


#: 要求が運ぶ印の並び。本数の上限は、制約（英語の文を返す）より先に日本語で止める。制約は契約に載せるため残す。
MapMarks = Annotated[list[RideBandMark], Field(max_length=MAX_MAP_MARKS), BeforeValidator(_check_map_mark_count)]


def ride_band_cost_multiplier(tuning: Tuning) -> float:
    """帯に沿って進む分の所要時間に掛けて、費用にする倍率。"""
    return tuning.checked(RIDE_BAND_COST_MULTIPLIER_ID)


@dataclass(frozen=True)
class RideBandRows:
    """帯ごとの、区間が帯の線に沿って進む範囲と、所要時間に掛ける倍率。"""

    #: (帯の数, 区間の数)の、線の始まりから測った、進み始めと進み終わり（m）。前へ進まない区間は、どちらも0。
    begins: np.ndarray
    ends: np.ndarray
    #: 区間の長さ（m）。
    length_m: np.ndarray
    multiplier: float
    #: 帯の線の長さ（m。帯の並び）。
    band_length_m: np.ndarray

    @classmethod
    def of(cls, bands: Sequence[RideBandMark], ends: tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray], length_m: np.ndarray,
           multiplier: float) -> "RideBandRows":
        """`ends`は区間ごとの始点の緯度・経度と終点の緯度・経度（度）。"""
        length_m = np.asarray(length_m, dtype=np.float64)
        ridden = np.zeros((2, len(bands), len(length_m)))
        for index, band in enumerate(bands):
            ridden[0, index], ridden[1, index] = along_line(band.path, band.width_m / 2.0, ends, length_m)
        return cls(ridden[0], ridden[1], length_m, multiplier, np.array([_line_of(band.path).length for band in bands]))

    def take(self, rows: np.ndarray) -> "RideBandRows":
        return RideBandRows(self.begins[:, rows], self.ends[:, rows], self.length_m[rows], self.multiplier, self.band_length_m)

    @cached_property
    def cost_scale(self) -> np.ndarray:
        """区間の所要時間に掛ける倍率。帯に沿って進む分だけを割り引く（帯が重なっても1回だけ）。"""
        with np.errstate(invalid="ignore", divide="ignore"):
            share = np.nan_to_num((self.ends - self.begins).max(axis=0, initial=0.0) / self.length_m)
        return 1.0 - (1.0 - self.multiplier) * share

    def km_on(self, path: Sequence[int]) -> list[float]:
        """`path`が帯ごとに沿って進む長さ（km。同じ所を2回走った分は1回。丸めない）。"""
        return [_covered_m(begins[path], ends[path]) / 1000 for begins, ends in zip(self.begins, self.ends, strict=True)]


def _line_of(path: Sequence[Coordinates]) -> shapely.LineString:
    """線`path`を、線の始まりの緯度で経度を縮めた平面の m で。"""
    x, y = plane_m(np.array([p.latitude for p in path]), np.array([p.longitude for p in path]), path[0])
    return shapely.LineString(np.column_stack((x, y)))


def _covered_m(begins: np.ndarray, ends: np.ndarray) -> float:
    """進んだ範囲の、重なりを1回だけ数えた長さ（m）。"""
    order = np.argsort(begins)
    # 始まりの順に見て、それまでに進んだ一番先より前は、もう数えてある。
    reached = np.maximum.accumulate(np.concatenate([[0.0], ends[order]]))
    return float(np.maximum(ends[order] - np.maximum(begins[order], reached[:-1]), 0.0).sum())


def along_line(
    path: Sequence[Coordinates], half: float, ends: tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray], length_m: np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    """両端が線`path`（描いた向きの順）から`half` m の中にあり、線に沿って前へ進む区間の、線の始まりから測った進み始めと進み終わり（m）。前へ
    進まない区間は、どちらも0。`ends`は区間ごとの始点の緯度・経度と終点の緯度・経度（度）。距離は線の始まりの緯度で経度を縮めた平面の m で測る。"""
    from_lat, from_lon, to_lat, to_lon = ends
    origin = path[0]
    line = _line_of(path)
    min_x, min_y, max_x, max_y = line.bounds
    fx, fy = plane_m(from_lat, from_lon, origin)
    tx, ty = plane_m(to_lat, to_lon, origin)
    begins, finishes = np.zeros(len(length_m)), np.zeros(len(length_m))
    rows = np.flatnonzero((np.minimum(fx, tx) >= min_x - half) & (np.maximum(fx, tx) <= max_x + half)
                          & (np.minimum(fy, ty) >= min_y - half) & (np.maximum(fy, ty) <= max_y + half))
    starts, stops = (np.atleast_1d(np.asarray(shapely.points(x[rows], y[rows]))) for x, y in ((fx, fy), (tx, ty)))
    inside = shapely.dwithin(starts, line, half) & shapely.dwithin(stops, line, half)
    rows, starts, stops = rows[inside], starts[inside], stops[inside]
    begin, finish = shapely.line_locate_point(line, starts), shapely.line_locate_point(line, stops)
    ahead = finish > begin
    rows, begin = rows[ahead], begin[ahead]
    # 線が自分の近くへ戻る所では、位置が遠くへ飛ぶ。走った長さより多くは進まない。
    begins[rows], finishes[rows] = begin, np.minimum(finish[ahead], begin + length_m[rows])
    return begins, finishes

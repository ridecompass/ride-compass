"""地図に書いた印（生成の要求の`map_marks`）と、印が区間の費用に掛ける倍率。

走りたい帯は、通るのを強制しない目安。帯の近くを描いた向きに沿って走る区間の費用（所要時間と代償の和）を、較正値の倍率で割り引く
（反対向きはそのまま）。帯の始まりと終わりを通る点にせず、帯どうしの順も持たない。
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass
from functools import cached_property
from typing import Literal

import numpy as np
import shapely
from pydantic import Field, field_validator
from pydantic_core import PydanticCustomError

from app.domain.geo import EARTH_RADIUS_KM
from app.domain.route import Coordinates
from app.domain.strict_model import StrictModel
from app.domain.tuning import Tuning

# 要求が運べる印の数。印ごとに、切り出した区間の全部との近さを1回測る。
MAX_MAP_MARKS = 8
# 帯1本の線の点の数の上限（生成物`route-generate-config.json`で配る）。
MAX_RIDE_BAND_POINTS = 1000
# 帯の幅（m）の下限と上限（同じ生成物で配る）。
MIN_RIDE_BAND_WIDTH_M = 40.0
MAX_RIDE_BAND_WIDTH_M = 1000.0
# 区間の向きと、帯の一番近い所の向きの差がこの角度以内なら、描いた向きに沿って走るとみなす。曲がった帯を斜めに
# 抜ける区間は沿わない扱いにし、川沿いの道のように帯の向きへ続く区間だけを安くする。
RIDE_BAND_ALIGNED_DEG = 60.0
# 帯の向きを測る長さ（m）。帯の一番近い所の前後この長さの2点を結んだ向きを、その所の向きにする。
_BAND_HEADING_SPAN_M = 25.0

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


def check_map_mark_count(count: int) -> None:
    if count > MAX_MAP_MARKS:
        raise PydanticCustomError("route_request", f"地図に描けるのは{MAX_MAP_MARKS}本までです。")


def ride_band_cost_multiplier(tuning: Tuning) -> float:
    """帯に沿う区間の費用（所要時間と代償の和）に掛ける倍率。"""
    return tuning.checked(RIDE_BAND_COST_MULTIPLIER_ID, lambda v: 0 < v <= 1, "0より大きく1以下")


@dataclass(frozen=True)
class RideBandRows:
    """帯ごとの、近くを描いた向きに沿って走る区間（切り出した区間の順）と、区間の費用に掛ける倍率。"""

    #: (帯の数, 区間の数)の真偽。帯の並びは要求の印の並び。
    hits: np.ndarray
    #: 帯に当たる区間の費用に掛ける較正値の倍率（`ride_band_cost_multiplier`）。
    multiplier: float

    @cached_property
    def cost_scale(self) -> np.ndarray:
        """区間の費用に掛ける倍率（どれかの帯に当たる区間は`multiplier`、ほかは1。帯が重なっても1回だけ掛ける）。"""
        return np.where(self.hits.any(axis=0), self.multiplier, 1.0)

    @classmethod
    def of(cls, bands: Sequence[RideBandMark], ends: tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray],
           multiplier: float) -> "RideBandRows":
        """`ends`は区間ごとの始点の緯度・経度と終点の緯度・経度（度。切り出した区間の順）。"""
        from_lat, from_lon, to_lat, to_lon = ends
        hits = np.zeros((len(bands), len(from_lat)), dtype=bool)
        for index, band in enumerate(bands):
            hits[index] = _band_hits(band, from_lat, from_lon, to_lat, to_lon)
        return cls(hits=hits, multiplier=multiplier)

    @property
    def min_cost_scale(self) -> float:
        """区間の費用が帯で下がる最小の倍率（帯に当たる区間が無ければ1）。"""
        return float(self.cost_scale.min(initial=1.0))

    def km_on(self, rows: Sequence[int], distance_m: np.ndarray) -> list[float]:
        """経路の行`rows`（切り出した区間の順）のうち、帯ごとに当たる区間の長さの和（km。丸めない）。"""
        picked = np.asarray(rows, dtype=np.int64)
        return (self.hits[:, picked] @ np.asarray(distance_m, dtype=float)[picked] / 1000.0).tolist()


def _band_hits(band: RideBandMark, from_lat: np.ndarray, from_lon: np.ndarray, to_lat: np.ndarray,
               to_lon: np.ndarray) -> np.ndarray:
    """両端が帯の線から幅の半分以内にあり、向きが描いた向きに沿う区間。距離は帯の始まりの緯度で経度を縮めた平面の地面の m で
    測る（帯は数 km で、地球の丸みは近さを変えない）。"""
    origin = band.path[0]
    scale_y = math.radians(1.0) * EARTH_RADIUS_KM * 1000.0
    scale_x = scale_y * math.cos(math.radians(origin.latitude))

    def plane(lat: np.ndarray, lon: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        return (np.asarray(lon) - origin.longitude) * scale_x, (np.asarray(lat) - origin.latitude) * scale_y

    line_x, line_y = plane(np.array([p.latitude for p in band.path]), np.array([p.longitude for p in band.path]))
    line = shapely.linestrings(line_x, line_y)
    half = band.width_m / 2.0
    hits = np.zeros(len(from_lat), dtype=bool)
    fx, fy = plane(from_lat, from_lon)
    tx, ty = plane(to_lat, to_lon)
    # 帯の外接矩形を幅の半分だけ広げた中に両端がある区間だけを、線との距離で測る。
    near = ((np.minimum(fx, tx) >= line_x.min() - half) & (np.maximum(fx, tx) <= line_x.max() + half)
            & (np.minimum(fy, ty) >= line_y.min() - half) & (np.maximum(fy, ty) <= line_y.max() + half))
    rows = np.flatnonzero(near)
    if not len(rows):
        return hits
    starts = shapely.points(fx[rows], fy[rows])
    ends = shapely.points(tx[rows], ty[rows])
    within = shapely.dwithin(starts, line, half) & shapely.dwithin(ends, line, half)
    rows = rows[within]
    if not len(rows):
        return hits
    # 区間の中点に一番近い帯の所の、前後の2点を結んだ向きと比べる。
    middles = shapely.points((fx[rows] + tx[rows]) / 2.0, (fy[rows] + ty[rows]) / 2.0)
    along = shapely.line_locate_point(line, middles)
    length = shapely.length(line)
    behind = shapely.get_coordinates(shapely.line_interpolate_point(line, np.maximum(along - _BAND_HEADING_SPAN_M, 0.0)))
    ahead = shapely.get_coordinates(shapely.line_interpolate_point(line, np.minimum(along + _BAND_HEADING_SPAN_M, length)))
    band_dx, band_dy = ahead[:, 0] - behind[:, 0], ahead[:, 1] - behind[:, 1]
    edge_dx, edge_dy = tx[rows] - fx[rows], ty[rows] - fy[rows]
    norms = np.hypot(band_dx, band_dy) * np.hypot(edge_dx, edge_dy)
    with np.errstate(invalid="ignore", divide="ignore"):
        cosines = (band_dx * edge_dx + band_dy * edge_dy) / norms
    hits[rows] = np.nan_to_num(cosines, nan=-1.0) >= np.cos(np.radians(RIDE_BAND_ALIGNED_DEG))
    return hits

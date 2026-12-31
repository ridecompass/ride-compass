import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from functools import cached_property
from itertools import pairwise
from types import MappingProxyType
from typing import Annotated, TypeVar

import numpy as np
from numpy.typing import NDArray
from pydantic import Field, model_validator
from pydantic_core import PydanticCustomError

from app.domain.geo import KM_PER_DEGREE_LATITUDE, Latitude, LatLon, Longitude, km_per_degree_longitude
from app.domain.strict_model import StrictModel

_Coordinate = TypeVar("_Coordinate", float, NDArray[np.float64])

# 路面の地域レイヤーが配信されるXYZズームの範囲。MapLibreはminzoom未満でタイルを
# 要求しないが、直接APIを叩かれた場合に備えてバックエンド側でもこの範囲外を拒否する。
ROAD_TILE_MIN_ZOOM = 12
ROAD_TILE_MAX_ZOOM = 15
#: 交差点ごと・道沿いに密に並ぶ点（停止要因・事故・曲がる所の標識等）を地図に描き始めるズーム。引いた縮尺で描くと地図が点で埋まる。
#: 線は道の線と同じズームから描く。
DENSE_POINT_MIN_ZOOM = ROAD_TILE_MAX_ZOOM
#: 路面タイル（地図の道の線）だけは、`ROAD_TILE_MIN_ZOOM`より引いたここから配る（フィーチャーごとの値を読むレンズ・
#: 押した所の道・点は`ROAD_TILE_MIN_ZOOM`から）。下限の根拠は docs/modules/backend/static-road-attributes.md「路面タイルが焼くもの」。
ROAD_SURFACE_TILE_MIN_ZOOM = 10
_ARTERIAL_HIGHWAYS = (
    "motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link", "secondary", "secondary_link",
    "cycleway")
#: 路面タイルが、ズームごとに描く道の種別（OSMの`highway`の値）。表に無いズームは、`ROAD_SURFACE_ALL_WAYS_MIN_ZOOM`より
#: 引いていれば引いた地図で描かない区分の道を除いて描き、そこからは全部の道を描く。背景の地図もこの縮尺では細い道を描かない
#: 一方、細い道がフィーチャーの大半を占めてタイルを焼く時間を決める。道を押した小窓・レンズ・参考の層の規制も、
#: そのズームのタイルが描く道だけを読む（`domain/drawn_roads.py: drawn_rows`）。
ROAD_SURFACE_TILE_HIGHWAYS: Mapping[int, tuple[str, ...]] = MappingProxyType({
    10: _ARTERIAL_HIGHWAYS,
    11: (*_ARTERIAL_HIGHWAYS, "tertiary", "tertiary_link"),
})
#: 路面タイルが全部の道を描く、いちばん引いたズーム。ここより引いた地図は、引いた地図で描かない区分の道（路地・札の無い
#: 遊歩道・階段等。`domain/road_classes.py: RoadClassDefinitions.detail_classes`）を描かない。道を押した小窓・レンズも同じ道だけを
#: 読む。背景の地図が細い道を描き始めるズームに合わせる（根拠は docs/modules/backend/static-road-attributes.md「路面タイルが焼くもの」）。
ROAD_SURFACE_ALL_WAYS_MIN_ZOOM = 12
#: 歩行者用の道の層（道路網に無い歩いて通る道）を配り始めるズーム。背景の地図が遊歩道・小道を描き始めるズームに合わせる
#: （根拠は docs/modules/backend/static-road-attributes.md「路面タイルが焼くもの」）。
FOOTPATH_TILE_MIN_ZOOM = 14


def draws_dense_points(z: int) -> bool:
    """ズーム`z`のタイルが、交差点ごと・道沿いに密に並ぶ点を載せるか。"""
    return z >= DENSE_POINT_MIN_ZOOM


# タイル座標の型。ズームはレイヤーごとに範囲が違うので、レイヤーの宣言の隣に置く（路面は`RoadSurfaceTileZoom`、点は`RoadTileZoom`、
# 土地被覆は`domain/landcover.py`、標高は`domain/gsi_tiles.py`）。列・行の上限はズームに依り、欄の型だけでは
# 書けないので`check_tile_index`が見る。
RoadTileZoom = Annotated[int, Field(ge=ROAD_TILE_MIN_ZOOM, le=ROAD_TILE_MAX_ZOOM)]
RoadSurfaceTileZoom = Annotated[int, Field(ge=ROAD_SURFACE_TILE_MIN_ZOOM, le=ROAD_TILE_MAX_ZOOM)]
TileIndex = Annotated[int, Field(ge=0)]

#: 押した所に近い道を拾う距離の上限（m）。地図は指の幅を今の倍率で m に直して送り、道のタイルの最も引いた
#: ズーム（z12）では約300mになる。上限は、それより広い範囲を探させないためのもの。
ROADS_AT_MAX_RADIUS_M = 400.0
RoadsAtRadiusM = Annotated[float, Field(gt=0, le=ROADS_AT_MAX_RADIUS_M)]
#: 押した所に近い道を返す数の上限。車道と別に線を持つ歩道・側道のように道が並ぶ所で、どれを拾ったかを選び直せるよう
#: 近い順に複数返す。
ROADS_AT_LIMIT = 3


#: 押した所に近い道（`RoadAt.properties`）が材料の外に持つ列（役割→列名）。材料の列の名前は材料の`tile_property`が持つ。画面は
#: 生成物`region-tile-config.json`の`roads_at.properties`から引き、列名を持たない。
#: - feature_key: フィーチャーの鍵（同じ道の続いた区間の範囲。`domain/road_features.py: feature_key_of`）。道の窓へ送る
#: - way_id: 道の番号（OSMの way id。調べるときに出す）
#: - name・ref: 道路名・路線番号（表示専用の生値）
ROAD_AT_PROPERTIES: dict[str, str] = {
    "feature_key": "feature_key",
    "way_id": "way_id",
    "name": "name",
    "ref": "ref",
}


class RoadAt(StrictModel):
    """押した所に近い道のフィーチャー1つ。"""

    #: 地図の小窓が読むプロパティ（列名→値。値の無い列は省く）。鍵（`feature_key`）は路面タイルのフィーチャーと同じ。
    properties: dict[str, str | int | float | bool]
    #: フィーチャーの地図の線の層のid→値（要求のコマの時刻の、路面タイルと同じ値。値の無い層は載せない）。フィーチャーはこの値も
    #: 同じ区間をつなぐので、線のどこでも同じ値。
    layers: dict[str, str]
    #: フィーチャーの線の全体（経度, 緯度）。タイルで切らない。
    shape: list[tuple[float, float]]
    #: 生成が線の順（`shape`の始点から終点）に辿れるか・逆に辿れるか。上下線が分かれた道の片側は、走る向きだけが真。
    travel_along: bool
    travel_against: bool


def check_tile_index(z: int, x: int, y: int) -> None:
    """列・行がズーム`z`に在る範囲（2**z未満）か。外れたまま`tile_bounds_lonlat`へ渡すと在りもしない範囲を引き、
    極端な値では`math.sinh`が桁あふれする。"""
    if x >= 2**z or y >= 2**z:
        raise PydanticCustomError("tile_index", "タイル座標がズームの範囲の外です。")


class BoundingBox(StrictModel):
    """緯度経度の矩形。緯度と経度それぞれがmin < maxであることを型が保証する。

    組み立てる側は4値を並べて渡すため、緯度と経度の取り違え・minとmaxの入れ替わりが
    数としては通ってしまう。範囲の検証をここに持たせないと、入れ替わった矩形は
    `tiles_covering_bbox`がx,yを昇順へ並べ替えるぶんだけ「それらしいタイル一覧」に化け、
    黙って別の場所を指す。
    """

    min_latitude: Latitude
    min_longitude: Longitude
    max_latitude: Latitude
    max_longitude: Longitude

    def covers(self, latitudes: np.ndarray, longitudes: np.ndarray) -> np.ndarray:
        """地点ごとの、矩形の中にあるか。"""
        return ((self.min_latitude <= latitudes) & (latitudes <= self.max_latitude)
                & (self.min_longitude <= longitudes) & (longitudes <= self.max_longitude))

    @model_validator(mode="after")
    def _check_increasing(self) -> "BoundingBox":
        if self.min_latitude >= self.max_latitude:
            raise ValueError(
                f"緯度はmin < maxが必要です: min={self.min_latitude} max={self.max_latitude}"
            )
        if self.min_longitude >= self.max_longitude:
            raise ValueError(
                f"経度はmin < maxが必要です: min={self.min_longitude} max={self.max_longitude}"
            )
        return self

    def clear_km(self, point: LatLon) -> float:
        """地点から、この長さまでは矩形の中だと言える長さ（外の地点は負）。"""
        return min(
            (point.latitude - self.min_latitude) * KM_PER_DEGREE_LATITUDE, (self.max_latitude - point.latitude) * KM_PER_DEGREE_LATITUDE,
            (point.longitude - self.min_longitude) * km_per_degree_longitude(point.latitude),
            (self.max_longitude - point.longitude) * km_per_degree_longitude(point.latitude))

    def holds(self, stops: Sequence[LatLon], beyond_km: float) -> bool:
        """`stops`のどれからも`beyond_km`先までが、矩形の中か。"""
        return min(self.clear_km(stop) for stop in stops) >= beyond_km

    def contains(self, point: LatLon) -> bool:
        """地点が範囲に入るか（縁の上も入る）。"""
        return (self.min_latitude <= point.latitude <= self.max_latitude
                and self.min_longitude <= point.longitude <= self.max_longitude)


def bbox_covering_points(points: Sequence[LatLon], margin_km: float) -> BoundingBox:
    """複数地点すべてを覆う外接矩形に、`margin_km`の余裕を足したもの。経度方向の余裕は
    地点の平均緯度で度へ換算する。"""
    center_lat = sum(p.latitude for p in points) / len(points)
    lat_margin_deg = margin_km / KM_PER_DEGREE_LATITUDE
    lon_margin_deg = margin_km / km_per_degree_longitude(center_lat)
    return BoundingBox(
        min_latitude=min(p.latitude for p in points) - lat_margin_deg,
        max_latitude=max(p.latitude for p in points) + lat_margin_deg,
        min_longitude=min(p.longitude for p in points) - lon_margin_deg,
        max_longitude=max(p.longitude for p in points) + lon_margin_deg,
    )



@dataclass(frozen=True)
class SearchReach:
    """地点`stops`を順に通るルートのうち、直線でつないだ長さより`spare_km`まで長いものが届きうる範囲。続く2点ごとに、2点からの距離の和が、
    2点の間の距離より`spare_km`まで長い所（2点を焦点にする楕円。2点が同じなら円）を合わせたもの。`bbox`はそれを覆う矩形。
    経度方向の距離は、どこも`stops`の平均緯度で度へ換算する（場所ごとに換算を変えると、楕円の縁がずれる）。"""

    stops: tuple[LatLon, ...]
    spare_km: float
    bbox: BoundingBox
    #: 道なりに届かない区間も外すか（`domain/ridable_reach.py`）。
    by_road: bool = False

    @classmethod
    def of(cls, stops: Sequence[LatLon], beyond_km: float, *, by_road: bool = False) -> "SearchReach":
        """一番離れた続く2点を結ぶ線から、横へ`beyond_km`まで届く範囲（`domain/route_rules.py: reach_beyond`の逆）。"""
        reach = cls(tuple(stops), 0.0, bbox_covering_points(stops, beyond_km))
        apart = max(reach._apart_km(a, b) for a, b in pairwise(stops))
        return replace(reach, spare_km=math.hypot(2 * beyond_km, apart) - apart, by_road=by_road)

    def covers(self, latitudes: np.ndarray, longitudes: np.ndarray) -> np.ndarray:
        """地点ごとの、範囲の中にあるか。"""
        return self._longer_km(latitudes, longitudes) <= self.spare_km

    def may_touch(self, south: np.ndarray, west: np.ndarray, north: np.ndarray, east: np.ndarray) -> np.ndarray:
        """矩形ごとの、範囲に掛かるか。掛かるものは必ず真。掛からなくても、縁から矩形の大きさまでの所は真になりうる。"""
        middle_lat, middle_lon = (south + north) / 2, (west + east) / 2
        across = np.hypot((north - south) * KM_PER_DEGREE_LATITUDE, (east - west) * self._km_per_degree_longitude)
        # 矩形のどこも真ん中から対角線の半分までで、そこまで動くと、2点からの距離の和は対角線の長さまで縮む。
        return self._longer_km(middle_lat, middle_lon) - across <= self.spare_km

    @property
    def near_km(self) -> float:
        """`stops`のどれからも、ここまでの道は、道なりに届くかを見ずに範囲に入れる長さ（`domain/ridable_reach.py`）。"""
        return self.spare_km / 32

    @property
    def longest_km(self) -> list[float]:
        """続く2点の間ごとの、そこに使える一番長い長さ（ほかの間はまっすぐ進む時）。"""
        return [self._apart_km(a, b) + self.spare_km for a, b in pairwise(self.stops)]

    def clear_km(self, stop: LatLon) -> float:
        """`stops`の地点`stop`から、この長さまでの道は範囲に入っていると言える長さ（縁より外の地点は負）。"""
        inside = (self.spare_km - float(self._longer_km(np.float64(stop.latitude), np.float64(stop.longitude)))) / 2
        return min(self.near_km, inside) if self.by_road else inside

    def holds(self, stops: Sequence[LatLon], beyond_km: float) -> bool:
        """`stops`を道へ寄せた地点`stops`の`of`の範囲が、全部入るか。"""
        moved = max(self._apart_km(a, b) - self._apart_km(c, d) + self._apart_km(a, c) + self._apart_km(b, d)
                    for (a, b), (c, d) in zip(pairwise(stops), pairwise(self.stops), strict=True))
        return SearchReach.of(stops, beyond_km).spare_km + moved <= self.spare_km

    def _longer_km(self, latitudes: _Coordinate, longitudes: _Coordinate) -> _Coordinate:
        """地点を通ると、続く2点の間が直線より長くなる分の、一番短いもの。"""
        away = [self._away_km(stop, latitudes, longitudes) for stop in self.stops]
        return np.minimum.reduce([near + far - self._apart_km(a, b) for (near, far), (a, b) in zip(pairwise(away), pairwise(self.stops), strict=True)])

    @cached_property
    def _km_per_degree_longitude(self) -> float:
        return km_per_degree_longitude(sum(stop.latitude for stop in self.stops) / len(self.stops))

    def _away_km(self, point: LatLon, latitudes: _Coordinate, longitudes: _Coordinate) -> _Coordinate:
        """地点`point`からの距離。"""
        return np.hypot((latitudes - point.latitude) * KM_PER_DEGREE_LATITUDE, (longitudes - point.longitude) * self._km_per_degree_longitude)

    def _apart_km(self, a: LatLon, b: LatLon) -> float:
        return float(self._away_km(a, np.float64(b.latitude), np.float64(b.longitude)))


def _tile_lonlat(x: float, y: float, z: int) -> tuple[float, float]:
    """小数のXYZタイル座標（`tile_position`の値）の経度・緯度`(lon, lat)`。`tile_position`の逆。"""
    n = 2**z
    return x / n * 360.0 - 180.0, math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n))))


def tile_bounds_lonlat(z: int, x: int, y: int) -> BoundingBox:
    """標準的なXYZスライピータイル（Web Mercator）のz/x/yから、そのタイルが覆う緯度経度の範囲を求める。"""
    lon_left, lat_top = _tile_lonlat(x, y, z)
    lon_right, lat_bottom = _tile_lonlat(x + 1, y + 1, z)
    return BoundingBox(
        min_latitude=lat_bottom,
        min_longitude=lon_left,
        max_latitude=lat_top,
        max_longitude=lon_right,
    )


#: Web Mercator（EPSG:3857）が世界を写す正方形の一辺の半分（m）。
WEB_MERCATOR_HALF_M = 20037508.342789244


def tile_bounds_3857(z: int, x: int, y: int) -> tuple[float, float, float, float]:
    """XYZタイルが覆う範囲（Web Mercatorのメートル、west/south/east/north）。"""
    size = 2 * WEB_MERCATOR_HALF_M / (2**z)
    west = -WEB_MERCATOR_HALF_M + x * size
    north = WEB_MERCATOR_HALF_M - y * size
    return west, north - size, west + size, north


# Web Mercatorで表現できる緯度の限界。極ではmath.tan(lat)と1/math.cos(lat)が打ち消し合い、
# tile_positionの対数が非正の値を受けて値にならない。
# BoundingBoxが許す±90度まではこの限界の外側にあるため、クランプしてから使う。
MAX_MERCATOR_LATITUDE = 85.05112878


def tile_position(lon: _Coordinate, lat: _Coordinate, z: int) -> tuple[_Coordinate, _Coordinate]:
    """緯度経度（数か、numpy の配列）のXYZタイル座標を小数のまま返す`(x, y)`（整数部がタイルの番号、小数部がタイルの中の位置。
    `tile_bounds_lonlat`の逆）。緯度はWeb Mercatorの限界へクランプする。"""
    n = 2**z
    x = (lon + 180.0) / 360.0 * n
    lat_rad = np.radians(np.clip(lat, -MAX_MERCATOR_LATITUDE, MAX_MERCATOR_LATITUDE))
    y = (1.0 - np.log(np.tan(lat_rad) + 1.0 / np.cos(lat_rad)) / np.pi) / 2.0 * n
    return x, y


def tiles_covering_bbox(bbox: BoundingBox, z: int) -> list[tuple[int, int]]:
    """bboxを覆うXYZタイル群の(x, y)一覧を返す。

    XYZタイルはyが北から南へ増加する（緯度と逆向き）ため、北西端と南東端のタイル座標から
    x,yそれぞれの範囲を求める。bboxの東端・南端がタイルの境目ちょうどに乗るときは、境目の
    東・南の隣のタイルも含む（境目上の点を東・南のタイルに属するとみなすため。覆い漏れの無い側へ
    倒れ、余分に1列・1行を含むだけ）。
    """
    n = 2**z
    x_start, y_start = map(int, tile_position(bbox.min_longitude, bbox.max_latitude, z))
    x_end, y_end = map(int, tile_position(bbox.max_longitude, bbox.min_latitude, z))
    x_start, x_end = sorted((max(0, min(x_start, n - 1)), max(0, min(x_end, n - 1))))
    y_start, y_end = sorted((max(0, min(y_start, n - 1)), max(0, min(y_end, n - 1))))
    return [(x, y) for x in range(x_start, x_end + 1) for y in range(y_start, y_end + 1)]

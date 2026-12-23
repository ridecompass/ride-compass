"""国土地理院の道路中心線（ベクトルタイルの提供実験）の置き場と、地点が橋の上かの読み方。

配信元の本文（GeoJSON）を解釈せず、gzip で縮めて置く。日本の緯度での位置は OSM の道と数mずれるので、近さと向きで同じ道の線を選ぶ。
"""

import gzip
import json
from pathlib import Path

import numpy as np
from numba import njit
from numpy.typing import NDArray

from app.domain.geo import EARTH_RADIUS_KM
from app.domain.gsi_tiles import ROAD_CENTERLINE_BRIDGE_STATE, ROAD_CENTERLINE_PRODUCT, ROAD_CENTERLINE_ZOOM
from app.domain.region import tile_position
from app.infrastructure import data_paths
from app.infrastructure.data_paths import FETCH_PART_SUFFIX

TILE_ROOT = data_paths.DATA_DIR / "gsi_road"

#: 同じ道の線とみなす距離（m）と、向きの差の余弦（30度）。OSM の橋の端から一番近い中心線までの距離は、荒川・多摩の丘・奥多摩で9割が8m以内。
_SAME_ROAD_M = 10.0
_SAME_ROAD_COS = np.cos(np.radians(30))
_DEGREE_M = np.radians(1) * EARTH_RADIUS_KM * 1000


def tile_url_path(x: int, y: int) -> str:
    return f"xyz/{ROAD_CENTERLINE_PRODUCT}/{ROAD_CENTERLINE_ZOOM}/{x}/{y}.geojson"


def _tile_path(x: int, y: int) -> Path:
    return TILE_ROOT / str(x) / f"{y}.geojson.gz"


def write_tile(x: int, y: int, content: bytes) -> None:
    """一時ファイルへ書いてから移す。半端なファイルが「取得済み」に見えないように。"""
    path = _tile_path(x, y)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + FETCH_PART_SUFFIX)
    temporary.write_bytes(gzip.compress(content, compresslevel=1))
    temporary.replace(path)


def _segments(x: int, y: int) -> NDArray[np.float64]:
    """タイルの線を1本ずつの線分にした、両端の経度・緯度と橋か（1か0）の行。置き場に無いタイルは0行。"""
    path = _tile_path(x, y)
    rows = []
    for feature in json.loads(gzip.decompress(path.read_bytes()))["features"] if path.exists() else ():
        geometry = feature["geometry"]
        for line in [geometry["coordinates"]] if geometry["type"] == "LineString" else geometry["coordinates"]:
            at = np.array(line, dtype=np.float64)[:, :2]
            rows.append(np.c_[at[:-1], at[1:], np.full(len(at) - 1, feature["properties"]["state"] == ROAD_CENTERLINE_BRIDGE_STATE)])
    return np.concatenate(rows) if rows else np.empty((0, 5))


@njit(cache=True, nogil=True)
def _on_bridge(points: np.ndarray, segments: np.ndarray, near_m: float, near_cos: float) -> np.ndarray:
    """点（位置 x・y と、道の向きの単位ベクトル。m）ごとの、同じ道の一番近い線分が橋か。同じ道の線分が無ければ偽。"""
    found = np.zeros(len(points), dtype=np.bool_)
    for p in range(len(points)):
        px, py, dx, dy = points[p]
        best = near_m
        for s in range(len(segments)):
            ax, ay, bx, by, bridge = segments[s]
            length = np.hypot(bx - ax, by - ay)
            if length == 0:
                continue
            ux, uy = (bx - ax) / length, (by - ay) / length
            if abs(ux * dx + uy * dy) <= near_cos:
                continue
            t = min(max((px - ax) * ux + (py - ay) * uy, 0.0), length)
            distance = np.hypot(ax + ux * t - px, ay + uy * t - py)
            if distance < best:
                best, found[p] = distance, bridge > 0
    return found


def on_bridge(lon: NDArray[np.float64], lat: NDArray[np.float64], heading: NDArray[np.float64]) -> NDArray[np.bool_]:
    """道の上の点が、国土地理院の地図で橋の上か。`heading`は道の向き（点ごとの、東向き・北向きの成分）。地図に同じ道の線が無い点と、
    置き場にタイルの無い点は偽。"""
    fx, fy = tile_position(lon, lat, ROAD_CENTERLINE_ZOOM)
    tiles, inverse = np.unique(np.c_[fx, fy].astype(np.int64), axis=0, return_inverse=True)
    order = np.argsort(inverse.ravel(), kind="stable")
    found = np.zeros(len(lon), dtype=np.bool_)
    for (x, y), at in zip(tiles.tolist(), np.split(order, np.cumsum(np.bincount(inverse.ravel()))[:-1])):
        segments = _segments(x, y)
        if not len(segments):
            continue
        scale = np.array([np.cos(np.radians(lat[at[0]])), 1.0]) * _DEGREE_M
        segments[:, :4] *= np.r_[scale, scale]
        unit = heading[at] / np.maximum(np.hypot(*heading[at].T), 1e-9)[:, None]
        found[at] = _on_bridge(np.c_[np.c_[lon[at], lat[at]] * scale, unit], segments, _SAME_ROAD_M, _SAME_ROAD_COS)
    return found

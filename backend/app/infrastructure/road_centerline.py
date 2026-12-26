"""国土地理院の道路中心線（ベクトルタイルの提供実験）の置き場と、道の上の地点がこの地図で何の上かの読み方。

配信元の本文（GeoJSON）を解釈せず、gzip で縮めて置く。日本の緯度での位置は OSM の道と数mずれるので、近さと向きで同じ道の線を選ぶ。
"""

import gzip
import itertools
import json
import logging
from pathlib import Path
from typing import Any

import numpy as np
from numba import njit
from numpy.typing import NDArray

from app.domain.geo import KM_PER_DEGREE_LATITUDE, km_per_degree_longitude
from app.domain.gsi_tiles import ROAD_CENTERLINE_PRODUCT, ROAD_CENTERLINE_STATES, ROAD_CENTERLINE_ZOOM
from app.domain.region import WEB_MERCATOR_HALF_M, tile_position
from app.infrastructure import data_paths
from app.infrastructure.data_paths import FETCH_PART_SUFFIX

logger = logging.getLogger("ridecompass.road_centerline")

TILE_ROOT = data_paths.DATA_DIR / "gsi_road"

#: 同じ道の線とみなす距離の上限（m）と、向きの差の余弦の下限（45度）。OSM の橋の端から一番近い中心線までの距離は、荒川・多摩の丘・
#: 奥多摩で9割が8m以内。
_SAME_ROAD_M = 10.0
_SAME_ROAD_COS = np.cos(np.radians(45))


def tile_url_path(x: int, y: int) -> str:
    return f"xyz/{ROAD_CENTERLINE_PRODUCT}/{ROAD_CENTERLINE_ZOOM}/{x}/{y}.geojson"


def _tile_path(x: int, y: int) -> Path:
    return TILE_ROOT / str(x) / f"{y}.geojson.gz"


def _features(content: bytes) -> list[dict[str, Any]] | None:
    """配信元の本文の線。線として読めない本文（JSON の数でない「30.」が混じる等）は None。"""
    try:
        features = json.loads(content)["features"]
    except (ValueError, KeyError, TypeError):
        return None
    return features if isinstance(features, list) else None


def readable(content: bytes) -> bool:
    """配信元の本文を、読み手が線として読めるか。"""
    return _features(content) is not None


def write_tile(x: int, y: int, content: bytes) -> None:
    """一時ファイルへ書いてから移す。半端なファイルが「取得済み」に見えないように。"""
    path = _tile_path(x, y)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + FETCH_PART_SUFFIX)
    temporary.write_bytes(gzip.compress(content, compresslevel=1))
    temporary.replace(path)


def _segments(x: int, y: int) -> NDArray[np.float64]:
    """タイルの線を1本ずつの線分にした、両端の経度・緯度と、`ROAD_CENTERLINE_STATES`の番号（ほかの状態は-1）の行。置き場に無い
    タイルと、線として読めないタイルは0行。"""
    path = _tile_path(x, y)
    rows = []
    features = _features(gzip.decompress(path.read_bytes())) if path.exists() else []
    if features is None:
        logger.warning("道路中心線のタイル %d/%d が線として読めないので使わない", x, y)
        features = []
    for feature in features:
        geometry, state = feature["geometry"], feature["properties"]["state"]
        number = ROAD_CENTERLINE_STATES.index(state) if state in ROAD_CENTERLINE_STATES else -1
        for line in [geometry["coordinates"]] if geometry["type"] == "LineString" else geometry["coordinates"]:
            rows += [(*a[:2], *b[:2], number) for a, b in zip(line, line[1:])]
    return np.array(rows, dtype=np.float64).reshape(-1, 5)


@njit(cache=True, nogil=True)
def _nearest_state(points: np.ndarray, segments: np.ndarray, near_m: float, near_cos: float) -> np.ndarray:
    """点（位置 x・y と、道の向きの単位ベクトル。m）ごとの、同じ道の一番近い線分の状態の番号。同じ道の線分が無ければ-1。"""
    found = np.full(len(points), -1, dtype=np.int64)
    for p in range(len(points)):
        px, py, dx, dy = points[p]
        best = near_m
        for s in range(len(segments)):
            ax, ay, bx, by, state = segments[s]
            length = np.hypot(bx - ax, by - ay)
            if length == 0:
                continue
            ux, uy = (bx - ax) / length, (by - ay) / length
            if abs(ux * dx + uy * dy) < near_cos:
                continue
            t = min(max((px - ax) * ux + (py - ay) * uy, 0.0), length)
            distance = np.hypot(ax + ux * t - px, ay + uy * t - py)
            if distance <= best:
                best, found[p] = distance, int(state)
    return found


def road_states(lon: NDArray[np.float64], lat: NDArray[np.float64], heading: NDArray[np.float64]) -> NDArray[np.int64]:
    """道の上の点が、国土地理院の地図で何の上か（`ROAD_CENTERLINE_STATES`の番号）。`heading`は道の向き（点ごとの、東向き・北向きの長さ）。
    ふつうの道の上の点・地図に同じ道の線が無い点・置き場にタイルの無い点は-1。"""
    fx, fy = tile_position(lon, lat, ROAD_CENTERLINE_ZOOM)
    tiles, inverse = np.unique(np.c_[fx, fy].astype(np.int64), axis=0, return_inverse=True)
    order = np.argsort(inverse.ravel(), kind="stable")
    found = np.full(len(lon), -1, dtype=np.int64)
    for _, at in zip(tiles, np.split(order, np.cumsum(np.bincount(inverse.ravel()))[:-1])):
        # 線はタイルの境目で切れているので、点の近さの内に入る隣のタイルも読む（Web Mercator の長さは地表の長さより長い）。
        near = _SAME_ROAD_M / np.cos(np.radians(lat[at[0]])) * 2**ROAD_CENTERLINE_ZOOM / (2 * WEB_MERCATOR_HALF_M)
        around = itertools.product(*(range(int(f[at].min() - near), int(f[at].max() + near) + 1) for f in (fx, fy)))
        segments = np.concatenate([_segments(*tile) for tile in around])
        scale = np.array([km_per_degree_longitude(lat[at[0]]), KM_PER_DEGREE_LATITUDE]) * 1000
        segments[:, :4] *= np.r_[scale, scale]
        unit = heading[at] / np.maximum(np.hypot(*heading[at].T), 1e-9)[:, None]
        found[at] = _nearest_state(np.c_[np.c_[lon[at], lat[at]] * scale, unit], segments, _SAME_ROAD_M, _SAME_ROAD_COS)
    return found

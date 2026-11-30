"""地図の場所の升目。道路網の区間を場所の順に並べ（`domain/road_network_build.py: build_road_network`）、範囲を切り出すときは
範囲に掛かる升目の行だけを読む（`domain/road_network.py: rows_in_bbox`）。

升目は座標の単位（`domain/geo.py: COORDINATE_UNITS_PER_DEGREE`）の経度・緯度を、段ごとに縦横2つずつに割ったもの（段0は全球の
1つ）。外接矩形は、幅と高さが升目の1辺に収まる一番細かい段（`FINEST_LEVEL`まで）の、矩形の最小の角が入る升目に入る。矩形は
その升目から、経度・緯度とも1つ先の升目までに収まる。
"""

import numpy as np
import numpy.typing as npt

from app.domain.search_graph import range_positions

#: 一番細かい段。この段の升目の1辺は座標の単位で`2**(32 - FINEST_LEVEL)`（緯度で約180m）。これより小さい矩形もこの段に入る。
FINEST_LEVEL = 18

#: 座標の単位の int32 を、0から始まる32ビットの値へずらす量。
_OFFSET = 2**31
#: 升目の鍵の、段を置く桁と、経度の升目の番号を置く桁。
_LEVEL_SHIFT = 2 * FINEST_LEVEL
_X_SHIFT = FINEST_LEVEL


def _shifted(units: npt.ArrayLike) -> np.ndarray:
    return np.asarray(units, dtype=np.int64) + _OFFSET


def cell_key(level: npt.ArrayLike, x: npt.ArrayLike, y: npt.ArrayLike) -> np.ndarray:
    """段`level`の升目`(x, y)`（経度・緯度の番号）の鍵。段の中では経度の番号の順、同じ経度では緯度の番号の順に並ぶ。"""
    return ((np.asarray(level, dtype=np.int64) << _LEVEL_SHIFT) | (np.asarray(x, dtype=np.int64) << _X_SHIFT)
            | np.asarray(y, dtype=np.int64))


def cells_of(min_lon: np.ndarray, min_lat: np.ndarray, max_lon: np.ndarray, max_lat: np.ndarray
             ) -> tuple[np.ndarray, np.ndarray]:
    """座標の単位の外接矩形ごとの、入る升目の鍵（`cell_key`）と、並べる順の値。順の値は段の順、同じ段では場所の曲線
    （ヒルベルト曲線）の上の順で、升目が同じなら同じ値になる——同じ段の升目を曲線の順に並べると、近い升目が近くに並ぶ。"""
    low_x, low_y = _shifted(min_lon), _shifted(min_lat)
    size = np.maximum(_shifted(max_lon) - low_x, _shifted(max_lat) - low_y)
    level = np.zeros(len(low_x), dtype=np.int64)
    for finer in range(1, FINEST_LEVEL + 1):
        level += size <= 2 ** (32 - finer)
    x, y = low_x >> (32 - level), low_y >> (32 - level)
    curve = _hilbert_order(x << (FINEST_LEVEL - level), y << (FINEST_LEVEL - level))
    return cell_key(level, x, y), (level << _LEVEL_SHIFT) | curve


def _hilbert_order(x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """一番細かい段の升目`(x, y)`の、ヒルベルト曲線の上の順。粗い段の升目は、その最小の角の一番細かい升目の順で並べる
    （曲線は粗い升目の中の細かい升目を続けて通るので、粗い段の升目どうしの順も曲線の順になる）。"""
    x, y = x.copy(), y.copy()
    order = np.zeros(len(x), dtype=np.int64)
    side = 1 << FINEST_LEVEL
    s = side >> 1
    while s > 0:
        rx, ry = (x & s) > 0, (y & s) > 0
        order += s * s * ((3 * rx) ^ ry)
        flip = ~ry & rx
        x = np.where(flip, side - 1 - x, x)
        y = np.where(flip, side - 1 - y, y)
        x, y = np.where(~ry, y, x), np.where(~ry, x, y)
        s >>= 1
    return order


def covering_cell_ranges(low_lon: int, low_lat: int, high_lon: int, high_lat: int, keys: np.ndarray
                         ) -> np.ndarray:
    """座標の単位の範囲に外接矩形が重なりうる升目の、昇順の鍵`keys`の中の位置（昇順）。段ごと・経度の番号ごとに、緯度の番号の
    続いた鍵の範囲を二分探索で引く——範囲の升目を1つずつ数えない。"""
    found = []
    low_x, low_y, high_x, high_y = (int(value) + _OFFSET for value in (low_lon, low_lat, high_lon, high_lat))
    for level in range(FINEST_LEVEL + 1):
        shift, last = 32 - level, (1 << level) - 1
        # 矩形は入る升目から1つ先の升目までに収まるので、範囲の1つ手前の升目から見る。
        x0, x1 = max((low_x >> shift) - 1, 0), min(high_x >> shift, last)
        y0, y1 = max((low_y >> shift) - 1, 0), min(high_y >> shift, last)
        if x0 > x1 or y0 > y1:
            continue
        xs = np.arange(x0, x1 + 1, dtype=np.int64)
        low = np.searchsorted(keys, cell_key(level, xs, y0), side="left")
        high = np.searchsorted(keys, cell_key(level, xs, y1), side="right")
        found.append(range_positions(low, high - low))
    return np.concatenate(found) if found else np.zeros(0, dtype=np.int64)

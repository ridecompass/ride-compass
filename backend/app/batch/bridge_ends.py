"""橋の近くの、道の高さでない標高を捨て、両側の標高を直線で結ぶ（`derive_elevation.py`が橋の頂点と、橋に続く道に当てる計算）。

配信元のDEMは橋を取り除いた地面の高さなので、橋の上と、橋の端のすぐ外では、道の高さではない値（川岸や谷へ落ちる斜面の途中）を返す。
値を直すのではなく、橋の影響を受けた点を捨てて、残った両側の点の間を直線で結ぶ。

**どこまで捨てるか**（橋の端ごと、端から一番まっすぐ続く地面の道に沿って）:

1. 橋の終わりは、OSM の橋の端と、国土地理院の道路中心線の橋（`road_centerline.py`）が続く所の、外側の方。
2. 標高を引くまわりの画素が全部、橋の終わりの線（道に垂直）より外へ出る所まで。画素が1つでも線の内側にあると、橋を取り除いた地面の値が混ざる。
3. 橋も続く道も通過交通のある道なら、先`GRADE_LENGTH_M`の上りが`MAX_ROAD_GRADE`以下になる所まで延ばす。そのような道はそれより急に作らない
   （道路構造令）ので、残る急な上りは橋の影響とみなす。結んだ線の勾配が上限を超えるなら延ばさない。

捨てた範囲の中の頂点に接するほかの道は、頂点の次の標高の点まで捨てる。

**両側を直線で結ぶ**のは、橋と捨てた範囲を長さに比例する抵抗の網とみなし、範囲の外の標高を固定して解くことに当たる。1本の橋なら両側を結ぶ
直線になり、橋の上で分かれる道・続けて並ぶ橋でも、同じ頂点は1つの高さになる。
"""

import math
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

import numpy as np
from numba import njit
from numpy.typing import NDArray
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.sparse.linalg import spsolve

from app.batch.road_average import GRADE_LENGTH_M
from app.domain.geo import EARTH_RADIUS_KM
from app.domain.gsi_tiles import DEM_PRODUCT_MAX_ZOOM, GSI_TILE_SIZE_PX
from app.domain.region import tile_position
from app.infrastructure.dem_elevation import elevations_at
from app.infrastructure.road_centerline import on_bridge

#: 区間の種類。
GROUND, BRIDGE, TUNNEL = 0, 1, 2
#: 道がまっすぐ続くとみなす、進む向きの差の上限の余弦（45度）。
STRAIGHT_COS = math.cos(math.radians(45))
#: 配信元が標高から取り除く道路橋の、一番短い長さ（m）。横断歩道橋には長さの条件が無い（国土地理院 技術資料 A1-No.310 第38条、
#: https://www.gsi.go.jp/common/000258818.pdf ）。
SHORTEST_REMOVED_BRIDGE_M = 5.0
#: 通過交通のある道の一番急な縦断勾配（割合）。道路構造令第20条の上限（https://laws.e-gov.go.jp/law/345CO0000000320 ）。
MAX_ROAD_GRADE = 0.12
#: 国土地理院の橋を、OSM の橋の端のまわりのこの距離（m）の中から探す。
MATCH_AROUND_END_M = 40
#: 橋の端から外へたどる道のりの上限（m）と、橋の終わりから画素が外へ出る所を探す道のり（m）。
_REACH_M = 300
_CLEAR_WITHIN_M = 30
#: DEM5A の元の格子の、1度あたりの数（0.2秒おき）。タイルの画素は、この格子から作られている。
_DEM5A_PER_DEGREE = 18_000
_DEGREE_M = math.radians(1) * EARTH_RADIUS_KM * 1000
#: 区間・道ごとの道のりを1本の数の並びに載せるときの間（m）。どの区間・道よりも長い。
_APART_M = 1e6
#: 一度に見る橋の端の数（端ごとに数百の点を並べる）。
_BATCH = 5_000


@dataclass(frozen=True)
class Network:
    """道路網の区間。区間は並びの位置で、区間の端は「区間×2（終わりの端は＋1）」で、頂点は0からの番号で指す。"""

    #: 端ごとの、頂点と、端を出る向き（北からの角度、ラジアン）。
    node: NDArray[np.int64]
    leaving_rad: NDArray[np.float64]
    #: 区間ごとの、長さ・断面の刻みの数・種類・階段か・通過交通のある道か。
    length_m: NDArray[np.float64]
    steps: NDArray[np.int32]
    kind: NDArray[np.int8]
    stairs: NDArray[np.bool_]
    major: NDArray[np.bool_]
    #: 頂点`n`に接する端は`ends[first[n]:first[n + 1]]`。
    first: NDArray[np.int64]
    ends: NDArray[np.int64]

    @classmethod
    def of(cls, node: NDArray[np.int64], leaving_rad: NDArray[np.float64], length_m: NDArray[np.float64], steps: NDArray[np.int32],
           kind: NDArray[np.int8], stairs: NDArray[np.bool_], major: NDArray[np.bool_], footway: NDArray[np.bool_]) -> "Network":
        """配信元が取り除かない短い道路橋（つながる橋の長さの合計で見る。`footway`は歩道・階段の区間）は、地面の道として扱う。"""
        nodes = int(node.max()) + 1
        bridges = np.flatnonzero(kind == BRIDGE)
        _, group = connected_components(coo_matrix((np.ones(len(bridges)), (node[2 * bridges], node[2 * bridges + 1])),
                                                   shape=(nodes, nodes)), directed=False)
        group = group[node[2 * bridges]]
        removed = (np.bincount(group, length_m[bridges]) >= SHORTEST_REMOVED_BRIDGE_M) | (np.bincount(group, footway[bridges]) > 0)
        kind = kind.copy()
        kind[bridges[~removed[group]]] = GROUND
        return cls(node, leaving_rad, length_m, steps, kind, stairs, major,
                   np.r_[0, np.cumsum(np.bincount(node))], np.argsort(node, kind="stable"))

    def touching(self, kind: int) -> NDArray[np.bool_]:
        """頂点ごとの、種類`kind`の区間に接するか。"""
        found = np.zeros(len(self.first) - 1, dtype=np.bool_)
        found[self.node[np.repeat(self.kind == kind, 2)]] = True
        return found


@dataclass(frozen=True)
class Lines:
    """区間`roads`（番号の順）の形。始まりからの道のりで位置を引く。"""

    roads: NDArray[np.int64]
    #: 形の点の位置（`roads`の何番目の区間か×`_APART_M`＋区間の始まりからの道のり）と、経度・緯度。
    key: NDArray[np.float64]
    lon: NDArray[np.float64]
    lat: NDArray[np.float64]

    @classmethod
    def of(cls, roads: NDArray[np.int64], length_m: NDArray[np.float64], line: NDArray[np.int64], lon_lat: NDArray[np.float64]) -> "Lines":
        """`length_m`は`roads`ごとの長さ、`line`は形の点`lon_lat`が`roads`の何番目の区間のものか。"""
        lon, lat = lon_lat.T
        step = np.hypot(np.diff(lon, prepend=lon[:1]) * np.cos(np.radians(lat)), np.diff(lat, prepend=lat[:1]))
        starts = np.flatnonzero(np.diff(line, prepend=-1))
        along = np.cumsum(step)
        along -= along[starts][line]
        whole = np.maximum(along[np.r_[starts[1:], len(line)] - 1], 1e-12)
        return cls(roads, line * _APART_M + along / whole[line] * length_m[line], lon, lat)

    def at(self, road: NDArray[np.int64], along_m: NDArray[np.float64]) -> tuple[NDArray[np.float64], NDArray[np.float64]]:
        key = np.searchsorted(self.roads, road) * _APART_M + along_m
        return np.interp(key, self.key, self.lon), np.interp(key, self.key, self.lat)


@dataclass(frozen=True)
class Paths:
    """道なりにたどった道。道`p`の区間は`first[p]`から`first[p + 1]`の前まで、離れていく順。"""

    first: NDArray[np.int64]
    #: 区間に入る端と、道の始まりからその端までの道のり。
    end: NDArray[np.int64]
    start_m: NDArray[np.float64]
    #: 道ごとの長さ。
    total_m: NDArray[np.float64]

    def at(self, network: Network, lines: Lines, path: NDArray[np.int64],
           along_m: NDArray[np.float64]) -> tuple[NDArray[np.float64], NDArray[np.float64]]:
        """道`path`の、始まりから`along_m`の位置の経度・緯度。"""
        key = self.start_m + np.repeat(np.arange(len(self.first) - 1), np.diff(self.first)) * _APART_M
        i = np.searchsorted(key, along_m + path * _APART_M, side="right") - 1
        road = self.end[i] >> 1
        length = network.length_m[road]
        inside = np.minimum(along_m - self.start_m[i], length)
        return lines.at(road, np.where(self.end[i] & 1, length - inside, inside))


@njit(cache=True, nogil=True)
def _straightest(came: int, kind: int, least: float, node: np.ndarray, leaving: np.ndarray, first: np.ndarray, ends: np.ndarray,
                 kinds: np.ndarray, stairs: np.ndarray) -> int:
    """端`came`から頂点へ着いたあと、一番まっすぐ続く種類`kind`の区間（向きの差の余弦が`least`より大きいもの）へ入る端。無ければ -1。"""
    best, chosen = least, -1
    for i in range(first[node[came]], first[node[came] + 1]):
        end = ends[i]
        road = end >> 1
        if kinds[road] != kind or stairs[road] or road == came >> 1:
            continue
        straight = -np.cos(leaving[end] - leaving[came])
        if straight > best:
            best, chosen = straight, end
    return chosen


@njit(cache=True, nogil=True)
def _walk(starts: np.ndarray, kind: int, stop: np.ndarray, limit_m: float, node: np.ndarray, leaving: np.ndarray, length: np.ndarray,
          first: np.ndarray, ends: np.ndarray, kinds: np.ndarray, stairs: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """端`starts`から入り、種類`kind`の区間をまっすぐ、`stop`の頂点か`limit_m`に届くまでたどる。一度通った区間には戻らない。"""
    path_first = np.zeros(len(starts) + 1, dtype=np.int64)
    total = np.zeros(len(starts))
    found, start_m = [0 for _ in range(0)], [0.0 for _ in range(0)]
    for p in range(len(starts)):
        end, begin, reached = starts[p], len(found), 0.0
        while end >= 0:
            passed = False
            for i in range(begin, len(found)):
                passed = passed or found[i] >> 1 == end >> 1
            if passed:
                break
            found.append(end)
            start_m.append(reached)
            reached += length[end >> 1]
            if reached >= limit_m or stop[node[end ^ 1]]:
                break
            end = _straightest(end ^ 1, kind, STRAIGHT_COS, node, leaving, first, ends, kinds, stairs)
        path_first[p + 1], total[p] = len(found), reached
    return path_first, np.array(found), np.array(start_m), total


def _paths(network: Network, starts: NDArray[np.int64], kind: int, stop: NDArray[np.bool_], limit_m: float) -> Paths:
    n = network
    return Paths(*_walk(starts, kind, stop, limit_m, n.node, n.leaving_rad, n.length_m, n.first, n.ends, n.kind, n.stairs))


@njit(cache=True, nogil=True)
def _next_point(after_m: np.ndarray, path_first: np.ndarray, path_end: np.ndarray, start_m: np.ndarray, length: np.ndarray,
                steps: np.ndarray) -> np.ndarray:
    """道ごとの、始まりから`after_m`より先の最初の断面の点までの道のり。無ければ無限大。"""
    found = np.full(len(after_m), np.inf)
    for p in range(len(after_m)):
        for i in range(path_first[p], path_first[p + 1]):
            road = path_end[i] >> 1
            spacing = length[road] / steps[road]
            k = max(np.floor((after_m[p] - start_m[i]) / spacing + 1e-6) + 1, 1.0)
            if k <= steps[road]:
                found[p] = start_m[i] + k * spacing
                break
    return found


@njit(cache=True, nogil=True)
def _discard(until_m: np.ndarray, path_first: np.ndarray, path_end: np.ndarray, start_m: np.ndarray, node: np.ndarray, length: np.ndarray,
             steps: np.ndarray, kinds: np.ndarray, inside: np.ndarray, tunnel: np.ndarray) -> np.ndarray:
    """端ごとの、その頂点から標高を捨てる道のり（捨てない端は0）。`inside`（捨てた範囲の中の頂点）へは、途中の頂点を足す。"""
    reach = np.zeros(2 * len(length))
    for p in range(len(until_m)):
        for i in range(path_first[p], path_first[p + 1]):
            end, left = path_end[i], until_m[p] - start_m[i]
            if left <= 1e-6:
                break
            reach[end] = max(reach[end], min(left, length[end >> 1]))
            if left > length[end >> 1] + 1e-6 and not tunnel[node[end ^ 1]]:
                inside[node[end ^ 1]] = True
    for end in range(len(reach)):
        if inside[node[end]] and kinds[end >> 1] == GROUND and reach[end] == 0:
            reach[end] = length[end >> 1] / steps[end >> 1]
    return reach


@dataclass(frozen=True)
class BridgeHeights:
    """頂点（番号）の高さと、区間の端（番号）ごとの、その頂点から標高を捨てて直線にする道のり。"""

    node: NDArray[np.int64]
    height_m: NDArray[np.float64]
    end: NDArray[np.int64]
    reach_m: NDArray[np.float64]
    #: 道の続く橋の端・国土地理院の橋が OSM より外まで続いた端・急な上りが終わる所まで延ばした端・測った標高に届かず決まらない頂点の数。
    ends: int
    beyond_osm: int
    extended: int
    unsettled: int


@dataclass(frozen=True)
class _Ends:
    """橋の端ごとの、橋へ入る端（番号）と、外へ続く地面の道・橋の上を戻る道。"""

    bridge: NDArray[np.int64]
    ahead: Paths
    back: Paths

    @classmethod
    def of(cls, network: Network, tunnel: NDArray[np.bool_]) -> "_Ends":
        n = network
        ground = n.touching(GROUND)
        ends = np.flatnonzero(np.repeat(n.kind == BRIDGE, 2))
        ends = ends[ground[n.node[ends]] & ~tunnel[n.node[ends]]]
        onward = np.array([_straightest(end, GROUND, -np.inf, n.node, n.leaving_rad, n.first, n.ends, n.kind, n.stairs)
                           for end in ends.tolist()],
                          dtype=np.int64)
        ends, onward = ends[onward >= 0], onward[onward >= 0]
        return cls(ends, _paths(n, onward, GROUND, n.touching(BRIDGE) | tunnel, _REACH_M + GRADE_LENGTH_M),
                   _paths(n, ends, BRIDGE, ground, MATCH_AROUND_END_M + 1))

    def at(self, network: Network, lines: Lines, which: NDArray[np.int64],
           along_m: NDArray[np.float64]) -> tuple[NDArray[np.float64], NDArray[np.float64]]:
        """橋の端`which`（行ごと）の、外へ`along_m`（行と列。橋の上は負）の位置。道が続かない所は、道の終わり。"""
        path = np.broadcast_to(which[:, None], along_m.shape)
        along_m = np.clip(along_m, -self.back.total_m[path], self.ahead.total_m[path])
        lon, lat = np.empty(along_m.shape), np.empty(along_m.shape)
        for paths, side in ((self.ahead, along_m >= 0), (self.back, along_m < 0)):
            lon[side], lat[side] = paths.at(network, lines, path[side], np.abs(along_m[side]))
        return lon, lat


def _bridge_goes_on_m(network: Network, ends: _Ends, lines: Lines, which: NDArray[np.int64]) -> NDArray[np.float64]:
    """橋の端`which`ごとの、OSM の端から外へ国土地理院の橋が続く道のり（続かなければ0）。"""

    def bridged(rows: NDArray[np.int64], along: NDArray[np.float64]) -> NDArray[np.bool_]:
        at = np.broadcast_to(along, (len(rows), len(along)))
        lon, lat = ends.at(network, lines, rows, at)
        (lon0, lat0), (lon1, lat1) = (ends.at(network, lines, rows, at + d) for d in (-1.0, 1.0))
        heading = np.stack([(lon1 - lon0) * np.cos(np.radians(lat)), lat1 - lat0], axis=-1)
        exists = (at >= -ends.back.total_m[rows][:, None]) & (at <= ends.ahead.total_m[rows][:, None])
        found = np.zeros(at.shape, dtype=np.bool_)
        found[exists] = on_bridge(lon[exists], lat[exists], heading[exists])
        return found

    along = np.arange(-MATCH_AROUND_END_M, _REACH_M + 2.0)
    near = 2 * MATCH_AROUND_END_M + 1
    bridge = np.zeros((len(which), len(along)), dtype=np.bool_)
    bridge[:, :near] = bridged(which, along[:near])
    # 近くで終わらない橋だけ、先を見る。
    longer = np.flatnonzero(bridge[:, near - 1])
    bridge[longer, near:-1] = bridged(which[longer], along[near:-1])
    nearest = np.where(bridge[:, :near], np.abs(along[:near]), np.inf).argmin(axis=1)
    over = (~bridge & (np.arange(len(along)) > nearest[:, None])).argmax(axis=1)
    return np.where(bridge[:, :near].any(axis=1), np.maximum(along[over] - 0.5, 0.0), 0.0)


def _clear_of_bridge_m(network: Network, ends: _Ends, lines: Lines, which: NDArray[np.int64],
                       bridge_end_m: NDArray[np.float64]) -> NDArray[np.float64]:
    """橋の端`which`ごとの、標高を引くまわりの画素が全部、橋の終わりの線より外へ出る所。`_CLEAR_WITHIN_M`の内に無ければ、道がその先まで
    続くなら橋の終わり、続かないなら無限大。"""
    lon0, lat0 = ends.at(network, lines, which, bridge_end_m[:, None])
    lon1, lat1 = ends.at(network, lines, which, bridge_end_m[:, None] + 5)
    scale = _DEGREE_M * np.cos(np.radians(lat0))
    ux, uy = (lon1 - lon0) * scale, (lat1 - lat0) * _DEGREE_M
    size = np.hypot(ux, uy)
    ux, uy = ux / np.maximum(size, 1e-9), uy / np.maximum(size, 1e-9)

    total = ends.ahead.total_m[which]
    along = bridge_end_m[:, None] + np.arange(_CLEAR_WITHIN_M + 1.0)
    lon, lat = ends.at(network, lines, which, along)
    # 引く位置から、値を引く4画素と、その画素を作った元の格子の4点への、東・北向きの長さ。
    zoom = DEM_PRODUCT_MAX_ZOOM["dem5a"]
    px, py = (v * GSI_TILE_SIZE_PX - 0.5 for v in tile_position(lon, lat, zoom))
    pixel_m = 360 / (GSI_TILE_SIZE_PX * 2**zoom) * scale
    lowest = np.full(along.shape, np.inf)
    corners = [(i, j) for i in (0, 1) for j in (0, 1)]
    for i, j in corners:
        east, north = (np.floor(px) + i - px) * pixel_m, -(np.floor(py) + j - py) * pixel_m
        lowest = np.minimum(lowest, east * ux + north * uy)
        gx = (lon + east / scale) * _DEM5A_PER_DEGREE - 0.5
        gy = (lat + north / _DEGREE_M) * _DEM5A_PER_DEGREE - 0.5
        for a, b in corners:
            lowest = np.minimum(lowest, (east + (np.floor(gx) + a - gx) / _DEM5A_PER_DEGREE * scale) * ux
                                + (north + (np.floor(gy) + b - gy) / _DEM5A_PER_DEGREE * _DEGREE_M) * uy)
    outside = (lon - lon0) * scale * ux + (lat - lat0) * _DEGREE_M * uy + lowest >= 0
    clear = outside & (along <= total[:, None]) & (size > 0.5)
    return np.where(clear.any(axis=1), bridge_end_m + clear.argmax(axis=1),
                    np.where(total > bridge_end_m + _CLEAR_WITHIN_M, bridge_end_m, np.inf))


def _past_steep_climb(network: Network, ends: _Ends, lines: Lines,
                      until_m: NDArray[np.float64]) -> tuple[NDArray[np.int64], NDArray[np.float64], NDArray[np.float64]]:
    """捨てる範囲を急な上りの終わりまで延ばす橋の端と、延ばした先の道のり・標高。"""
    n, ahead = network, ends.ahead

    def elevation(path: NDArray[np.int64], along: NDArray[np.float64]) -> NDArray[np.float64]:
        return elevations_at(*ahead.at(n, lines, path, along))[0]

    def climb(path: NDArray[np.int64], along: NDArray[np.float64]) -> NDArray[np.float64]:
        return (elevation(path, along + GRADE_LENGTH_M) - elevation(path, along)) / GRADE_LENGTH_M

    seen = np.flatnonzero(n.major[ends.bridge >> 1] & n.major[ahead.end[ahead.first[:-1]] >> 1]
                          & (until_m + GRADE_LENGTH_M <= ahead.total_m))
    path, along = [np.empty(0, np.int64)], [np.empty(0)]
    for p in seen[climb(seen, until_m[seen]) > MAX_ROAD_GRADE].tolist():
        for i in range(ahead.first[p], ahead.first[p + 1]):
            road = ahead.end[i] >> 1
            if not n.major[road]:
                break
            at = ahead.start_m[i] + n.length_m[road] * np.arange(1, n.steps[road] + 1) / n.steps[road]
            at = at[(at > until_m[p] + 1e-6) & (at <= min(_REACH_M, ahead.total_m[p] - GRADE_LENGTH_M))]
            path.append(np.full(len(at), p))
            along.append(at)
    points, points_m = np.concatenate(path), np.concatenate(along)
    gentle = climb(points, points_m) <= MAX_ROAD_GRADE
    extended, at_first = np.unique(points[gentle], return_index=True)
    extended_m = points_m[gentle][at_first]
    return extended, extended_m, elevation(extended, extended_m)


def _joined(network: Network, reach_m: NDArray[np.float64], inside: NDArray[np.bool_], lines: Lines,
            tunnel_m: NDArray[np.float64]) -> NDArray[np.float64]:
    """捨てた範囲の中の頂点（`inside`）の高さ（頂点ごと。範囲の外の頂点と、測った標高に届かない頂点は NaN）。"""
    n = network
    begin = 2 * np.arange(len(n.kind))
    covered = reach_m[begin] + reach_m[begin + 1]
    whole = (n.kind == BRIDGE) | ((covered > 0) & (covered >= n.length_m - 1e-6))
    links = whole & inside[n.node[begin]] & inside[n.node[begin + 1]]
    # 範囲の外の標高につながる端: 橋の向こうがトンネルの頂点か、地面の区間の捨てた範囲の終わり。
    held = np.flatnonzero(inside[n.node] & ~np.repeat(links, 2) & (np.repeat(n.kind == BRIDGE, 2) | (reach_m > 0)))
    road = held >> 1
    bridge, length = n.kind[road] == BRIDGE, n.length_m[road]
    reach = np.where(bridge, length, reach_m[held])
    value = np.where(reach >= length - 1e-6, tunnel_m[n.node[held ^ 1]], np.nan)
    measured = np.flatnonzero(~bridge & np.isnan(value))
    value[measured] = elevations_at(*lines.at(road[measured], np.where(held & 1, length - reach, reach)[measured]))[0]
    known = ~np.isnan(value)

    index, size = np.cumsum(inside) - 1, int(inside.sum())
    linked = np.flatnonzero(links)
    a, b = index[n.node[2 * linked]], index[n.node[2 * linked + 1]]
    flow = 1 / np.maximum(n.length_m[linked], 0.1)
    fixed, fixed_flow = index[n.node[held[known]]], 1 / np.maximum(reach[known], 0.1)
    between = coo_matrix((np.r_[flow, flow], (np.r_[a, b], np.r_[b, a])), shape=(size, size)).tocsr()
    leaving = np.asarray(between.sum(axis=1)).ravel() + np.bincount(fixed, fixed_flow, size)
    _, group = connected_components(between, directed=False)
    settled = np.isin(group, group[fixed])
    system = (coo_matrix((leaving, (np.arange(size), np.arange(size))), shape=(size, size)).tocsr() - between)[settled][:, settled]
    heights = np.full(len(inside), np.nan)
    if settled.any():
        heights[np.flatnonzero(inside)[settled]] = spsolve(system.tocsc(), np.bincount(fixed, fixed_flow * value[known], size)[settled])
    return heights


async def bridge_heights(network: Network, tunnel_m: NDArray[np.float64],
                         read_lines: Callable[[NDArray[np.int64]], Awaitable[Lines]]) -> BridgeHeights:
    """橋の近くの頂点の高さと、標高を捨てる道のり。`tunnel_m`はトンネルに接する頂点の、既に決まっている標高（ほかの頂点と値の無い頂点は NaN）。
    `read_lines`は区間（番号の順）の形を読む。"""
    n = network
    tunnel = n.touching(TUNNEL)
    ends = _Ends.of(n, tunnel)
    if not len(ends.bridge):
        nothing = np.empty(0, np.int64)
        return BridgeHeights(nothing, np.empty(0), nothing, np.empty(0), ends=0, beyond_osm=0, extended=0, unsettled=0)
    ahead = ends.ahead
    lines = await read_lines(np.unique(np.r_[ahead.end, ends.back.end] >> 1))
    bridge_end_m, clear_m = np.zeros(len(ends.bridge)), np.zeros(len(ends.bridge))
    for start in range(0, len(ends.bridge), _BATCH):
        which = np.arange(start, min(start + _BATCH, len(ends.bridge)))
        bridge_end_m[which] = np.minimum(_bridge_goes_on_m(n, ends, lines, which), ahead.total_m[which])
        clear_m[which] = _clear_of_bridge_m(n, ends, lines, which, bridge_end_m[which])
    until_m = _next_point(clear_m, ahead.first, ahead.end, ahead.start_m, n.length_m, n.steps)
    extended, extended_m, extended_elevation = _past_steep_climb(n, ends, lines, until_m)

    outskirts: Lines | None = None
    while True:
        longer = until_m.copy()
        longer[extended] = extended_m
        inside = n.touching(BRIDGE) & ~tunnel
        reach = _discard(longer, ahead.first, ahead.end, ahead.start_m, n.node, n.length_m, n.steps, n.kind, inside, tunnel)
        # 延ばすのを取り消すと範囲は狭まるだけなので、形は最初の1回だけ読む。
        outskirts = outskirts or await read_lines(np.unique(np.flatnonzero(reach) >> 1))
        heights = _joined(n, reach, inside, outskirts, tunnel_m)
        kept = np.abs(extended_elevation - heights[n.node[ends.bridge[extended]]]) / extended_m <= MAX_ROAD_GRADE
        if kept.all():
            break
        extended, extended_m, extended_elevation = extended[kept], extended_m[kept], extended_elevation[kept]
    settled, discarded = np.flatnonzero(~np.isnan(heights)), np.flatnonzero(reach)
    return BridgeHeights(settled, heights[settled], discarded, reach[discarded], ends=len(ends.bridge),
                         beyond_osm=int(np.count_nonzero(bridge_end_m)), extended=len(extended), unsettled=int(inside.sum()) - len(settled))

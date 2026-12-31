"""橋・高架・トンネルのまわりの、道の高さでない標高を使わず、両側の標高を直線で結ぶ（`derive_elevation.py`が道路網の全部の区間に当てる計算）。

配信元の DEM は橋を取り除いた地面の高さで、トンネルの上の山も含む。構造物の上と、そのすぐ外では、道の高さではない値（川岸や谷へ落ちる
斜面の途中・坑口の上の山肌）を返す。値を直すのではなく、使わない範囲を位置だけで決め、残った両側の点の間を直線で結ぶ。

**使わない範囲**:

1. 構造物の範囲は、OSM の橋・トンネルの区間と、その端から先の、国土地理院の道路中心線（`road_centerline.py`）でも同じ種類の構造物が途切れず
   続く所。国土地理院の構造物の方が短くても縮めない。
2. 範囲の端から、つながる道のどれに沿っても、`UNREAD_BEYOND_M`まで。道の標高は、範囲の中の地面を写した画素を混ぜて引かれうる。
3. つながる全長が`SHORTEST_REMOVED_BRIDGE_M`に満たない橋は、配信元が標高から取り除かないので、ふつうの道として扱う。

**両側を直線で結ぶ**のは、使わない範囲を長さに比例する抵抗の網とみなし、その外の標高を固定して解くことに当たる。1本の橋なら両側を結ぶ直線に
なり、範囲の中で分かれる道でも、同じ頂点は1つの高さになる。
"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass

import numpy as np
from numpy.typing import NDArray
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components, dijkstra
from scipy.sparse.linalg import spsolve

from app.batch.road_graph import RoadGraph
from app.domain.geo import plane_offsets_m
from app.domain.gsi_tiles import PRODUCT_PRIORITY, ROAD_CENTERLINE_STATES
from app.domain.search_graph import range_members
from app.infrastructure.dem_elevation import elevations_at
from app.infrastructure.road_centerline import road_states

#: 区間の種類。橋とトンネルは`ROAD_CENTERLINE_STATES`の番号。
GROUND = -1
BRIDGE, TUNNEL = (ROAD_CENTERLINE_STATES.index(state) for state in ("橋・高架", "トンネル"))
#: 配信元が標高から取り除く道路橋の、一番短い長さ（m。国土地理院 技術資料 A1-No.310 第38条、
#: https://www.gsi.go.jp/common/000258818.pdf ）。
SHORTEST_REMOVED_BRIDGE_M = 5.0
#: 製品ごとの、標高を引く位置から、混ざりうる元の測った点までの最大の道のり（m）。値を引く画素の対角（z15で5.5m・z14で11m）と、その画素を
#: 作った元の格子の対角（0.2秒で8m・0.4秒で16m）の和。
UNREAD_BEYOND_M = np.array([27.0 if product == "dem" else 5.5 + 8.0 for product in PRODUCT_PRIORITY])
#: 区間ごとの道のりを1本の数の並びに載せるときの間（m）。どの区間よりも長い。
_APART_M = 1e6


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
        step = np.hypot(*plane_offsets_m(np.diff(lat, prepend=lat[:1]), np.diff(lon, prepend=lon[:1]), lat))
        starts = np.flatnonzero(np.diff(line, prepend=-1))
        along = np.cumsum(step)
        along -= along[starts][line]
        whole = np.maximum(along[np.r_[starts[1:], len(line)] - 1], 1e-12)
        return cls(roads, line * _APART_M + along / whole[line] * length_m[line], lon, lat)

    def at(self, graph: RoadGraph, end: NDArray[np.int64], from_end_m: NDArray[np.float64]) -> tuple[NDArray[np.float64], NDArray[np.float64]]:
        """端`end`から区間の中へ`from_end_m`の位置の経度・緯度。"""
        road = end >> 1
        length = graph.length_m[road]
        inside = np.clip(from_end_m, 0.0, length)
        key = np.searchsorted(self.roads, road) * _APART_M + np.where(end & 1, length - inside, inside)
        return np.interp(key, self.key, self.lon), np.interp(key, self.key, self.lat)


ReadLines = Callable[[NDArray[np.int64]], Awaitable[Lines]]


@dataclass(frozen=True)
class Gaps:
    """標高を使わない範囲と、そこに引く直線。"""

    #: 範囲の中の頂点の高さ（範囲の外の頂点と、測った標高に届かない頂点は NaN）。
    height_m: NDArray[np.float64]
    #: 区間ごとの、全体が範囲の中か（両端の頂点の高さの直線になる）。
    whole: NDArray[np.bool_]
    #: 端ごとの、その頂点から標高を使わない道のり（範囲の外の頂点は0）と、そこの標高。
    reach_m: NDArray[np.float64]
    edge_m: NDArray[np.float64]

    def joined(self, graph: RoadGraph, road: NDArray[np.int64], along_m: NDArray[np.float64],
               elevation_m: NDArray[np.float64]) -> NDArray[np.float64]:
        """区間`road`の始まりから`along_m`の点の標高`elevation_m`を、範囲の中だけ直線の値に置き換えたもの。"""
        length = graph.length_m[road]
        begin, finish = (self.height_m[graph.node[2 * road + side]] for side in (0, 1))
        joined = elevation_m.copy()
        for end, height, away in ((2 * road, begin, along_m), (2 * road + 1, finish, length - along_m)):
            reach = self.reach_m[end]
            inside = away < reach - 1e-6
            joined[inside] = (height + (self.edge_m[end] - height) * away / np.maximum(reach, 1e-9))[inside]
        whole = self.whole[road]
        joined[whole] = (begin + (finish - begin) * along_m / np.maximum(length, 1e-9))[whole]
        return joined


def _removed_structures(graph: RoadGraph, kind: NDArray[np.int64]) -> NDArray[np.int64]:
    """つながる全長が短く、配信元が標高から取り除かない橋を、地面の道にした`kind`。"""
    bridges = np.flatnonzero(kind == BRIDGE)
    begin, finish = graph.node[2 * bridges], graph.node[2 * bridges + 1]
    _, group = connected_components(coo_matrix((np.ones(len(bridges)), (begin, finish)), shape=(graph.nodes, graph.nodes)), directed=False)
    short = np.bincount(group[begin], graph.length_m[bridges], minlength=1)[group[begin]] < SHORTEST_REMOVED_BRIDGE_M
    kind = kind.copy()
    kind[bridges[short]] = GROUND
    return kind


async def _goes_on_m(graph: RoadGraph, kind: NDArray[np.int64], read_lines: ReadLines) -> NDArray[np.float64]:
    """端ごとの、構造物の範囲が OSM の構造物の外へ、その端から区間の中へ続く道のり（1m おきに見る。続かなければ0）。"""
    goes_on = np.zeros(2 * len(kind))
    for structure in (BRIDGE, TUNNEL):
        seen = np.zeros(2 * len(kind), dtype=np.bool_)
        nodes = np.unique(graph.node[np.repeat(kind == structure, 2)])
        while len(nodes):
            ends, _ = graph.ends_at(nodes)
            ends = ends[(kind[ends >> 1] == GROUND) & ~seen[ends]]
            seen[ends] = True
            if not len(ends):
                break
            lines = await read_lines(np.unique(ends >> 1))
            ends = ends[_same_structure(graph, lines, ends, np.zeros(len(ends)), structure)]
            steps = np.ceil(graph.length_m[ends >> 1]).astype(np.int64) + 1
            which, step = range_members(np.zeros_like(steps), steps)
            along = np.minimum(step, graph.length_m[ends >> 1][which])
            broken = np.flatnonzero(~_same_structure(graph, lines, ends[which], along, structure))
            # 端ごとの最初の途切れの、1つ手前の点まで続く。途切れなければ区間の全部。
            cut, at = np.unique(which[broken], return_index=True)
            goes_on[ends] = graph.length_m[ends >> 1]
            goes_on[ends[cut]] = along[broken[at] - 1]
            nodes = np.unique(graph.node[np.delete(ends, cut) ^ 1])
    return goes_on


def _same_structure(graph: RoadGraph, lines: Lines, end: NDArray[np.int64], from_end_m: NDArray[np.float64],
                    structure: int) -> NDArray[np.bool_]:
    lon, lat = lines.at(graph, end, from_end_m)
    (lon0, lat0), (lon1, lat1) = (lines.at(graph, end, from_end_m + d) for d in (-1.0, 1.0))
    return road_states(lon, lat, np.stack(plane_offsets_m(lat1 - lat0, lon1 - lon0, lat), axis=-1)) == structure


def _away_m(graph: RoadGraph, structure: NDArray[np.bool_], goes_on: NDArray[np.float64], limit_m: float) -> NDArray[np.float64]:
    """頂点ごとの、構造物の範囲から地面の道に沿った最短の道のり（`limit_m`より遠ければ無限大）。"""
    ends = np.flatnonzero(~np.repeat(structure, 2))
    begin, finish, length = graph.node[ends], graph.node[ends ^ 1], np.maximum(graph.length_m[ends >> 1] - goes_on[ends], 0.0)
    # 疎行列は同じ頂点どうしの道を足し合わせるので、一番短い道だけを渡す。
    order = np.lexsort((length, finish, begin))
    kept = order[np.r_[True, (np.diff(begin[order]) != 0) | (np.diff(finish[order]) != 0)][: len(order)]]
    return dijkstra(coo_matrix((length[kept], (begin[kept], finish[kept])), shape=(graph.nodes, graph.nodes)).tocsr(),
                    indices=np.unique(graph.node[np.repeat(structure, 2)]), min_only=True, limit=limit_m)


def _elevations(graph: RoadGraph, lines: Lines, end: NDArray[np.int64],
                from_end_m: NDArray[np.float64]) -> tuple[NDArray[np.float64], NDArray[np.float64]]:
    """端`end`から区間の中へ`from_end_m`の位置の標高と、その値の`UNREAD_BEYOND_M`（値が無ければ一番長いもの）。"""
    elevation, product = elevations_at(*lines.at(graph, end, from_end_m))
    return elevation, np.where(product < 0, UNREAD_BEYOND_M.max(), UNREAD_BEYOND_M[product])


async def structure_gaps(graph: RoadGraph, kind: NDArray[np.int64], read_lines: ReadLines) -> Gaps:
    """`kind`は区間ごとの OSM の種類（`GROUND`・`BRIDGE`・`TUNNEL`）、`read_lines`は区間（番号の順）の形を読む。"""
    kind = _removed_structures(graph, kind)
    structure = kind != GROUND
    reach, edge = np.zeros(len(graph.node)), np.full(len(graph.node), np.nan)
    if not structure.any():
        return Gaps(np.full(graph.nodes, np.nan), structure, reach, edge)
    goes_on = await _goes_on_m(graph, kind, read_lines)
    away = _away_m(graph, structure, goes_on, UNREAD_BEYOND_M.max())
    near = np.flatnonzero(np.isfinite(away))
    ends, _ = graph.ends_at(near)
    lines = await read_lines(np.unique(ends >> 1))

    # 頂点が範囲の中かは、頂点の標高を採った製品で決まる。
    inside = np.zeros(graph.nodes, dtype=np.bool_)
    inside[near] = away[near] < _elevations(graph, lines, graph.ends[graph.first[near]], np.zeros(len(near)))[1]

    # 地面の区間の端ごとの、使わない道のり。引いた値の製品が求める長さに足りない位置なら、一番長い製品の長さまで延ばす。
    ends = ends[~structure[ends >> 1] & inside[graph.node[ends]]]
    length, from_range = graph.length_m[ends >> 1], away[graph.node[ends]] - goes_on[ends]
    for unread in np.unique(UNREAD_BEYOND_M):
        at = np.minimum(unread - from_range, length)
        elevation, needed = _elevations(graph, lines, ends, at)
        short = reach[ends] == 0
        settled = short & ((needed <= unread) | (at >= length))
        reach[ends[settled]], edge[ends[settled]] = at[settled], elevation[settled]

    begin, finish = 2 * np.arange(len(kind)), 2 * np.arange(len(kind)) + 1
    both = inside[graph.node[begin]] & inside[graph.node[finish]]
    whole = structure | (both & (reach[begin] + reach[finish] >= graph.length_m - 1e-6))
    reach[np.repeat(whole, 2)] = 0
    return Gaps(_heights(graph, inside, whole, reach, edge), whole, reach, edge)


def _heights(graph: RoadGraph, inside: NDArray[np.bool_], whole: NDArray[np.bool_], reach: NDArray[np.float64],
             edge: NDArray[np.float64]) -> NDArray[np.float64]:
    """範囲の中の頂点（`inside`）の高さ。"""
    index, size = np.cumsum(inside) - 1, int(inside.sum())
    linked = np.flatnonzero(whole)
    a, b = index[graph.node[2 * linked]], index[graph.node[2 * linked + 1]]
    flow = 1 / np.maximum(graph.length_m[linked], 0.01)
    held = np.flatnonzero((reach > 0) & ~np.isnan(edge))
    fixed, fixed_flow = index[graph.node[held]], 1 / np.maximum(reach[held], 0.01)
    between = coo_matrix((np.r_[flow, flow], (np.r_[a, b], np.r_[b, a])), shape=(size, size)).tocsr()
    leaving = np.asarray(between.sum(axis=1)).ravel() + np.bincount(fixed, fixed_flow, size)
    _, group = connected_components(between, directed=False)
    settled = np.isin(group, group[fixed])
    heights = np.full(len(inside), np.nan)
    if settled.any():
        system = (coo_matrix((leaving, (np.arange(size), np.arange(size))), shape=(size, size)).tocsr() - between)[settled][:, settled]
        heights[np.flatnonzero(inside)[settled]] = spsolve(system.tocsc(), np.bincount(fixed, fixed_flow * edge[held], size)[settled])
    return heights

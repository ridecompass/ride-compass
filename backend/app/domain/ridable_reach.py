"""切り出した区間のうち、決まった長さのルートが道なりに届くものだけを残す。

地図の上の範囲（`domain/region.py: SearchReach`）は直線の長さで決まるので、道なりには届かない区間を含む。それも探索の土台に組むと、どのルートにも
入らない区間の分までメモリを使う。
"""

from itertools import pairwise

import numpy as np
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import dijkstra

from app.domain.geo import KM_PER_DEGREE_LATITUDE, LatLon, km_per_degree_longitude, to_degrees
from app.domain.region import SearchReach
from app.domain.road_network import RoadSlice


def ridable_within(road: RoadSlice, reach: SearchReach) -> np.ndarray:
    """区間ごとの、`reach`の長さで`reach.stops`を順に通るルートに入りうるか。入りうるものは必ず真。

    地点は道へ寄せると動くので、地点のそば（`SearchReach.near_km`）を通る道の、どの端から出てもよいとして長さを測る。そばの道はどれも残す。
    通れるかは見ない（通れない道も、通れるとして測る）。"""
    length_m = np.asarray(road.network.distance_m[road.rows], dtype=np.float64)
    near = [_near(road, stop, reach.near_km) for stop in reach.stops]
    kept = np.logical_or.reduce(near)
    if not all(edges.any() for edges in near):
        # 近くに道の無い地点がある。どこへ寄せるかが分からないので、外さない。
        return np.ones(road.edge_count, dtype=bool)
    ahead = _roads(road.edge_from, road.edge_to, length_m, road.node_count)
    back = _roads(road.edge_to, road.edge_from, length_m, road.node_count)
    ends = [np.unique(np.concatenate([road.edge_from[edges], road.edge_to[edges]])) for edges in near]
    for (begin, finish), longest_km in zip(pairwise(ends), reach.longest_km, strict=True):
        longest_m = longest_km * 1000
        there = dijkstra(ahead, indices=begin, limit=longest_m, min_only=True)
        rest = dijkstra(back, indices=finish, limit=longest_m, min_only=True)
        kept |= there[road.edge_from] + length_m + rest[road.edge_to] <= longest_m
    return kept


def _near(road: RoadSlice, point: LatLon, within_km: float) -> np.ndarray:
    """区間ごとの、形の外接矩形が地点`point`から`within_km`の中に掛かるか。"""
    network, rows = road.network, road.rows
    south, north = to_degrees(network.edge_min_lat_e7[rows]), to_degrees(network.edge_max_lat_e7[rows])
    west, east = to_degrees(network.edge_min_lon_e7[rows]), to_degrees(network.edge_max_lon_e7[rows])
    away_lat = np.maximum(np.maximum(south - point.latitude, point.latitude - north), 0.0) * KM_PER_DEGREE_LATITUDE
    away_lon = np.maximum(np.maximum(west - point.longitude, point.longitude - east), 0.0) * km_per_degree_longitude(point.latitude)
    return np.hypot(away_lat, away_lon) <= within_km


def _roads(tail: np.ndarray, head: np.ndarray, length_m: np.ndarray, node_count: int) -> csr_matrix:
    """交差点から交差点への長さ。同じ2点を結ぶ道が2本あっても、そのまま並べる（組を渡して作らせると、長さが足される）。"""
    order = np.argsort(tail, kind="stable")
    starts = np.append(0, np.cumsum(np.bincount(tail, minlength=node_count)))
    return csr_matrix((length_m[order], head[order], starts), shape=(node_count, node_count))

"""決まった長さのルートが道なりに届く区間（`app/domain/ridable_reach.py`）を選ぶこと。取りこぼすと出せたはずのルートが欠け、残しすぎるとメモリが足りずに断る。"""

from itertools import pairwise

import numpy as np
import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from app.domain.region import SearchReach
from app.domain.ridable_reach import ridable_within
from app.domain.road_network import slice_rows
from tests.route_world import lattice_ways, node_point, road_network, town_coordinates

_SIZE = 9
_WAYS, _PLACES = lattice_ways(_SIZE), town_coordinates(2)


def _slice_all(network):
    return slice_rows(network, ({}, {}), np.arange(network.edge_count))


def _shortest_m(road, length_m) -> np.ndarray:
    """交差点から交差点への一番短い道（総当たり）。"""
    away = np.full((road.node_count, road.node_count), np.inf)
    np.fill_diagonal(away, 0.0)
    np.minimum.at(away, (road.edge_from, road.edge_to), length_m)
    for middle in range(road.node_count):
        away = np.minimum(away, away[:, middle, None] + away[None, middle])
    return away


@settings(max_examples=40)
@given(data=st.data(), missing=st.sets(st.sampled_from(sorted(_WAYS)), max_size=60), oneway=st.sets(st.sampled_from(sorted(_WAYS)), max_size=40),
       beyond_km=st.floats(0.2, 2.0))
def test_every_road_a_route_of_the_length_can_ride_is_kept_and_none_far_beyond_it(data, missing, oneway, beyond_km):
    ways = {way: ends for way, ends in _WAYS.items() if way not in missing}
    network = road_network(ways, _PLACES, oneway_ways=sorted(oneway - missing))
    road = _slice_all(network)
    length_m = np.asarray(network.distance_m[road.rows], dtype=np.float64)
    stops = data.draw(st.lists(st.integers(0, road.node_count - 1), min_size=2, max_size=3))
    reach = SearchReach.of([node_point(network, int(network.node_osm_id[road.nodes[stop]])) for stop in stops], beyond_km)

    kept = ridable_within(road, reach)

    away = _shortest_m(road, length_m)
    routes = np.array([away[begin, road.edge_from] + length_m + away[road.edge_to, finish] - longest * 1000
                       for (begin, finish), longest in zip(pairwise(stops), reach.longest_km, strict=True)]).min(axis=0)
    assert kept[routes <= -0.01].all()
    # 地点のそばの道は、道なりの長さを見ずに残す。そばから出てもよいとする分も、町の一番長い道1本と合わせて許す。
    near = np.zeros(road.edge_count, dtype=bool)
    for stop in stops:
        far = away[stop] + away[:, stop]
        near |= np.minimum(far[road.edge_from], far[road.edge_to]) <= 4000 * reach.near_km + 4 * length_m.max()
    if reach.near_km * 1000 < length_m.min() / 2:
        assert not kept[(routes > 4 * length_m.max() + 4000 * reach.near_km) & ~near].any()


def test_the_shorter_of_two_roads_between_the_same_places_counts():
    """長いほうや、2本の長さの和で測ると、短いほうで届くルートが欠ける。"""
    places = {1: (35.60, 139.60), 2: (35.61, 139.60), 3: (35.62, 139.60)}
    network = road_network({10: (1, 2), 11: (1, 2), 20: (2, 3)}, places)
    road = _slice_all(network)
    start = node_point(network, 1)

    assert ridable_within(road, SearchReach.of([start, start], 2.3)).all()


def test_roads_across_a_river_are_left_out_and_the_cut_is_marked():
    """まっすぐなら近くても、橋まで回ると長さに収まらない岸は外す。外した道の手前の交差点には、先が切れている印を付ける。
    往復で約6.2km走れ、出発地に着いている1本目（約1km）は、向こうの端から出てもよいとして測るので、4本目まで残る。"""
    along = {(row, col): row * 100 + col + 1 for row in range(2) for col in range(11)}
    places = {node: (35.60 + 0.005 * row, 139.60 + 0.011 * col) for (row, col), node in along.items()}
    ways = {row * 100 + col + 1: (along[row, col], along[row, col + 1]) for row in range(2) for col in range(10)}
    network = road_network({**ways, 900: (along[0, 10], along[1, 10])}, places)
    road = _slice_all(network)
    start = node_point(network, along[0, 0])

    left = road.only(ridable_within(road, SearchReach.of([start, start], 3.1)))

    assert set(network.edge_way_id[left.rows].tolist()) == {1, 2, 3, 4}
    assert network.node_osm_id[left.nodes[left.cut]].tolist() == [along[0, 4]]


@pytest.mark.parametrize("beyond_km", [0.1, 1.0])
def test_nothing_is_left_out_while_no_road_is_near_a_place(beyond_km):
    """どこへ寄せるかが分からないうちに外すと、寄せる先の道が消える。"""
    network = road_network(_WAYS, _PLACES)
    first = node_point(network, int(network.node_osm_id[0]))
    away = first.model_copy(update={"latitude": first.latitude - 0.05})

    assert ridable_within(_slice_all(network), SearchReach.of([away, first], beyond_km)).all()

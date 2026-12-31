"""距離の指定が無い生成（目的地へ・経由地を通って戻る）が、#2213の決まりどおりのルートと知らせを出すこと。生成の入口から見る。"""
from datetime import datetime
from itertools import pairwise

import pytest

from app.domain.no_route_reasons import TOO_FAR_FOR_LENGTH_NOTICE
from app.domain.route import Coordinates
from app.domain.route_request import FixedPoints
from app.domain.time_zone import JST
from app.domain.traffic_regulation import RegulationSlot
from app.services.road_graph_engine import RoadGraphEngine
from tests.route_world import (
    DEPARTURE, STRAIGHT_THROUGH_THE_CENTER, NODE_OF, at, generator_for, lattice_ways, node_point, nodes_of, passes_in_order, road_network,
    straight_through_the_center_prohibited, town_coordinates, town_node, ways_of,
)

_TOWN = road_network(lattice_ways(17), town_coordinates(4))


def _town_at(north_km: float, east_km: float) -> Coordinates:
    return node_point(_TOWN, town_node(north_km, east_km))


@pytest.mark.parametrize(("stops", "end"), [([(2, 1)], (3, 3)), ([(2, 2)], None)], ids=["経由地と目的地", "経由地1つの周回"])
async def test_routes_reach_every_placed_point_in_order(road_network_root, stops, end):
    generator = await generator_for(road_network_root, _TOWN)

    generated = await generator.generate(
        _town_at(1, 1), FixedPoints(waypoints=[_town_at(*stop) for stop in stops], destination=None if end is None else _town_at(*end)), None, 5, DEPARTURE)

    assert len(generated.candidates) >= 2 and generated.notices == []
    for candidate in generated.candidates:
        assert passes_in_order(candidate.node_ids, town_node(1, 1), [town_node(*stop) for stop in stops], town_node(*(end or (1, 1))))


async def test_a_length_too_short_for_the_placed_points_is_told_and_routes_come_without_it(road_network_root):
    generator = await generator_for(road_network_root, _TOWN)
    points = FixedPoints(waypoints=[], destination=_town_at(3, 3))

    short = await generator.generate(_town_at(1, 1), points, 2.0, 5, DEPARTURE)
    free = await generator.generate(_town_at(1, 1), points, None, 5, DEPARTURE)

    assert short.notices == [TOO_FAR_FOR_LENGTH_NOTICE]
    assert [route.edge_ids for route in short.candidates] == [route.edge_ids for route in free.candidates]


@pytest.mark.parametrize(("departure_hour", "straight"), [(7, True), (8, False)], ids=["始まる前に着く", "効いている"])
async def test_a_timed_prohibited_turn_is_judged_by_the_time_of_arrival(road_network_root, departure_hour, straight):
    """8時から効く直進の禁止。1km先の交差点へは数分で着くので、7時に出れば通れ、8時に出れば通れない。"""
    network = straight_through_the_center_prohibited(RegulationSlot(True, hours_from=8 * 60, hours_to=20 * 60))
    generator = await generator_for(road_network_root, network)

    generated = await generator.generate(
        at(NODE_OF[0, 1]), FixedPoints(waypoints=[], destination=at(NODE_OF[2, 1])), None, 3, datetime(2026, 9, 22, departure_hour, 0, tzinfo=JST))

    assert any(set(STRAIGHT_THROUGH_THE_CENTER) <= set(route.edge_ids) for route in generated.candidates) is straight


async def test_a_blocked_road_does_not_hide_the_open_one_between_the_same_two_places(road_network_root):
    """同じ2点を結ぶ道が2本あり、1本は高速道路。もう1本を走る。"""
    places = {1: (35.60, 139.60), 2: (35.60, 139.61), 3: (35.60, 139.62)}
    network = road_network({10: (1, 2), 11: (1, 2), 12: (2, 3)}, places, motorway_ways=(10,))
    generator = await generator_for(road_network_root, network)

    [route, *_] = (await generator.generate(
        node_point(network, 1), FixedPoints(waypoints=[], destination=node_point(network, 3)), None, 3, DEPARTURE)).candidates

    assert nodes_of(route) == [1, 2, 3] and ways_of(route) == [11, 12]


def _areas_searched(monkeypatch) -> list[float]:
    """生成のたびに切り出した範囲の、置いた点の外へ広げた長さ（km）を順に入れる一覧。"""
    areas, prepare = list[float](), RoadGraphEngine.prepare

    async def recorded(self, origin, points, radius_km, *args, **kwargs):
        areas.append(radius_km)
        return await prepare(self, origin, points, radius_km, *args, **kwargs)

    monkeypatch.setattr(RoadGraphEngine, "prepare", recorded)
    return areas


async def test_the_area_is_not_widened_when_no_road_outside_it_leads_there_sooner(road_network_root, monkeypatch):
    """範囲の縁のほうが目的地より近くても、縁を回って軽く着けないなら、読む道路を増やさない。"""
    wide = road_network(lattice_ways(49), town_coordinates(12))
    generator, areas = await generator_for(road_network_root, wide), _areas_searched(monkeypatch)

    generated = await generator.generate(
        node_point(wide, town_node(6, 2)), FixedPoints(waypoints=[], destination=node_point(wide, town_node(6, 10))), None, 3, DEPARTURE)

    assert generated.candidates and len(areas) == 1


async def test_a_lighter_road_far_outside_the_first_area_is_found(road_network_root, monkeypatch):
    """まっすぐ着く道は、範囲の中を何度も折り返して長い。範囲の外を回る道のほうが軽ければ、広げてそちらを出す。"""
    turns = 12
    places = {1: (35.60, 139.60), 2: (35.60, 139.63), 3: (35.65, 139.60), 4: (35.65, 139.63)}
    for turn in range(turns):
        places[10 + turn] = (35.60 + (0.005 if turn % 2 else -0.005), 139.60 + 0.03 * (turn + 1) / (turns + 1))
    winding = [1, *range(10, 10 + turns), 2]
    ways = {100 + index: pair for index, pair in enumerate(pairwise(winding))}
    # 同じ所を往復する分だけ、折り返す道を重くする。
    network = road_network({**ways, 1: (1, 3), 2: (3, 4), 3: (4, 2)}, places, stop_density_of={way: 20.0 for way in ways})
    generator, areas = await generator_for(road_network_root, network), _areas_searched(monkeypatch)

    generated = await generator.generate(node_point(network, 1), FixedPoints(waypoints=[], destination=node_point(network, 2)), None, 3, DEPARTURE)

    assert len(areas) > 1
    assert [1, 3, 4, 2] in [nodes_of(route) for route in generated.candidates]

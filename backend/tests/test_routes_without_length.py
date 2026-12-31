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
    BASE_LAT, BASE_LON, DEPARTURE, LAT_STEP, LON_STEP, STRAIGHT_THROUGH_THE_CENTER, NODE_OF, at, generator_for, lattice_ways, node_point, nodes_of, passes_in_order, road_network,
    straight_through_the_center_prohibited, town_coordinates, town_node, ways_of,
)

_TOWN = road_network(lattice_ways(17), town_coordinates(4))
#: 出発地から数kmの範囲の縁が、街の中に収まる広さの街。
_WIDE_TOWN = road_network(lattice_ways(49), town_coordinates(12))


def _town_at(north_km: float, east_km: float) -> Coordinates:
    return node_point(_TOWN, town_node(north_km, east_km))


def _wide_at(north_km: float, east_km: float) -> Coordinates:
    return node_point(_WIDE_TOWN, town_node(north_km, east_km))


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
    generator, areas = await generator_for(road_network_root, _WIDE_TOWN), _areas_searched(monkeypatch)

    generated = await generator.generate(
        _wide_at(6, 2), FixedPoints(waypoints=[], destination=_wide_at(6, 10)), None, 3, DEPARTURE)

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


async def test_a_light_road_outside_is_found_when_every_road_inside_leading_there_is_heavy(road_network_root, monkeypatch):
    """まっすぐ着く道が、停まってばかりで重い。範囲の外を回る道が長くても軽ければ、広げてそちらを出す。"""
    straight, around = list(range(1, 12)), [1, *range(21, 25), *range(31, 40), *range(44, 40, -1), 11]
    places = {node: (35.60, 139.60 + index * 0.011) for index, node in enumerate(straight)}
    places |= {20 + north: (35.60 + north * 0.009, 139.60) for north in range(1, 5)}
    places |= {30 + east: (35.636, 139.60 + east * 0.011) for east in range(1, 10)}
    places |= {40 + north: (35.60 + north * 0.009, 139.71) for north in range(1, 5)}
    heavy = {100 + index: pair for index, pair in enumerate(pairwise(straight))}
    network = road_network({**heavy, **{200 + index: pair for index, pair in enumerate(pairwise(around))}}, places,
                           stop_density_of={way: 40.0 for way in heavy})
    generator, areas = await generator_for(road_network_root, network), _areas_searched(monkeypatch)

    generated = await generator.generate(node_point(network, 1), FixedPoints(waypoints=[], destination=node_point(network, 11)), None, 3, DEPARTURE)

    assert len(areas) > 1
    assert around in [nodes_of(route) for route in generated.candidates]


@pytest.mark.parametrize(("stops", "end"), [([], (7, 7)), ([(6, 5)], (7, 7)), ([(6, 6)], None)], ids=["目的地", "経由地と目的地", "経由地1つの周回"])
async def test_leaving_out_the_roads_beyond_the_length_does_not_change_the_routes(road_network_root, monkeypatch, stops, end):
    """長さで届かない所を読まなくても、矩形を全部読んだ時と同じルートが出て、読む区間は減る。"""
    generator, prepare, edges = await generator_for(road_network_root, _WIDE_TOWN), RoadGraphEngine.prepare, list[int]()

    def reading(whole: bool):
        async def recorded(self, *args, within_reach_of=(), **kwargs):
            context = await prepare(self, *args, within_reach_of=() if whole else within_reach_of, **kwargs)
            edges.append(context.road.edge_count)
            return context
        return recorded

    routes = []
    for whole in (True, False):
        monkeypatch.setattr(RoadGraphEngine, "prepare", reading(whole))
        generated = await generator.generate(
            _wide_at(5, 5), FixedPoints(waypoints=[_wide_at(*stop) for stop in stops], destination=None if end is None else _wide_at(*end)), 5.0, 3, DEPARTURE)
        routes.append([route.edge_ids for route in generated.candidates])

    assert routes[0] and routes[0] == routes[1]
    assert len(edges) == 2 and edges[1] < edges[0]


@pytest.mark.parametrize(("start", "end", "target_km"), [
    (Coordinates(latitude=BASE_LAT + 5.125 * LAT_STEP, longitude=BASE_LON + 5.125 * LON_STEP), None, 2.5), (_wide_at(5, 5), _wide_at(7, 7), 2.9),
], ids=["出発地に近い道が遠い", "その距離では着けない"])
async def test_leaving_out_roads_never_makes_the_area_wider(road_network_root, monkeypatch, start, end, target_km):
    """道なりに届かない道を外したせいで足りない時に範囲を広げると、読む区間が何倍にもなり、作れるはずの検索を断る。広げる長さも出るルートも、外さない時と同じ。"""
    generator, prepare = await generator_for(road_network_root, _WIDE_TOWN), RoadGraphEngine.prepare

    async def searched(leaving_out: bool) -> tuple[list[float], list[list[str]]]:
        widths = list[float]()

        async def recorded(self, origin, points, radius_km, *args, by_road=False, **kwargs):
            if not by_road:
                widths.append(radius_km)
            return await prepare(self, origin, points, radius_km, *args, by_road=by_road and leaving_out, **kwargs)

        monkeypatch.setattr(RoadGraphEngine, "prepare", recorded)
        generated = await generator.generate(start, FixedPoints(waypoints=[], destination=end), target_km, 3, DEPARTURE)
        return widths, [route.edge_ids for route in generated.candidates]

    (widths, routes), (whole_widths, whole_routes) = await searched(True), await searched(False)

    assert routes and routes == whole_routes
    # 外さなければ1回目で足りる時は、外さずに読み直す1回だけ増える。
    assert widths == whole_widths or (len(widths) == 1 and not whole_widths)

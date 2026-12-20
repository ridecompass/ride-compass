"""乗り換えでつないだ経路（送られた区間の並び）を評価する入口（`RouteGenerator.generate_spliced_route`）の振る舞いを、
小さな道路網と本物のエンジンで確かめる。送ったとおりに評価するか、道路網がたどれない・通れない経路を断るかを見る。

ここで見ないもの:
- 周回・目的地・経由地の経路を作ること → `test_route_generation_behavior.py`
- 乗り換えた候補の id・名前と、断ったときの理由の文面（戦略層） → `test_route_generator.py`
- 乗り換えの要求の検証と応答の形（APIの入口） → `test_routes_generate.py`

道路網と、それをエンジンへ渡す道具は`tests/route_world.py`が持つ。
"""

import logging
import re

import pytest

from app.domain.geo import KM_PER_DEGREE_LATITUDE
from app.domain.graph import edge_id_of
from app.domain.route import Coordinates
from app.domain.route_request import FixedPoints
from app.domain.traffic_regulation import RegulationSlot
from tests.tuning_fixture import TUNING
from tests.route_world import (
    CENTER,
    DEPARTURE,
    LATTICE,
    NODE_OF,
    NORTH_EAST,
    NO_POINTS,
    SOUTH_EAST,
    SOUTH_WEST,
    STRAIGHT_THROUGH_THE_CENTER,
    assert_connected,
    at,
    generator_for,
    grid_network,
    lattice_at,
    lattice_ring_edges,
    straight_through_the_center_prohibited,
)


async def test_a_spliced_route_through_a_prohibited_turn_is_refused(road_network_root):
    """乗り換えでつないだ経路の継ぎ目が禁止の曲がりなら、通れる経路として所要時間を付けて返さない。"""
    generator = await generator_for(road_network_root, straight_through_the_center_prohibited(RegulationSlot(True)))

    assert (await generator.generate_spliced_route(
        at(NODE_OF[0, 1]), FixedPoints(waypoints=[], destination=at(NODE_OF[2, 1])), STRAIGHT_THROUGH_THE_CENTER,
        start_time=DEPARTURE)).candidates == []


@pytest.mark.parametrize(("slot", "refused"), [
    pytest.param(RegulationSlot(True, hours_from=7 * 60, hours_to=8 * 60 + 30), False,
                 id="走り始めの時間帯だけの禁止なら、後で通る曲がりを断らない"),
    pytest.param(RegulationSlot(True, hours_from=9 * 60 + 30, hours_to=11 * 60), True,
                 id="曲がりを通る時間帯の禁止なら断る"),
])
async def test_a_spliced_route_with_waypoints_checks_each_turn_at_the_hours_it_is_ridden(road_network_root, slot, refused):
    """時速1kmで、南西→南の中央（経由地）→北の中央（経由地）→北東→東の中央と走る。中央の交差点の直進は出発（8:10）から
    2時間ほどあとに通る。出発の頃の時間帯で照らすと、通れる経路を断る。"""
    generator = await generator_for(road_network_root, straight_through_the_center_prohibited(slot), assumed_speed_kmh=1.0)
    edge_ids = (edge_id_of(100, 0, True), *STRAIGHT_THROUGH_THE_CENTER, edge_id_of(105, 0, True),
                edge_id_of(205, 0, False))

    candidates = (await generator.generate_spliced_route(
        at(SOUTH_WEST), FixedPoints(waypoints=[at(NODE_OF[0, 1]), at(NODE_OF[2, 1])], destination=at(NODE_OF[1, 2])),
        edge_ids, start_time=DEPARTURE)).candidates

    assert (candidates == []) == refused


async def test_spliced_route_is_evaluated_as_sent(road_network_root):
    generator = await generator_for(road_network_root, grid_network())
    (candidate, *_) = (await generator.generate_via_waypoints(
        at(SOUTH_WEST), [], destination=at(NORTH_EAST), max_routes=1, start_time=DEPARTURE)).candidates

    spliced = (await generator.generate_spliced_route(
        at(SOUTH_WEST), FixedPoints(waypoints=[], destination=at(NORTH_EAST)), candidate.edge_ids, start_time=DEPARTURE)).candidates

    assert [c.edge_ids for c in spliced] == [candidate.edge_ids]


@pytest.mark.parametrize(
    ("origin", "destination", "edges"),
    [
        (SOUTH_WEST, NORTH_EAST, lambda edge_ids: edge_ids[:1] + edge_ids[2:]),  # 途中で途切れる
        (CENTER, NORTH_EAST, lambda edge_ids: edge_ids),  # 起点が違う
        (SOUTH_WEST, SOUTH_EAST, lambda edge_ids: edge_ids),  # 終点が違う
        (SOUTH_WEST, None, lambda edge_ids: edge_ids),  # 目的地が無いのに出発地へ戻らない
        (SOUTH_WEST, NORTH_EAST, lambda edge_ids: [*edge_ids, "way-999-seg0-fwd"]),  # 道路網に無い区間を含む
    ],
)
async def test_a_spliced_route_the_road_network_cannot_trace_is_refused(
        road_network_root, caplog, origin, destination, edges):
    """断った理由は常時のログに残すが、ノード・区間のOSMのidは詳しい記録（DEBUG）にだけ載せる（公開の地図で場所をそのまま引けるため）。"""
    generator = await generator_for(road_network_root, grid_network())
    (candidate, *_) = (await generator.generate_via_waypoints(
        at(SOUTH_WEST), [], destination=at(NORTH_EAST), max_routes=1, start_time=DEPARTURE)).candidates

    with caplog.at_level(logging.DEBUG):
        assert (await generator.generate_spliced_route(
            at(origin), FixedPoints(waypoints=[], destination=None if destination is None else at(destination)),
            edges(candidate.edge_ids),
            start_time=DEPARTURE)).candidates == []

    levels = [r.levelno for r in caplog.records if re.search(r"osm-node-|way-\d", r.getMessage())]
    assert levels and set(levels) == {logging.DEBUG}


async def test_a_spliced_route_through_a_road_the_search_excludes_is_refused(road_network_root):
    """管理APIで区分を書き換えた直後等に、通れない道を含む経路を送られても、普通の道として所要時間を付けて返さない。"""
    generator = await generator_for(road_network_root, grid_network(motorway_ways={100}))
    through_motorway = (edge_id_of(100, 0, True), edge_id_of(101, 0, True), edge_id_of(202, 0, True), edge_id_of(205, 0, True))

    assert (await generator.generate_spliced_route(
        at(SOUTH_WEST), FixedPoints(waypoints=[], destination=at(NORTH_EAST)), through_motorway,
        start_time=DEPARTURE)).candidates == []


async def test_a_spliced_route_is_refused_when_the_destination_cannot_be_snapped(road_network_root):
    """終点を寄せられない目的地で照合を飛ばすと、目的地へ着かない経路がそのまま評価されて候補に並ぶ。"""
    generator = await generator_for(road_network_root, grid_network())
    (candidate, *_) = (await generator.generate_via_waypoints(
        at(SOUTH_WEST), [], destination=at(NORTH_EAST), max_routes=1, start_time=DEPARTURE)).candidates
    corner = at(NORTH_EAST)
    # 寄せてよい距離より北の、道の無い地点。
    nowhere = Coordinates(latitude=corner.latitude + 2 * TUNING["search.max_snap_correction_km"] / KM_PER_DEGREE_LATITUDE, longitude=corner.longitude)

    assert (await generator.generate_spliced_route(
        at(SOUTH_WEST), FixedPoints(waypoints=[], destination=nowhere), candidate.edge_ids, start_time=DEPARTURE)).candidates == []


def _spliced_at_a_shared_node(candidates) -> list[str]:
    """候補の1本の前半と、別の1本の後半を、両方が途中で通るノードでつないだ経路（どちらの候補とも違うもの）。"""
    for first in candidates:
        for second in candidates:
            for i, node in enumerate(first.node_ids[1:-1], start=1):
                for j, other in enumerate(second.node_ids[1:-1], start=1):
                    edges = [*first.edge_ids[:i], *second.edge_ids[j:]]
                    if node == other and edges not in ([*c.edge_ids] for c in candidates):
                        return edges
    raise AssertionError("途中で同じノードを通る候補の組が無い")


async def test_loops_spliced_together_are_evaluated_as_one_route_back_to_the_origin(road_network_root):
    """周回の候補どうしを途中で乗り換えた経路も、出発地から出て出発地へ戻る1本として、送ったとおりに評価する。"""
    generator = await generator_for(road_network_root, grid_network())
    candidates = (await generator.generate_loops(
        at(CENTER), 4.0, 1.5, max_routes=5, start_time=DEPARTURE, points=NO_POINTS)).candidates
    edges = _spliced_at_a_shared_node(candidates)

    (spliced,) = (await generator.generate_spliced_route(at(CENTER), NO_POINTS, tuple(edges), start_time=DEPARTURE)).candidates

    assert spliced.edge_ids == edges
    assert_connected(spliced, CENTER, CENTER)


async def test_a_spliced_loop_running_far_from_the_origin_is_evaluated(road_network_root):
    """経由地を置かない周回の乗り換えでも、出発地から探索の最小の余白（約2km）より遠くを走る経路を評価する。範囲を
    出発地のまわりだけで作ると、遠い区間が未知として断られ、評価が出ない。"""
    generator = await generator_for(road_network_root, LATTICE)
    edges = lattice_ring_edges(4)

    (spliced,) = (await generator.generate_spliced_route(lattice_at(0, 0), NO_POINTS, tuple(edges), start_time=DEPARTURE)).candidates

    assert spliced.edge_ids == edges

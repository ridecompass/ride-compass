"""画面のルート編集でつないだ経路（送られた区間の並び）を評価する入口（`RouteGenerator.generate_spliced_route`）の振る舞いを、
小さな道路網と本物のエンジンで確かめる。送ったとおりに評価するか、道路網がたどれない・通れない経路を断るかを見る。

ここで見ないもの:
- 周回・目的地・経由地の経路を作ること → `test_route_generation_behavior.py`
- つないだ候補の id・名前と、断ったときの理由の文面（戦略層） → `test_route_generator.py`
- つないだ経路の要求の検証と応答の形（APIの入口） → `test_routes_generate.py`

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
    at,
    generator_for,
    grid_network,
    lattice_at,
    lattice_ring_edges,
    straight_through_the_center_prohibited,
)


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
    (candidate, *_) = (await generator.generate(
        at(SOUTH_WEST), FixedPoints(waypoints=[], destination=at(NORTH_EAST)), None, max_routes=1, start_time=DEPARTURE)).candidates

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
    (candidate, *_) = (await generator.generate(
        at(SOUTH_WEST), FixedPoints(waypoints=[], destination=at(NORTH_EAST)), None, max_routes=1, start_time=DEPARTURE)).candidates
    corner = at(NORTH_EAST)
    # 寄せてよい距離より北の、道の無い地点。
    nowhere = Coordinates(latitude=corner.latitude + 2 * TUNING["search.max_snap_correction_km"] / KM_PER_DEGREE_LATITUDE, longitude=corner.longitude)

    assert (await generator.generate_spliced_route(
        at(SOUTH_WEST), FixedPoints(waypoints=[], destination=nowhere), candidate.edge_ids, start_time=DEPARTURE)).candidates == []


async def test_a_spliced_loop_running_far_from_the_origin_is_evaluated(road_network_root):
    """経由地を置かない周回をつないだ経路でも、出発地から探索の最小の余白（約2km）より遠くを走る経路を評価する。範囲を
    出発地のまわりだけで作ると、遠い区間が未知として断られ、評価が出ない。"""
    generator = await generator_for(road_network_root, LATTICE)
    edges = lattice_ring_edges(4)

    (spliced,) = (await generator.generate_spliced_route(lattice_at(0, 0), NO_POINTS, tuple(edges), start_time=DEPARTURE)).candidates

    assert spliced.edge_ids == edges


async def test_a_loop_with_a_stretch_replaced_by_a_generated_road_is_evaluated(road_network_root):
    """道指定は、周回の途中の2地点の間を経由地つきで生成し、返った道を元の周回の区間と入れ替えて評価を頼む。生成が返す道の
    端が元の周回の区間の端とつながらないか、評価がつなぎ目を断ると、描いても候補が1本も出ない。"""
    generator = await generator_for(road_network_root, LATTICE)
    ring = lattice_ring_edges(4)
    # 南の辺の1km〜3kmの間を、1つ北の道の真ん中を通って結ぶ。
    (detour, *_) = (await generator.generate(
        lattice_at(0, 1), FixedPoints(waypoints=[lattice_at(1, 2)], destination=lattice_at(0, 3)), None, max_routes=1,
        start_time=DEPARTURE)).candidates
    assert list(detour.edge_ids) != ring[1:3]
    joined = (*ring[:1], *detour.edge_ids, *ring[3:])

    (edited,) = (await generator.generate_spliced_route(lattice_at(0, 0), NO_POINTS, joined, start_time=DEPARTURE)).candidates

    assert edited.edge_ids == list(joined)

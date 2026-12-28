"""画面のルート編集（`RouteGenerator.edit`: 描いた道へ替える・逆に回る・1つ取り消す）の振る舞いを、小さな道路網と本物のエンジンで
確かめる。変えたルートが頼んだとおりか、変えていない所を変えないか、道路網がたどれない・通れないルートを断るかを見る。

ここで見ないもの:
- 周回・目的地・経由地の経路を作ること → `test_route_generation_behavior.py`
- 変えた候補の id・名前と、断ったときの理由の文面（戦略層） → `test_route_generator.py`
- 編集の要求の検証と応答の形（APIの入口） → `test_routes_generate.py`

道路網と、それをエンジンへ渡す道具は`tests/route_world.py`が持つ。
"""

import logging
import re

import pytest

from app.domain.geo import KM_PER_DEGREE_LATITUDE
from app.domain.graph import edge_id_of
from app.domain.map_marks import RideBandMark
from app.domain.no_route_reasons import DRAWN_ACROSS_ORIGIN_REASON
from app.domain.route import Coordinates
from app.domain.route_editing import MarkedChange, RestoreChange, RouteEdit, edited_bands
from app.domain.route_request import FixedPoints
from app.domain.traffic_regulation import RegulationSlot
from tests.tuning_fixture import TUNING
from tests.route_world import (
    CENTER,
    DEPARTURE,
    LATTICE,
    NODE_OF,
    NORTH_EAST,
    NORTH_ROAD,
    NO_POINTS,
    SOUTH_EAST,
    SOUTH_ROAD,
    SOUTH_WEST,
    STRAIGHT_THROUGH_THE_CENTER,
    at,
    edges_along,
    generator_for,
    grid_network,
    lattice_at,
    lattice_node,
    lattice_ring_edges,
    lattice_ways,
    node_key,
    passes_in_order,
    straight_through_the_center_prohibited,
)


RESTORE = RestoreChange(kind="restore", index=0)


async def _edited(generator, origin, points, now, base, change=RESTORE):
    """`base`から始めて今`now`のルートに、`change`をした答え。省けば、最初に変えた所を`base`の道へ戻す。"""
    return await generator.edit(origin, points, RouteEdit(edge_ids=now, base_edge_ids=base, change=change), 3, DEPARTURE)


RING = lattice_ring_edges(4)


def _mark(kind: str, cells: list[tuple[int, int]]) -> MarkedChange:
    """格子の交差点`cells`を順に結ぶ線の変更。"""
    return MarkedChange(kind=kind, band=RideBandMark(kind="ride_band", path=[lattice_at(*cell) for cell in cells], width_m=200))


async def _lattice_edit(root, change, now=RING, *, points=NO_POINTS):
    """`LATTICE`の`RING`から始めたルートの編集。"""
    generator = await generator_for(
        root, LATTICE, map_marks=edited_bands(RouteEdit(edge_ids=now, base_edge_ids=RING, change=change)))
    return await _edited(generator, lattice_at(0, 0), points, now, RING, change)


#: `RING`の南の辺（1km〜3km）の1つ北の道。
DRAWN = _mark("draw", [(1, 1), (1, 2), (1, 3)])


@pytest.mark.parametrize(("slot", "refused"), [
    pytest.param(RegulationSlot(True, hours_from=7 * 60, hours_to=8 * 60 + 30), False,
                 id="走り始めの時間帯だけの禁止なら、後で通る曲がりを断らない"),
    pytest.param(RegulationSlot(True, hours_from=9 * 60 + 30, hours_to=11 * 60), True,
                 id="曲がりを通る時間帯の禁止なら断る"),
])
async def test_an_edited_route_with_waypoints_checks_each_turn_at_the_hours_it_is_ridden(road_network_root, slot, refused):
    """時速1kmで、南西→南の中央（経由地）→北の中央（経由地）→北東→東の中央と走る。中央の交差点の直進は出発（8:10）から
    2時間ほどあとに通る。出発の頃の時間帯で照らすと、通れる経路を断る。"""
    generator = await generator_for(road_network_root, straight_through_the_center_prohibited(slot), assumed_speed_kmh=1.0)
    through_the_center = [edge_id_of(100, 0, True), *STRAIGHT_THROUGH_THE_CENTER, edge_id_of(105, 0, True), edge_id_of(205, 0, False)]

    candidates = (await _edited(
        generator, at(SOUTH_WEST), FixedPoints(waypoints=[at(NODE_OF[0, 1]), at(NODE_OF[2, 1])], destination=at(NODE_OF[1, 2])),
        SOUTH_ROAD[:3], through_the_center)).candidates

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
async def test_an_edited_route_the_road_network_cannot_trace_is_refused(
        road_network_root, caplog, origin, destination, edges):
    """断った理由は常時のログに残すが、ノード・区間のOSMのidは詳しい記録（DEBUG）にだけ載せる（公開の地図で場所をそのまま引けるため）。"""
    generator = await generator_for(road_network_root, grid_network())

    with caplog.at_level(logging.DEBUG):
        assert (await _edited(
            generator, at(origin), FixedPoints(waypoints=[], destination=None if destination is None else at(destination)),
            NORTH_ROAD, edges(SOUTH_ROAD))).candidates == []

    levels = [r.levelno for r in caplog.records if re.search(r"osm-node-|way-\d", r.getMessage())]
    assert levels and set(levels) == {logging.DEBUG}


async def test_an_edited_route_through_a_road_the_search_excludes_is_refused(road_network_root):
    """管理APIで区分を書き換えた直後等に、通れない道を含む経路を送られても、普通の道として所要時間を付けて返さない。"""
    generator = await generator_for(road_network_root, grid_network(motorway_ways={100}))

    assert (await _edited(
        generator, at(SOUTH_WEST), FixedPoints(waypoints=[], destination=at(NORTH_EAST)), NORTH_ROAD, SOUTH_ROAD)).candidates == []


async def test_an_edited_route_is_refused_when_the_destination_cannot_be_snapped(road_network_root):
    """終点を寄せられない目的地で照合を飛ばすと、目的地へ着かない経路がそのまま評価されて候補に並ぶ。"""
    generator = await generator_for(road_network_root, grid_network())
    corner = at(NORTH_EAST)
    # 寄せてよい距離より北の、道の無い地点。
    nowhere = Coordinates(latitude=corner.latitude + 2 * TUNING["search.max_snap_correction_km"] / KM_PER_DEGREE_LATITUDE, longitude=corner.longitude)

    assert (await _edited(
        generator, at(SOUTH_WEST), FixedPoints(waypoints=[], destination=nowhere), NORTH_ROAD, SOUTH_ROAD)).candidates == []


async def test_drawing_replaces_only_the_drawn_part_and_the_change_can_be_taken_back(road_network_root):
    """描いた線の真ん中を通る道へ替え、離れた所はそのまま残す。見比べる範囲の値の差は、ルート全体の差と同じになる。取り消すと元へ戻る。"""
    candidates = (await _lattice_edit(road_network_root, DRAWN)).candidates

    assert candidates
    for made in candidates:
        assert made.edge_ids != RING and node_key(lattice_node(1, 2)) in made.node_ids
        assert made.edge_ids[-12:] == RING[-12:]
        assert made.edit.after.distance_km - made.edit.before.distance_km == pytest.approx(made.distance_km - 16, abs=0.05)
        assert len(made.edit.changes) == 1
    (restored,) = (await _lattice_edit(road_network_root, RESTORE, candidates[0].edge_ids)).candidates
    assert (restored.edge_ids, restored.edit.changes) == (RING, [])


async def test_drawing_leaves_the_parts_already_changed_and_the_waypoints_alone(road_network_root):
    """描いた所のすぐ前にある変えた所と、すぐ後にある経由地まで選び直すと、前の変更と経由地が消える。"""
    side = [(row, 0) for row in range(3, -1, -1)]
    cells = [(0, col) for col in range(4)] + [(row, 4) for row in range(5)] + [(5, 4), (5, 3), *((4, col) for col in range(3, -1, -1)), *side]
    now = edges_along(lattice_ways(6), [lattice_node(*cell) for cell in cells])
    waypoint = lattice_node(4, 1)

    (made, *_) = (await _lattice_edit(
        road_network_root, _mark("draw", [(3, 3), (3, 2), (3, 1)]), now,
        points=FixedPoints(waypoints=[lattice_at(4, 1)], destination=None))).candidates

    start = lattice_node(0, 0)
    assert passes_in_order(made.node_ids, start, [lattice_node(5, 3), lattice_node(3, 2), waypoint], start)


@pytest.mark.parametrize("cells", [[(1, 0), (1, 1), (0, 1)], [(0, 1), (1, 1), (1, 0)]])
async def test_a_line_drawn_across_the_origin_is_refused_with_the_reason(road_network_root, cells):
    answer = await _lattice_edit(road_network_root, _mark("draw", cells))

    assert (answer.candidates, answer.no_candidates_reason) == ([], DRAWN_ACROSS_ORIGIN_REASON)


async def test_turning_back_follows_the_route_the_other_way_through_the_waypoints_in_reverse(road_network_root):
    corners = [(4, 0), (4, 4), (0, 4)]
    points = FixedPoints(waypoints=[lattice_at(*cell) for cell in corners], destination=None)

    (back,) = (await _lattice_edit(road_network_root, _mark("reverse", [(0, 0), *corners, (0, 0)]), points=points)).candidates

    start = lattice_node(0, 0)
    assert passes_in_order(back.node_ids, start, [lattice_node(*cell) for cell in corners], start)
    assert back.distance_km == pytest.approx(16, rel=0.1)
    # 今のルートを終わりからたどって重ねる。
    assert back.edit.spans[0].before[0] == pytest.approx(16, abs=0.05)

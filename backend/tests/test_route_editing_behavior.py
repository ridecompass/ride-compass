"""画面のルート編集（`RouteGenerator.edit`: 描いた道へ替える・逆に回る・1つ取り消す）の振る舞いを、小さな道路網と本物のエンジンで
確かめる。変えたルートが頼んだとおりか、変えていない所を変えないか、道路網がたどれない・通れないルートを断るかを見る。

ここで見ないもの:
- 周回・目的地・経由地の経路を作ること → `test_route_generation_behavior.py`
- 変えた候補の名前と土台が作れないときの文（戦略層） → `test_route_generator.py`
- 編集の要求の検証と応答の形（APIの入口） → `test_routes_generate.py`

道路網と、それをエンジンへ渡す道具は`tests/route_world.py`が持つ。
"""

import logging
import re

import numpy as np
import pytest

from app.domain.geo import KM_PER_DEGREE_LATITUDE
from app.domain.graph import edge_id_of
from app.domain.map_marks import RideBandMark
from app.domain.no_route_reasons import DRAWN_ACROSS_ORIGIN_REASON, NO_OTHER_ROAD_REASON
from app.domain.road_network_build import HIT_BOTH_WAYS, NetworkRegulations
from app.domain.route import Coordinates
from app.domain.route_editing import MarkedChange, RestoreChange, RouteEdit, edited_bands, match_roads
from app.domain.route_request import FixedPoints
from app.domain.traffic_regulation import REGULATION_KINDS, RegulationKind, RegulationSlot
from tests.tuning_fixture import TUNING
from tests.route_world import (
    CENTER,
    DEPARTURE,
    LATTICE,
    NODE_OF,
    NORTH_EAST,
    NORTH_ROAD,
    NO_POINTS,
    SOUTH_ROAD,
    SOUTH_WEST,
    STRAIGHT_THROUGH_THE_CENTER,
    at,
    edges_along,
    generator_for,
    grid_network,
    lattice_at,
    lattice_network,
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


async def _lattice_edit(root, change, now=RING, *, points=NO_POINTS, network=LATTICE):
    """格子の`RING`から始めたルートの編集。"""
    generator = await generator_for(
        root, network, map_marks=edited_bands(RouteEdit(edge_ids=now, base_edge_ids=RING, change=change)))
    return await _edited(generator, lattice_at(0, 0), points, now, RING, change)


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


def _closed(hours_from: int, hours_to: int) -> NetworkRegulations:
    """道205を、この時間帯（分）だけ自転車も通れなくする規制。"""
    return NetworkRegulations(
        regulation_count=1, regulation_kind=np.array([REGULATION_KINDS.index(RegulationKind.TRAFFIC_CLOSURE)]),
        hit_way=np.array([205]), hit_segment=np.array([0]), hit_regulation=np.array([0]), hit_forward=np.array([HIT_BOTH_WAYS]),
        slot_regulation=np.array([0]),
        slot_values=np.array([RegulationSlot(True, hours_from=hours_from, hours_to=hours_to).as_values()], dtype=np.int16))


@pytest.mark.parametrize(("roads", "refused"), [
    pytest.param({"motorway_ways": {205}}, True, id="いつも通れない道"),
    pytest.param({"regulations": _closed(10 * 60 + 30, 12 * 60)}, True, id="着くころに閉まる道"),
    pytest.param({"regulations": _closed(7 * 60, 8 * 60 + 30)}, False, id="出発（8:10）のときだけ閉まる道"),
])
async def test_an_edited_route_is_refused_only_when_a_road_is_closed_while_it_is_ridden(road_network_root, roads, refused):
    """時速1kmで、最後の区間（道205）は出発から3時間ほどあとに通る。通れない道を普通の道として所要時間を付けて返さず、通るころに
    開いている道は断らない。"""
    generator = await generator_for(road_network_root, grid_network(**roads), assumed_speed_kmh=1.0)

    candidates = (await _edited(
        generator, at(SOUTH_WEST), FixedPoints(waypoints=[], destination=at(NORTH_EAST)), NORTH_ROAD, SOUTH_ROAD)).candidates

    assert (candidates == []) == refused


async def test_an_edited_route_is_refused_when_the_destination_cannot_be_snapped(road_network_root):
    """終点を寄せられない目的地で照合を飛ばすと、目的地へ着かない経路がそのまま評価されて候補に並ぶ。"""
    generator = await generator_for(road_network_root, grid_network())
    corner = at(NORTH_EAST)
    # 寄せてよい距離より北の、道の無い地点。
    nowhere = Coordinates(latitude=corner.latitude + 2 * TUNING["search.max_snap_correction_km"] / KM_PER_DEGREE_LATITUDE, longitude=corner.longitude)

    assert (await _edited(
        generator, at(SOUTH_WEST), FixedPoints(waypoints=[], destination=nowhere), NORTH_ROAD, SOUTH_ROAD)).candidates == []


#: 南の辺から(1, 1)・(1, 2)へ、隣の道からも入れず、1本北の道を回ってだけ着ける格子（川を渡る橋が遠い所）。
FAR_BRIDGE = lattice_network(6, motorway_ways={
    way for way, ends in lattice_ways(6).items()
    if {lattice_node(1, 1), lattice_node(1, 2)} & set(ends) and set(ends) & {lattice_node(*cell) for cell in ((0, 1), (0, 2), (1, 0), (1, 3))}})


@pytest.mark.parametrize(("network", "cells"), [
    pytest.param(LATTICE, [(1, 1), (1, 2), (1, 3)], id="すぐ隣の道"),
    pytest.param(FAR_BRIDGE, [(1, 1), (1, 2)], id="線よりずっと長く回らないと着けない道"),
])
async def test_drawing_replaces_only_the_drawn_part_and_the_change_can_be_taken_back(road_network_root, network, cells):
    """描いた線の真ん中を通る道へ替え、離れた所はそのまま残す。見比べる範囲の値の差は、ルート全体の差と同じになる。取り消すと元へ戻る。"""
    candidates = (await _lattice_edit(road_network_root, _mark("draw", cells), network=network)).candidates

    assert candidates
    (restored,) = (await _lattice_edit(road_network_root, RESTORE, candidates[0].edge_ids, network=network)).candidates
    assert (restored.edge_ids, restored.edit.changes) == (RING, [])
    for made in candidates:
        assert node_key(lattice_node(1, 2)) in made.node_ids
        # 南の辺（1辺は4区間）の外は、今の道のまま。
        assert made.edge_ids[-12:] == RING[-12:]
        assert made.edit.after.distance_km - made.edit.before.distance_km == pytest.approx(made.distance_km - restored.distance_km, abs=0.05)
        assert len(made.edit.changes) == 1
        assert made.ride_band_km == []  # 変更の線は、条件に描いた「走りたい所」に数えない。


async def test_drawing_leaves_the_parts_already_changed_and_the_waypoints_alone(road_network_root):
    """描いた所のすぐ前にある変えた所と、すぐ後にある経由地まで選び直すと、前の変更と経由地が消える。"""
    side = [(row, 0) for row in range(3, -1, -1)]
    cells = [(0, col) for col in range(4)] + [(row, 4) for row in range(5)] + [(5, 4), (5, 3), *((4, col) for col in range(3, -1, -1)), *side]
    now = edges_along(lattice_ways(6), [lattice_node(*cell) for cell in cells])
    candidates = (await _lattice_edit(
        road_network_root, _mark("draw", [(5, 2), (5, 1), (5, 0), (4, 0)]), now,
        points=FixedPoints(waypoints=[lattice_at(3, 0)], destination=None))).candidates

    # 寄り道の終わりまでは今の道のまま、描いた所のあとに経由地を通る。
    kept, start = cells.index((4, 3)), lattice_node(0, 0)
    assert candidates
    for made in candidates:
        assert made.edge_ids[:kept] == now[:kept]
        assert passes_in_order(made.node_ids, start, [lattice_node(5, 1), lattice_node(3, 0)], start)


@pytest.mark.parametrize(("shared_m", "changed"), [pytest.param(20, 1, id="少しだけ戻る"), pytest.param(500, 2, id="しばらく戻る")])
def test_detours_count_as_one_change_only_when_they_barely_touch_the_old_road(shared_m, changed):
    """2つの寄り道の間で、元の道に少しだけ戻る所は変えた所を分けない（別に数えると、1回で変えた所が2つ並び、取り消しも2回要る）。"""
    before, after = "abcde", "aXYcZe"
    spans = match_roads(before, after, np.cumsum([0, 1000, 1000, 1000, shared_m, 1000, 1000]), join_m=100)

    assert sum(not span.same for span in spans) == changed
    # 対応は、2つの道の始めから終わりまでを、抜けも重なりも無く覆う。
    for side, roads in (("before", before), ("after", after)):
        ends = [getattr(span, side) for span in spans]
        assert [end for _, end in ends] == [*(start for start, _ in ends[1:]), len(roads)] and ends[0][0] == 0
    same = [span for span in spans if span.same]
    assert same
    assert all(before[slice(*span.before)] == after[slice(*span.after)] for span in same)


@pytest.mark.parametrize(("cells", "reason"), [
    pytest.param([(1, 0), (1, 1), (0, 1)], DRAWN_ACROSS_ORIGIN_REASON, id="出発地をまたぐ"),
    pytest.param([(0, 1), (0, 2), (0, 3)], NO_OTHER_ROAD_REASON, id="今の道の上に描く"),
])
async def test_a_line_that_leads_to_no_other_road_is_refused_with_the_reason(road_network_root, cells, reason):
    answer = await _lattice_edit(road_network_root, _mark("draw", cells))

    assert (answer.candidates, answer.no_candidates_reason) == ([], reason)


async def test_turning_back_follows_the_route_the_other_way_through_the_waypoints_in_reverse(road_network_root):
    corners = [(4, 0), (4, 4), (0, 4)]
    points = FixedPoints(waypoints=[lattice_at(*cell) for cell in corners], destination=None)

    (back,) = (await _lattice_edit(road_network_root, _mark("reverse", [(0, 0), *corners, (0, 0)]), points=points)).candidates

    start = lattice_node(0, 0)
    assert passes_in_order(back.node_ids, start, [lattice_node(*cell) for cell in corners], start)
    assert back.distance_km == pytest.approx(16, rel=0.1)
    # 今のルートを終わりからたどって重ねる。
    assert back.edit.spans[0].before[0] == pytest.approx(16, abs=0.05)

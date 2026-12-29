"""画面のルート編集（`RouteGenerator.edit`: 選んだ範囲を別の道へ替える・逆に回る・1つ取り消す）の振る舞いを、小さな道路網と本物のエンジンで
確かめる。変えたルートが頼んだとおりか、変えていない所を変えないか、道路網がたどれない・通れないルートを断るかを見る。

ここで見ないもの:
- 周回・目的地・経由地の経路を作ること → `test_route_generation_behavior.py`
- 変えた候補の名前と土台が作れないときの文（戦略層） → `test_route_generator.py`
- 編集の要求の検証と応答の形（APIの入口） → `test_routes_generate.py`

道路網と、それをエンジンへ渡す道具は`tests/route_world.py`が持つ。
"""

import logging
import re
from collections.abc import Sequence

import numpy as np
import pytest

from app.domain.geo import KM_PER_DEGREE_LATITUDE
from app.domain.graph import edge_id_of
from app.domain.map_marks import RideBandMark
from app.domain.no_route_reasons import NO_OTHER_ROAD_REASON
from app.domain.road_network_build import HIT_BOTH_WAYS, NetworkRegulations
from app.domain.route import Coordinates
from app.domain.route_editing import RestoreChange, ReverseChange, RouteEdit, SectionChange, edited_bands, match_roads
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
    generator_for,
    grid_network,
    lattice_at,
    lattice_node,
    lattice_ring_edges,
    node_key,
    passes_in_order,
    straight_through_the_center_prohibited,
)


RESTORE = RestoreChange(kind="restore", index=0)


async def _edited(generator, origin, points, now, base, change=RESTORE):
    """`base`から始めて今`now`のルートに、`change`をした答え。省けば、最初に変えた所を`base`の道へ戻す。"""
    return await generator.edit(origin, points, RouteEdit(edge_ids=now, base_edge_ids=base, change=change), 3, DEPARTURE)


RING = lattice_ring_edges(4)


def _band(cells: list[tuple[int, int]]) -> RideBandMark:
    """格子の交差点`cells`を順に結ぶ線。"""
    return RideBandMark(kind="ride_band", path=[lattice_at(*cell) for cell in cells], width_m=200)


def _section(start_km: float, stop_km: float, *lines: list[tuple[int, int]], waypoints: Sequence[tuple[int, int]] = ()) -> SectionChange:
    return SectionChange(kind="section", start_km=start_km, stop_km=stop_km, bands=[_band(line) for line in lines],
                         waypoints=[lattice_at(*cell) for cell in waypoints])


async def _lattice_edit(root, change, now=RING, *, points=NO_POINTS):
    """格子の`RING`から始めたルートの編集。"""
    generator = await generator_for(
        root, LATTICE, map_marks=edited_bands(RouteEdit(edge_ids=now, base_edge_ids=RING, change=change)))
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


@pytest.mark.parametrize(("lines", "through"), [
    pytest.param([], [], id="線が無くても、今と違う道"),
    pytest.param([[(1, 1), (1, 2), (1, 3)]], [(1, 2)], id="すぐ隣の道"),
    pytest.param([[(2, 3), (1, 3)], [(1, 1), (2, 1)]], [(1, 1), (1, 3)], id="2本"),
])
async def test_only_the_chosen_section_is_replaced_and_the_change_can_be_taken_back(road_network_root, lines, through):
    """始点から終点までを、描いた線の近くを走る道へ替え、外はそのまま残す。見比べる範囲の値の差は、ルート全体の差と同じになる。
    取り消すと元へ戻る。"""
    candidates = (await _lattice_edit(road_network_root, _section(0, 4, *lines))).candidates

    assert candidates
    (restored,) = (await _lattice_edit(road_network_root, RESTORE, candidates[0].edge_ids)).candidates
    assert (restored.edge_ids, restored.edit.changes) == (RING, [])
    for cell in through:
        assert node_key(lattice_node(*cell)) in candidates[0].node_ids
    for made in candidates:
        # 南の辺（1辺は4区間）の外は、今の道のまま。
        assert made.edge_ids != RING and made.edge_ids[-12:] == RING[-12:]
        assert made.edit.after.distance_km - made.edit.before.distance_km == pytest.approx(made.distance_km - restored.distance_km, abs=0.05)
        assert len(made.edit.changes) == 1
        assert made.ride_band_km == []  # 変更の線は、条件に描いた「走りたい所」に数えない。


@pytest.mark.parametrize(("placed", "added", "order"), [
    pytest.param([(0, 2)], [], [(0, 2)], id="ルートの経由地が範囲の中"),
    pytest.param([(3, 0)], [(1, 2)], [(1, 2), (3, 0)], id="ルートの経由地が範囲の外"),
    pytest.param([], [(1, 3), (1, 1)], [(1, 3), (1, 1)], id="変更の経由地は置いた順"),
    pytest.param([(0, 2)], [(1, 1), (1, 3)], [(1, 1), (0, 2), (1, 3)], id="ルートの経由地を変更の経由地の間で通る"),
])
async def test_the_replaced_route_goes_through_the_waypoints_of_the_route_and_of_the_change(road_network_root, placed, added, order):
    candidates = (await _lattice_edit(
        road_network_root, _section(0, 4, [(1, 1), (1, 2)], waypoints=added),
        points=FixedPoints(waypoints=[lattice_at(*cell) for cell in placed], destination=None))).candidates

    start = lattice_node(0, 0)
    assert candidates
    for made in candidates:
        assert passes_in_order(made.node_ids, start, [lattice_node(*cell) for cell in order], start)
        assert made.edge_ids[-12:] == RING[-12:]


async def test_a_waypoint_on_an_end_or_repeated_does_not_make_the_route_leave_and_come_back(road_network_root):
    once, repeated = [
        (await _lattice_edit(road_network_root, _section(0, 4, waypoints=waypoints))).candidates
        for waypoints in ([(1, 2)], [(0, 0), (1, 2), (1, 2), (0, 4)])]

    assert once and [made.edge_ids for made in repeated] == [made.edge_ids for made in once]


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


async def test_a_section_up_to_the_end_of_the_loop_keeps_the_roads_before_it(road_network_root):
    candidates = (await _lattice_edit(road_network_root, _section(8, 16))).candidates

    assert candidates
    for made in candidates:
        assert made.edge_ids != RING and made.edge_ids[:8] == RING[:8]


async def test_a_section_with_no_other_road_is_refused_with_the_reason(road_network_root):
    answer = await _lattice_edit(road_network_root, _section(2, 2))

    assert (answer.candidates, answer.no_candidates_reason) == ([], NO_OTHER_ROAD_REASON)


async def test_turning_back_follows_the_route_the_other_way_through_the_waypoints_in_reverse(road_network_root):
    corners = [(4, 0), (4, 4), (0, 4)]
    points = FixedPoints(waypoints=[lattice_at(*cell) for cell in corners], destination=None)

    (back,) = (await _lattice_edit(road_network_root, ReverseChange(kind="reverse", band=_band([(0, 0), *corners, (0, 0)])), points=points)).candidates

    start = lattice_node(0, 0)
    assert passes_in_order(back.node_ids, start, [lattice_node(*cell) for cell in corners], start)
    assert back.distance_km == pytest.approx(16, rel=0.1)
    # 今のルートを終わりからたどって重ねる。
    assert back.edit.spans[0].before[0] == pytest.approx(16, abs=0.05)

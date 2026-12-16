"""ルート生成の振る舞いを、公開の入口（`RouteGenerator`）だけから確かめる。

小さな道路網（3×3の格子、1辺約1km）を`RoadNetwork`で組み、生成の結果（`RouteCandidate`）の性質を見る。
探索の途中状態・キャッシュ・内部の関数には触らない——道路網の持ち方やエンジンの組み立てを作り替えても、
同じ道路網と設定から同じ性質の経路が出ることを、このファイルが通り続けることで示す。

ここで見ないもの:
- 探索アルゴリズムそのもの（ダイクストラ・A*） → `test_routing.py`、ターンの費用 → `test_turn_structure.py`
- 候補の並べ方・周回の距離の幅・理由の文面・候補のidとラベル（戦略層） → `test_route_generator.py`。ここでは、エンジンが断った
  ときに候補が空になることまでを見る
- 材料の値の求め方 → `test_material_values.py`
- 候補の区間の表示（到達予想・曲がる所・道のり・標高・区分）と費用の内訳 → `test_route_generation_segments.py`

道路網と、それをエンジンへ渡す道具は`tests/route_world.py`が持つ（HTTPの入口のテストと共有）。
"""

import dataclasses
import logging
import math
import re
from contextlib import ExitStack
from itertools import accumulate

import numpy as np
import pytest

from app.domain.geo import KM_PER_DEGREE_LATITUDE, haversine_distance_km, km_per_degree_longitude
from app.domain.graph import edge_id_of, node_key
from app.domain.road_conditions import ConditionTerm
from app.domain.road_network import RoadNetwork
from app.domain.road_network_build import HIT_BOTH_WAYS, NetworkRegulations
from app.domain.map_marks import RideBandMark
from app.domain.route import Coordinates
from app.domain.traffic_regulation import DIRECTED_REGULATION_KINDS, REGULATION_KINDS, RegulationKind, RegulationSlot
from app.domain.wind import WeatherForecastSeries
from tests.cost_axes_fixture import cost_axes, cost_axes_declared
from app.domain.road_classes import AvoidanceClassification
from tests.road_class_fixture import classification, fact_is, map_layer, replaced_road_classes, road_classes
from app.domain.route_request import FixedPoints
from tests.tuning_fixture import TUNING
from tests.route_world import (
    BAD_MATERIAL,
    CALM,
    BASE_LAT,
    BASE_LON,
    CENTER,
    DEPARTURE,
    COORDINATES,
    HIGHWAY,
    ISLAND_WAY,
    LATTICE,
    LAT_STEP,
    LON_STEP,
    NODE_OF,
    NORTH_EAST,
    NO_POINTS,
    SOUTH_EAST,
    SOUTH_WEST,
    TUNNEL,
    WAYS,
    at,
    edges_of,
    fastest_of,
    generator_for,
    grid_network,
    lattice_at,
    lattice_network,
    lattice_node,
    lattice_ring_edges,
    lattice_ways,
    node_point,
    nodes_of,
    passes_in_order,
    road_network,
    ways_of,
)




#: 避けたい材料の道の、`avoid_weight` 1あたりの1kmあたりの重さ（道のストレスの軸`BAD_AXIS`）。重さ1の道1kmの代償は、標準の
#: 強さ・βで時速20kmの1kmの所要時間の0.7倍。
BAD_PER_KM_PER_WEIGHT = 1.0


@pytest.fixture
def engine_over(road_network_root):
    """道路網から、本物のエンジンの上に戦略層（`RouteGenerator`）を組む。`avoid_weight`を渡すと、避けたい材料の道を
    1kmあたり`avoid_weight × BAD_PER_KM_PER_WEIGHT`の重さと数える道のストレスの軸を置く。"""
    with ExitStack() as declared:

        async def build(network: RoadNetwork, *, avoid_weight: float = 0.0, wind: WeatherForecastSeries = CALM,
                  **conditions):
            if avoid_weight:
                declared.enter_context(cost_axes_declared(cost_axes(BAD_MATERIAL, avoid_weight * BAD_PER_KM_PER_WEIGHT)))
            return await generator_for(road_network_root, network, wind, **conditions)

        yield build


# ---------------------------------------------------------------------------------------


def assert_connected(candidate, start: int, end: int) -> None:
    """経路が`start`から始まり`end`で終わり、区間どうしが途切れずにつながる。"""
    assert candidate.node_ids[0] == node_key(start)
    assert candidate.node_ids[-1] == node_key(end)
    assert len(candidate.node_ids) == len(candidate.edge_ids) + 1
    nodes = nodes_of(candidate)
    lengths = [haversine_distance_km(at(a), at(b)) for a, b in zip(nodes, nodes[1:])]
    assert all(length > 0 for length in lengths)
    assert math.isclose(sum(lengths), candidate.distance_km, abs_tol=0.02)




async def test_destination_route_runs_from_origin_to_destination(engine_over):
    generator = await engine_over(grid_network())

    candidates = (await generator.generate_via_waypoints(at(SOUTH_WEST), [], destination=at(NORTH_EAST), max_routes=3, start_time=DEPARTURE)).candidates

    assert candidates
    for candidate in candidates:
        assert_connected(candidate, SOUTH_WEST, NORTH_EAST)
    # 格子の対角は最短で4区間（約4km）。基準線（時間最短）はそれより遠回りしない。
    fastest = fastest_of(candidates)
    assert len(fastest.edge_ids) == 4
    # 探索用の区間は形を持たない。取り直した形で、4区間ぶんの折れ線になる。
    assert len(fastest.geometry["coordinates"]) == 5


async def test_weight_on_an_axis_steers_the_route_away_from_what_it_scores_badly(engine_over):
    """南の道と東の道（南西→南東→北東）だけが避けたい材料を持つ。重みを掛けると、費用の最も小さい候補はそこを通らない。"""
    bad = {100, 101, 202, 205}  # 南の横の道2本と東の縦の道2本
    generator = await engine_over(grid_network(bad_ways=bad), avoid_weight=1.0)

    candidates = (await generator.generate_via_waypoints(at(SOUTH_WEST), [], destination=at(NORTH_EAST), max_routes=3, start_time=DEPARTURE)).candidates

    easiest = min(candidates, key=lambda c: c.cost_seconds)
    assert_connected(easiest, SOUTH_WEST, NORTH_EAST)
    assert not set(ways_of(easiest)) & bad


async def test_oneway_road_is_never_driven_against_its_direction(engine_over):
    """中央の縦の道（南→北だけ走れる）を、北→南の目的地ルートで逆走しない。"""
    oneway = {201, 204}
    generator = await engine_over(grid_network(oneway_ways=oneway))

    candidates = (await generator.generate_via_waypoints(
        at(NODE_OF[2, 1]), [], destination=at(NODE_OF[0, 1]), max_routes=3, start_time=DEPARTURE)).candidates

    assert candidates
    for candidate in candidates:
        assert_connected(candidate, NODE_OF[2, 1], NODE_OF[0, 1])
        assert not [way for way, _, forward in edges_of(candidate) if way in oneway and not forward]


@pytest.mark.parametrize("kind", sorted(DIRECTED_REGULATION_KINDS))
@pytest.mark.parametrize(("blocked_forward", "rides_down_the_middle"), [
    pytest.param(False, False, id="北→南を塞ぐ規制なら、その向きに通らない"),
    pytest.param(True, True, id="南→北を塞ぐ規制なら、北→南には通れる"),
])
async def test_a_directed_regulation_closes_only_the_direction_it_applies_to(
        engine_over, kind, blocked_forward, rides_down_the_middle):
    """OSM では両方向の中央の縦の道に、一日中効く向きを持つ規制が片向きだけに当たる。北→南の目的地ルートは、塞がれた
    向きにだけ通らない——両向きを塞ぐと、規制の向きに走れる道まで経路から消える。"""
    middle = {201, 204}
    regulations = NetworkRegulations(
        regulation_count=1, regulation_kind=np.full(1, REGULATION_KINDS.index(kind)),
        hit_way=np.array(sorted(middle)), hit_segment=np.zeros(2, dtype=int), hit_regulation=np.zeros(2, dtype=int),
        hit_forward=np.full(2, int(blocked_forward)), slot_regulation=np.array([0]),
        slot_values=np.array([RegulationSlot(True).as_values()], dtype=np.int16))
    generator = await engine_over(grid_network(regulations=regulations))

    candidates = (await generator.generate_via_waypoints(
        at(NODE_OF[2, 1]), [], destination=at(NODE_OF[0, 1]), max_routes=3, start_time=DEPARTURE)).candidates

    assert candidates
    assert any(way in middle and not forward for c in candidates for way, _, forward in edges_of(c)) == rides_down_the_middle


#: 中央の縦の道（南の半分201・北の半分204）。
MIDDLE_SOUTH, MIDDLE_NORTH = 201, 204


def _straight_through_the_center_prohibited(slot: RegulationSlot) -> RoadNetwork:
    """中央の交差点で、南から入って北へ直進する曲がりだけを`slot`の間禁じる規制（指定方向外進行禁止）を持つ格子。南の道そのものも
    北の道そのものも塞がない（区間の規制にすると、曲がって抜ける経路まで消える）。"""
    return grid_network(regulations=dataclasses.replace(
        NetworkRegulations.none(), regulation_count=1,
        regulation_kind=np.full(1, REGULATION_KINDS.index(RegulationKind.TURN_PROHIBITION)),
        slot_regulation=np.array([0]), slot_values=np.array([slot.as_values()], dtype=np.int16),
        turns=np.array([[MIDDLE_SOUTH, 0, 1, MIDDLE_NORTH, 0, 0]])))


_STRAIGHT_THROUGH_THE_CENTER = (edge_id_of(MIDDLE_SOUTH, 0, True), edge_id_of(MIDDLE_NORTH, 0, True))


@pytest.mark.parametrize("waypoints", [
    pytest.param([], id="経由地なし"),
    # 経由地の前後のレグは別々に探すので、つなぎ目の曲がりも照らさないと、前のレグが入った向きから禁止の向きへ走り出す。
    pytest.param([CENTER], id="禁止の交差点に経由地"),
])
@pytest.mark.parametrize(("slot", "rides_straight"), [
    pytest.param(RegulationSlot(True), False, id="一日中効けば、禁じた曲がりを通らない"),
    pytest.param(RegulationSlot(True, hours_from=12 * 60, hours_to=13 * 60), True, id="時間帯の外なら通る"),
])
async def test_a_turn_regulation_closes_the_prohibited_turn_while_it_applies(
        engine_over, waypoints, slot, rides_straight):
    """南→北の目的地ルートは、規制が効く間は中央の交差点を直進せず回り道をし、効かない間は一番短い直進を通る。"""
    generator = await engine_over(_straight_through_the_center_prohibited(slot))

    candidates = (await generator.generate_via_waypoints(
        at(NODE_OF[0, 1]), [at(node) for node in waypoints], destination=at(NODE_OF[2, 1]), max_routes=3,
        start_time=DEPARTURE)).candidates

    assert candidates
    for candidate in candidates:
        assert_connected(candidate, NODE_OF[0, 1], NODE_OF[2, 1])
    straight = list(_STRAIGHT_THROUGH_THE_CENTER)
    assert any(c.edge_ids[i:i + 2] == straight for c in candidates for i in range(len(c.edge_ids))) == rides_straight


async def test_a_spliced_route_through_a_prohibited_turn_is_refused(engine_over):
    """乗り換えでつないだ経路の継ぎ目が禁止の曲がりなら、通れる経路として所要時間を付けて返さない。"""
    generator = await engine_over(_straight_through_the_center_prohibited(RegulationSlot(True)))

    assert (await generator.generate_spliced_route(
        at(NODE_OF[0, 1]), FixedPoints(waypoints=[], destination=at(NODE_OF[2, 1])), _STRAIGHT_THROUGH_THE_CENTER,
        start_time=DEPARTURE)).candidates == []


@pytest.mark.parametrize(("slot", "refused"), [
    pytest.param(RegulationSlot(True, hours_from=7 * 60, hours_to=8 * 60 + 30), False,
                 id="走り始めの時間帯だけの禁止なら、後で通る曲がりを断らない"),
    pytest.param(RegulationSlot(True, hours_from=9 * 60 + 30, hours_to=11 * 60), True,
                 id="曲がりを通る時間帯の禁止なら断る"),
])
async def test_a_spliced_route_with_waypoints_checks_each_turn_at_the_hours_it_is_ridden(engine_over, slot, refused):
    """時速1kmで、南西→南の中央（経由地）→北の中央（経由地）→北東→東の中央と走る。中央の交差点の直進は出発（8:10）から
    2時間ほどあとに通る。出発の頃の時間帯で照らすと、通れる経路を断る。"""
    generator = await engine_over(_straight_through_the_center_prohibited(slot), assumed_speed_kmh=1.0)
    edge_ids = (edge_id_of(100, 0, True), *_STRAIGHT_THROUGH_THE_CENTER, edge_id_of(105, 0, True),
                edge_id_of(205, 0, False))

    candidates = (await generator.generate_spliced_route(
        at(SOUTH_WEST), FixedPoints(waypoints=[at(NODE_OF[0, 1]), at(NODE_OF[2, 1])], destination=at(NODE_OF[1, 2])),
        edge_ids, start_time=DEPARTURE)).candidates

    assert (candidates == []) == refused


async def test_motorway_is_never_used_even_when_short(engine_over):
    """南の横の道（近道）の西が高速道路で、近道でも通らない。"""
    motorway = {100}
    generator = await engine_over(grid_network(motorway_ways=motorway))

    candidates = (await generator.generate_via_waypoints(
        at(SOUTH_WEST), [], destination=at(NODE_OF[0, 2]), max_routes=3, start_time=DEPARTURE)).candidates

    assert candidates
    for candidate in candidates:
        assert_connected(candidate, SOUTH_WEST, NODE_OF[0, 2])
        assert not set(ways_of(candidate)) & motorway


async def test_spliced_route_is_evaluated_as_sent(engine_over):
    generator = await engine_over(grid_network())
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
        engine_over, caplog, origin, destination, edges):
    """断った理由は常時のログに残すが、ノード・区間のOSMのidは詳しい記録（DEBUG）にだけ載せる（公開の地図で場所をそのまま引けるため）。"""
    generator = await engine_over(grid_network())
    (candidate, *_) = (await generator.generate_via_waypoints(
        at(SOUTH_WEST), [], destination=at(NORTH_EAST), max_routes=1, start_time=DEPARTURE)).candidates

    with caplog.at_level(logging.DEBUG):
        assert (await generator.generate_spliced_route(
            at(origin), FixedPoints(waypoints=[], destination=None if destination is None else at(destination)),
            edges(candidate.edge_ids),
            start_time=DEPARTURE)).candidates == []

    levels = [r.levelno for r in caplog.records if re.search(r"osm-node-|way-\d", r.getMessage())]
    assert levels and set(levels) == {logging.DEBUG}


async def test_a_spliced_route_through_a_road_the_search_excludes_is_refused(engine_over):
    """管理APIで区分を書き換えた直後等に、通れない道を含む経路を送られても、普通の道として所要時間を付けて返さない。"""
    generator = await engine_over(grid_network(motorway_ways={100}))
    through_motorway = (edge_id_of(100, 0, True), edge_id_of(101, 0, True), edge_id_of(202, 0, True), edge_id_of(205, 0, True))

    assert (await generator.generate_spliced_route(
        at(SOUTH_WEST), FixedPoints(waypoints=[], destination=at(NORTH_EAST)), through_motorway,
        start_time=DEPARTURE)).candidates == []


async def test_a_spliced_route_is_refused_when_the_destination_cannot_be_snapped(engine_over):
    """終点を寄せられない目的地で照合を飛ばすと、目的地へ着かない経路がそのまま評価されて候補に並ぶ。"""
    generator = await engine_over(grid_network())
    (candidate, *_) = (await generator.generate_via_waypoints(
        at(SOUTH_WEST), [], destination=at(NORTH_EAST), max_routes=1, start_time=DEPARTURE)).candidates
    corner = at(NORTH_EAST)
    # 寄せてよい距離より北の、道の無い地点。
    nowhere = Coordinates(latitude=corner.latitude + 2 * TUNING["search.max_snap_correction_km"] / KM_PER_DEGREE_LATITUDE, longitude=corner.longitude)

    assert (await generator.generate_spliced_route(
        at(SOUTH_WEST), FixedPoints(waypoints=[], destination=nowhere), candidate.edge_ids, start_time=DEPARTURE)).candidates == []


# --- 候補の選び方 ---


async def test_fastest_route_ignores_the_penalties(engine_over):
    """基準線は代償を一切使わない。避けたい道が最短でも、基準線はそこを通る（対価として比べる相手のため）。"""
    generator = await engine_over(grid_network(bad_ways={100}), avoid_weight=5.0)

    candidates = (await generator.generate_via_waypoints(
        at(SOUTH_WEST), [], destination=at(SOUTH_EAST), max_routes=3, start_time=DEPARTURE)).candidates

    fastest = fastest_of(candidates)
    assert ways_of(fastest) == [100, 101]


async def test_destination_candidates_never_ride_a_road_there_and_back(engine_over):
    """前向きと後ろ向きの探索が同じ道を通る経路は、行って戻る形になり経路として成立しない。"""
    generator = await engine_over(grid_network(bad_ways={100, 101, 202, 205}), avoid_weight=1.0)

    candidates = (await generator.generate_via_waypoints(
        at(SOUTH_WEST), [], destination=at(NORTH_EAST), max_routes=5, start_time=DEPARTURE)).candidates

    assert candidates
    for candidate in candidates:
        assert len(set(ways_of(candidate))) == len(candidate.edge_ids)


async def test_the_same_request_returns_the_same_routes(engine_over):
    """同点の候補も毎回同じ順で返す。変わると、区間の乗り換えで送り返すidが指す先が変わる。"""
    first = (await (await engine_over(grid_network())).generate_via_waypoints(
        at(SOUTH_WEST), [], destination=at(NORTH_EAST), max_routes=5, start_time=DEPARTURE)).candidates
    second = (await (await engine_over(grid_network())).generate_via_waypoints(
        at(SOUTH_WEST), [], destination=at(NORTH_EAST), max_routes=5, start_time=DEPARTURE)).candidates

    assert [c.edge_ids for c in first] == [c.edge_ids for c in second]


async def test_the_same_request_returns_the_same_routes_whatever_was_generated_before(engine_over):
    """同じ要求を続けて作っても、同じ候補が返る。前の生成で測った道の曲がり具合を次の生成が使うと、着く見込みの時刻がずれて
    規制の時間帯に掛かるかが変わり、条件を変えていないのに違うルートが出る。目的地（南東の角）へ入る道は、時速1kmで直線距離から
    見込む到着のころ（迂回率の既定値で見込む時刻と、この格子で測れる迂回率で見込む時刻の間）から通行止めになる。"""
    closure = RegulationSlot(True, hours_from=11 * 60 + 18, hours_to=13 * 60)
    regulations = NetworkRegulations(
        regulation_count=1, regulation_kind=np.full(1, REGULATION_KINDS.index(RegulationKind.TRAFFIC_CLOSURE)),
        hit_way=np.array([101, 202]), hit_segment=np.array([0, 0]), hit_regulation=np.array([0, 0]),
        hit_forward=np.full(2, HIT_BOTH_WAYS),
        slot_regulation=np.array([0]), slot_values=np.array([closure.as_values()], dtype=np.int16))
    generator = await engine_over(grid_network(regulations=regulations), assumed_speed_kmh=1.0)

    first, second = [await generator.generate_via_waypoints(
        at(SOUTH_WEST), [], destination=at(SOUTH_EAST), max_routes=3, start_time=DEPARTURE) for _ in range(2)]

    assert first.candidates
    assert [c.edge_ids for c in first.candidates] == [c.edge_ids for c in second.candidates]


async def test_a_slow_cruise_on_roads_to_avoid_still_turns_at_the_far_side_of_the_ring(engine_over):
    """巡航5km/hで、どの道もなるべく避け（割り増しは既定の2倍）、どの道も難しい設定でも、往路が帯の上限に近い折返し点から
    周回が出る。探索の打ち切りが割り増しを見込まないと、帯の遠い側の点が木から落ち、長さの合う周回が出ない。"""
    definitions = road_classes(
        {"kind": classification({"local": [fact_is(HIGHWAY, "residential")]})},
        map_layers={"kind": map_layer()},
        avoidance_classifications={"kind": AvoidanceClassification(overrides={})},
    )
    network = lattice_network(6, bad_ways=lattice_ways(6))
    with replaced_road_classes(definitions):
        generator = await engine_over(
            network, avoid_weight=1.0, assumed_speed_kmh=5.0, road_avoidance={"kind.local": "avoid"})
        candidates = (await generator.generate_loops(
            lattice_at(0, 0), 12.0, 0.5, max_routes=5, start_time=DEPARTURE, points=NO_POINTS)).candidates

    assert candidates
    assert all(abs(c.distance_km - 12.0) <= 0.5 for c in candidates)


#: 南西から南東へ、格子の真ん中の横の道を回る道（4km）。南の縁を直に行く道（道100・101、2km）の2倍の長さ。
THROUGH_THE_MIDDLE = [200, 102, 103, 202]


async def test_a_detour_on_preferred_roads_is_taken_when_it_costs_less_than_the_direct_road(engine_over):
    """「好む」の道の所要時間には「好む」の倍率が、「なるべく避ける」の道には「なるべく避ける」の倍率が掛かって費用になる。テストの
    較正値（好む0.8・避ける2）では、回り道（4km×0.8）が、曲がる2回の分を足しても直の道（2km×2）より安くなるので、置いた点どうしを
    回り道で結ぶ。A*の見込みが倍率で緩まないと、回り道の入口が直の道より高く見えて探索が先に直の道で着き、安い回り道を取りこぼす
    （巡航を速さの上限と同じにして、緩めない見込みを平地の所要時間に近づける）。"""
    definitions = road_classes(
        {"tunnel": classification({
            "yes": [fact_is(TUNNEL, "yes")],
            "no": [{TUNNEL: ConditionTerm(fact_values=["yes"], negated=True, matches_absent=True)}],
        })},
        map_layers={"tunnel": map_layer()},
        avoidance_classifications={"tunnel": AvoidanceClassification(overrides={})},
    )
    with replaced_road_classes(definitions):
        candidates = (await (await engine_over(
            grid_network(tunnel_ways=set(THROUGH_THE_MIDDLE)), road_avoidance={"tunnel.yes": "prefer", "tunnel.no": "avoid"},
            assumed_speed_kmh=TUNING["speed.max_descent_kmh"],
        )).generate_via_waypoints(at(SOUTH_WEST), [at(SOUTH_EAST)], destination=at(CENTER), max_routes=3,
                                 start_time=DEPARTURE)).candidates

    fastest = fastest_of(candidates)
    assert ways_of(fastest)[:2] == [100, 101]
    others = [candidate for candidate in candidates if candidate is not fastest]
    assert others
    for candidate in others:
        assert ways_of(candidate)[:len(THROUGH_THE_MIDDLE)] == THROUGH_THE_MIDDLE


#: 格子の真ん中の横の道（西→東）を通って南西から北東へ行く道。南の縁か西の縁を回る道と同じ4kmで、曲がる所が1つ多い。
ALONG_THE_MIDDLE = [200, 102, 103, 205]


def _band_along_the_middle(*, west_to_east: bool) -> RideBandMark:
    """格子の真ん中の横の道の、約50m北に描いた帯（幅200m）。"""
    lat = BASE_LAT + LAT_STEP + 0.0005
    path = [Coordinates(latitude=lat, longitude=BASE_LON + col * LON_STEP) for col in (0, 1, 2)]
    return RideBandMark(kind="ride_band", path=path if west_to_east else path[::-1], width_m=200.0)


async def test_a_ride_band_draws_the_route_along_it_only_in_the_direction_it_was_drawn(engine_over):
    """帯の近くを描いた向きに沿って走る道は、帯の倍率の分だけ安く見積もられ、同じ長さの道より先に選ばれる。帯は通る点ではない
    ので、反対向きに描いた帯はその道を安くせず、帯の無いときと同じ費用の道が一番安い。"""
    async def cheapest(*marks: RideBandMark):
        generator = await engine_over(grid_network(), map_marks=marks)
        return (await generator.generate_via_waypoints(
            at(SOUTH_WEST), [], destination=at(NORTH_EAST), max_routes=3, start_time=DEPARTURE)).candidates[0]

    plain, along, against = [await cheapest(*marks) for marks in (
        (), (_band_along_the_middle(west_to_east=True),), (_band_along_the_middle(west_to_east=False),))]

    assert ways_of(plain) != ALONG_THE_MIDDLE
    assert ways_of(along) == ALONG_THE_MIDDLE
    assert along.ride_band_km == [pytest.approx(2.0, abs=0.05)]
    assert along.penalty.ride_band_seconds < 0
    assert along.cost_seconds < plain.cost_seconds
    assert against.cost_seconds == plain.cost_seconds
    assert against.ride_band_km == [0.0]


async def test_a_ride_band_discounts_the_penalty_of_the_roads_along_it_too(engine_over):
    """帯の倍率は、帯に沿う道の所要時間だけでなく代償（負担の重い道の秒）にも掛かる。信号や交通量の重い街中の道に描いた帯でも、
    所要時間だけを割り引くと代償の差に負けて帯に沿う道を通らないが、費用ごと割り引けば帯に沿う道が選ばれる。"""
    generator = await engine_over(grid_network(bad_ways={102, 103}), map_marks=(_band_along_the_middle(west_to_east=True),),
                                  avoid_weight=RIDE_BAND_PENALTY_WEIGHT)

    route = (await generator.generate_via_waypoints(
        at(SOUTH_WEST), [], destination=at(NORTH_EAST), max_routes=3, start_time=DEPARTURE)).candidates[0]

    assert ways_of(route) == ALONG_THE_MIDDLE


#: 帯に沿う2kmの代償が約125秒になる強さ。所要時間だけを帯で4割下げると代償の分に負け（約94秒を越えると負ける）、費用ごと下げれば
#: 勝つ（約157秒まで勝つ）間に置く。
RIDE_BAND_PENALTY_WEIGHT = 0.5


def _clustered_ring_network() -> tuple[RoadNetwork, Coordinates]:
    """易しい折返し点が1か所に数千点固まる道路網（関東の網で、易しい往路の先の住宅地の細かい網が上位を占める形）と出発地。

    出発地から16方向へ1km刻みの道を6kmまで延ばし、東の1本だけを易しい道にして、その先（4.6km）を中心に
    1.1km四方の細かい格子（81×81点）を置く。ほかの15本は避けたい道で、6km目どうしを避けたい道の環でつなぐ（つながないと
    行き止まりになり、折返し点に選ばれない）。周回12km±3kmの帯（往路4.5〜6.5km）には、格子の全点と、15本の道の
    5・6km目の点が入る。"""
    origin = (BASE_LAT, BASE_LON)
    km_lon = km_per_degree_longitude(BASE_LAT)

    def offset(north_km: float, east_km: float) -> tuple[float, float]:
        return origin[0] + north_km / KM_PER_DEGREE_LATITUDE, origin[1] + east_km / km_lon

    coordinates = {1: origin}
    ways: dict[int, tuple[int, int]] = {}
    bad_ways: list[int] = []
    easy_bearing = 4
    for spoke in range(16):
        angle = math.radians(spoke * 22.5)
        steps = [1.0, 2.0, 3.0, 4.0] if spoke == easy_bearing else [1.0, 2.0, 3.0, 4.0, 5.0, 6.0]
        previous = 1
        for step, km in enumerate(steps):
            node = 100 + spoke * 10 + step
            coordinates[node] = offset(km * math.cos(angle), km * math.sin(angle))
            ways[len(ways) + 1] = (previous, node)
            if spoke != easy_bearing:
                bad_ways.append(len(ways))
            previous = node
    rim = [100 + spoke * 10 + 5 for spoke in range(16) if spoke != easy_bearing]
    for tail, head in zip(rim, rim[1:] + rim[:1]):
        ways[len(ways) + 1] = (tail, head)
        bad_ways.append(len(ways))
    side, spacing_km = 81, 1.1 / 80

    def patch_node(row: int, col: int) -> int:
        return 10_000 + row * side + col

    for row in range(side):
        for col in range(side):
            coordinates[patch_node(row, col)] = offset((row - 40) * spacing_km, 4.6 + (col - 40) * spacing_km)
            if col + 1 < side:
                ways[len(ways) + 1] = (patch_node(row, col), patch_node(row, col + 1))
            if row + 1 < side:
                ways[len(ways) + 1] = (patch_node(row, col), patch_node(row + 1, col))
    ways[len(ways) + 1] = (100 + easy_bearing * 10 + 3, patch_node(40, 40))
    return road_network(ways, coordinates, bad_ways=bad_ways), Coordinates(latitude=origin[0], longitude=origin[1])


async def test_loops_come_in_the_requested_number_even_when_the_easiest_turnarounds_crowd_into_one_place(
    engine_over, caplog,
):
    """易しい折返し点が1か所に数千点固まっていても、その外の折返し点で補い、頼んだ数の周回が出る。上位の決まった数だけを
    間引きにかけると、固まった点どうしが近すぎで捨てられて折返し点が数点しか残らず、候補が頼んだ数に届かない。"""
    network, origin = _clustered_ring_network()
    generator = await engine_over(network, avoid_weight=1.0)

    with caplog.at_level(logging.INFO, logger="ridecompass.generate"):
        candidates = (await generator.generate_loops(origin, 12.0, 3.0, max_routes=4, start_time=DEPARTURE, points=NO_POINTS)).candidates

    assert len(candidates) == 4
    assert not [r for r in caplog.records if "pool_unfilled" in r.getMessage()]


async def test_loop_never_drives_against_a_one_way_road(engine_over):
    oneway = {101, 103, 105, 202, 205}  # 東側の横の道（西→東だけ）と東の縦の道（南→北だけ）
    generator = await engine_over(grid_network(oneway_ways=oneway))

    candidates = (await generator.generate_loops(at(CENTER), 4.0, 1.5, max_routes=5, start_time=DEPARTURE, points=NO_POINTS)).candidates

    assert candidates
    for candidate in candidates:
        assert_connected(candidate, CENTER, CENTER)
        assert not [way for way, _, forward in edges_of(candidate) if way in oneway and not forward]


def _spider_web_network(*, bad_beyond_km: int) -> tuple[RoadNetwork, dict[int, tuple[float, float]]]:
    """出発地（ノード1）から32方向へ1km刻みの道を6kmまで延ばし、隣り合う道を1kmごとの環でつないだ道路網（蜘蛛の巣）と、
    ノードの地点。出発地からどの点へも、まっすぐ外へ向かう道が一番近い。外へ向かう道のうち出発地から`bad_beyond_km`より先の
    区間だけが避けたい材料を持つ。"""
    origin = (BASE_LAT, BASE_LON)
    km_lon = km_per_degree_longitude(BASE_LAT)
    coordinates = {1: origin}
    ways: dict[int, tuple[int, int]] = {}
    bad: set[int] = set()
    spokes, rings = 32, 6

    def node(spoke: int, ring: int) -> int:
        return 100 + (spoke % spokes) * 10 + ring

    for spoke in range(spokes):
        angle = math.radians(spoke * 360 / spokes)
        for ring in range(1, rings + 1):
            coordinates[node(spoke, ring)] = (origin[0] + ring * math.cos(angle) / KM_PER_DEGREE_LATITUDE,
                                              origin[1] + ring * math.sin(angle) / km_lon)
            ways[len(ways) + 1] = (node(spoke, ring - 1) if ring > 1 else 1, node(spoke, ring))
            if ring > bad_beyond_km:
                bad.add(len(ways))
            ways[len(ways) + 1] = (node(spoke, ring), node(spoke + 1, ring))
    return road_network(ways, coordinates, bad_ways=bad), coordinates


async def test_loops_include_one_that_goes_round_a_third_of_the_distance_away(engine_over):
    """出発地からまっすぐ外へ向かう道が一番近く、その道が全長の約1/3より先で避けたい材料を持つとき、出発地から全長の約1/3の所を
    回る太い周回が候補に入る。1つの折返し点で戻る周回だけでは、全長の約半分まで外へ出て隣の道で戻る細長い周回しか作れず、
    避けたい道を通る。"""
    distance_km, tolerance_km = 12.0, 1.5
    network, coordinates = _spider_web_network(bad_beyond_km=4)

    def point(node: int) -> Coordinates:
        return Coordinates(latitude=coordinates[node][0], longitude=coordinates[node][1])

    origin = point(1)

    candidates = (await (await engine_over(network, avoid_weight=1.0)).generate_loops(
        origin, distance_km, tolerance_km, max_routes=4, start_time=DEPARTURE, points=NO_POINTS)).candidates

    def farthest_km(candidate) -> float:
        return max(haversine_distance_km(origin, point(node)) for node in nodes_of(candidate))

    assert [candidate for candidate in candidates if farthest_km(candidate) <= (distance_km + tolerance_km) / 3]


#: `_dead_end_network`の袋小路のノード。東の1本道（途中の2点と行き止まり）・北の先に小さな輪のある1本道・西の1本道。
EAST_SPUR = (3001, 3002, 3003)
NORTH_POCKET = (3101, 3102, 3103)
WEST_SPUR = (3201, 3202)


def _dead_end_network() -> RoadNetwork:
    """5×5の格子（1辺約1km、どの道も避けたい道）に、易しい道の袋小路を3つ付けた道路網。東は南東の角から東へ3kmの
    行き止まり、北は北西の角から北へ1kmの道の先に1辺約1kmの三角の輪、西は中ほどの西の端から西へ2kmの行き止まり。"""
    size = 5
    ways = lattice_ways(size)
    bad_ways = list(ways)
    coordinates = {lattice_node(row, col): (BASE_LAT + row * LAT_STEP, BASE_LON + col * LON_STEP)
                   for row in range(size) for col in range(size)}

    def spur(start: int, nodes: tuple[int, ...], steps: list[tuple[float, float]]) -> None:
        lat, lon = coordinates[start]
        previous = start
        for node, (north, east) in zip(nodes, steps):
            coordinates[node] = (lat + north * LAT_STEP, lon + east * LON_STEP)
            ways[len(ways) + 1] = (previous, node)
            previous = node

    spur(lattice_node(0, size - 1), EAST_SPUR, [(0, 1), (0, 2), (0, 3)])
    spur(lattice_node(size - 1, 0), NORTH_POCKET, [(1, 0), (1.9, 0.5), (1.9, -0.5)])
    ways[len(ways) + 1] = (NORTH_POCKET[2], NORTH_POCKET[0])
    spur(lattice_node(2, 0), WEST_SPUR, [(0, -1), (0, -2)])
    return road_network(ways, coordinates, bad_ways=bad_ways)


@pytest.mark.parametrize(
    ("origin", "distance_km", "own_spur"),
    [
        pytest.param(lattice_node(0, 0), 12.0, (), id="格子の角から"),
        pytest.param(WEST_SPUR[-1], 16.0, WEST_SPUR, id="袋小路の奥から"),
    ],
)
async def test_loops_never_turn_back_in_a_dead_end(engine_over, origin, distance_km, own_spur):
    """袋小路（行き止まり・その手前の1本道・先に輪のある1本道）がどれほど易しくても、周回はそこへ入らない。入ると
    来た道を数km戻る周回が候補に混ざる。起点が袋小路の奥にあれば、起点から出る道を戻るのは避けられないので、
    それでも周回は出る。"""
    network = _dead_end_network()
    generator = await engine_over(network, avoid_weight=1.0)

    candidates = (await generator.generate_loops(
        node_point(network, origin), distance_km, 3.0, max_routes=5, start_time=DEPARTURE, points=NO_POINTS)).candidates

    assert candidates
    dead_ends = set(EAST_SPUR + NORTH_POCKET + WEST_SPUR) - set(own_spur)
    for candidate in candidates:
        assert candidate.node_ids[0] == candidate.node_ids[-1] == node_key(origin)
        assert not dead_ends & set(nodes_of(candidate))


# --- 経由地・目的地の扱い ---


@pytest.mark.parametrize(
    ("origin", "waypoints", "destination", "distance"),
    [
        pytest.param((1, 1), [(1, 4), (4, 4)], None, None, id="距離なし・経由地を通って出発地へ戻る"),
        pytest.param((1, 1), [(2, 1)], (4, 3), None, id="距離なし・経由地を通って目的地へ"),
        pytest.param((2, 2), [(2, 3), (3, 3)], None, (12.0, 2.0), id="距離あり・経由地を通って出発地へ戻る"),
        pytest.param((1, 1), [], (4, 4), (10.0, 2.0), id="距離あり・目的地へ寄り道して"),
        pytest.param((1, 1), [(1, 3)], (4, 4), (10.0, 2.0), id="距離あり・経由地を通って目的地へ"),
    ],
)
async def test_routes_through_placed_points_keep_their_order_come_in_several_and_fit_the_distance(
    engine_over, origin, waypoints, destination, distance,
):
    """経由地は置いた順に通り（夕食のあと銭湯、の順は利用者の意図）、終点は目的地か出発地。候補は1本に限らず
    求めた数まで出て、距離を決めたときは全長が目標±許容に入る。最速の印はどの形でもちょうど1本に付く（目的地へ距離を
    決めずに向かうときは所要時間だけで選んだ基準線、ほかは返す候補のうち所要時間がいちばん短い1本）。"""
    generator = await engine_over(LATTICE)
    start, stops = lattice_node(*origin), [lattice_node(*point) for point in waypoints]
    end = start if destination is None else lattice_node(*destination)
    end_point = None if destination is None else lattice_at(*destination)

    if distance is None:
        candidates = (await generator.generate_via_waypoints(
            lattice_at(*origin), [lattice_at(*point) for point in waypoints], destination=end_point, max_routes=5, start_time=DEPARTURE)).candidates
    else:
        target, tolerance = distance
        candidates = (await generator.generate_loops(
            lattice_at(*origin), target, tolerance, max_routes=5, start_time=DEPARTURE,
            points=FixedPoints(waypoints=[lattice_at(*point) for point in waypoints], destination=end_point))).candidates

    assert len(candidates) >= 2
    for candidate in candidates:
        assert passes_in_order(candidate.node_ids, start, stops, end)
        if distance is not None:
            assert abs(candidate.distance_km - target) <= tolerance
    assert sum(candidate.is_fastest for candidate in candidates) == 1


def physical_segments(candidate) -> list[frozenset[str]]:
    """経路の区間を、進行方向を問わない道の区間（両端のノードの組）で並べたもの。"""
    return [frozenset(pair) for pair in zip(candidate.node_ids, candidate.node_ids[1:])]


#: 横の道(2, *)だけが避けたい材料を持たない格子。避けたい軸に重みがあると、横の道が来た道でも、罰が無ければ帰りは
#: 横の道へ寄る。
ROW_2_ONLY = lattice_network(6, bad_ways={
    way for way, (start, end) in lattice_ways(6).items()
    if not (start // 100 % 10 == 2 and end // 100 % 10 == 2)
})


@pytest.mark.parametrize(
    ("network", "avoid_weight", "waypoints", "distance", "fixed_count"),
    [
        # 出発地(2,1) → (2,4) → (2,2) は、置いた点どうしを素直な道で結ぶと同じ横の道を戻る。最後の(2,2)→出発地の
        # 最短は走った横の道そのもの（避けなければ2度目を走る）。
        pytest.param(LATTICE, 0.0, [(2, 4), (2, 2)], None, 5, id="距離なし"),
        # 出発地(2,1) → (2,4)のあと、全長8kmの周回の残りを選ぶ。避けなければ帰りは易しい横の道（来た道）へ寄る。
        pytest.param(ROW_2_ONLY, 1.0, [(2, 4)], (8.0, 1.5), 3, id="距離あり"),
    ],
)
async def test_the_freely_chosen_part_avoids_every_road_already_ridden_but_the_placed_legs_do_not(
    engine_over, network, avoid_weight, waypoints, distance, fixed_count,
):
    """自由に選ぶ部分（最後の経由地から先）は、置いた点どうしの区間を含め、それまでに走った道を避ける。置いた点どうしの
    区間は避けずに素直な道で結ぶ（遠回りすると、置いた点の間が利用者の思う道でなくなる）。"""
    generator = await engine_over(network, avoid_weight=avoid_weight)
    origin = lattice_node(2, 1)
    points = FixedPoints(waypoints=[lattice_at(*point) for point in waypoints], destination=None)

    if distance is None:
        candidates = (await generator.generate_via_waypoints(
            lattice_at(2, 1), points.waypoints, destination=None, max_routes=3, start_time=DEPARTURE)).candidates
    else:
        candidates = (await generator.generate_loops(
            lattice_at(2, 1), *distance, max_routes=3, start_time=DEPARTURE, points=points)).candidates

    assert candidates
    stops = [origin, *(lattice_node(*point) for point in waypoints)]
    straight = [node_key(lattice_node(2, col)) for col in range(1, 5)]
    for candidate in candidates:
        # 経由地が1つの周回は費用の小さい向きで出るので、逆に回ると置いた点どうしの区間が最後に来る。
        nodes = candidate.node_ids if candidate.node_ids[1] in straight else candidate.node_ids[::-1]
        fixed_nodes = nodes[:fixed_count + 1]
        assert [n for n in fixed_nodes if n in straight] == fixed_nodes  # 置いた点どうしは横の道のまま
        assert passes_in_order(candidate.node_ids, origin, stops[1:], origin)
        segments = [frozenset(pair) for pair in zip(nodes, nodes[1:])]
        free = segments[fixed_count:]
        assert not set(free) & set(segments[:fixed_count])
        assert len(set(free)) == len(free)


#: 1周8kmの輪。出発地Oから北のAを通って北東のWまで2km、反対回り（南西の4点）でWまで6km。O→A→Wの向きだけ
#: 避けたい材料を持ち、逆向き（W→A→O）は持たない。
RING_COORDINATES = {
    1: (BASE_LAT, BASE_LON),  # O
    2: (BASE_LAT + LAT_STEP, BASE_LON),  # A
    3: (BASE_LAT + LAT_STEP, BASE_LON + LON_STEP),  # W
    4: (BASE_LAT + 2 * LAT_STEP, BASE_LON + LON_STEP),
    5: (BASE_LAT + 2 * LAT_STEP, BASE_LON - LON_STEP),
    6: (BASE_LAT, BASE_LON - LON_STEP),
}
RING = road_network(
    {1: (1, 2), 2: (2, 3), 3: (3, 4), 4: (4, 5), 5: (5, 6), 6: (6, 1)}, RING_COORDINATES, bad_forward_ways={1, 2},
)


@pytest.mark.parametrize(
    ("waypoints", "expected"),
    [
        pytest.param([3], [1, 6, 5, 4, 3, 2, 1], id="経由地1つは逆に回ってよい"),
        pytest.param([2, 3], [1, 2, 3, 4, 5, 6, 1], id="経由地2つは置いた順のまま"),
    ],
)
async def test_a_loop_is_ridden_the_easier_way_round_only_when_that_keeps_the_placed_order(
    engine_over, waypoints, expected,
):
    """O→A→Wは避けたい道で、W→A→Oはそうでない。Wだけを置いた周回は、逆に回ってもWを通るので易しい向き
    （O→南西→W→A→O）で出す。A・Wの順に置いた周回は、逆に回るとWがAより先になるので、難しくても置いた順で出す。"""
    generator = await engine_over(RING, avoid_weight=1.0)

    candidates = (await generator.generate_via_waypoints(
        node_point(RING, 1), [node_point(RING, point) for point in waypoints], destination=None, max_routes=1, start_time=DEPARTURE)).candidates

    assert [candidate.node_ids for candidate in candidates] == [[node_key(n) for n in expected]]


async def test_a_loop_is_not_ridden_the_other_way_round_through_a_prohibited_turn(engine_over):
    """逆回りは曲がる向きも逆になる。Wだけを置いた周回の易しい逆回り（O→南西→W→A→O）が、北東の角（4→W）で禁止の曲がりを
    通るなら、置いた向きのまま回る——順回りの曲がりだけを照らすと、禁止の曲がりを通る周回を出す。"""
    regulations = dataclasses.replace(
        NetworkRegulations.none(), regulation_count=1,
        regulation_kind=np.full(1, REGULATION_KINDS.index(RegulationKind.TURN_PROHIBITION)),
        slot_regulation=np.array([0]), slot_values=np.array([RegulationSlot(True).as_values()], dtype=np.int16),
        turns=np.array([[4, 0, 0, 3, 0, 0]]))
    ring = road_network(
        {1: (1, 2), 2: (2, 3), 3: (3, 4), 4: (4, 5), 5: (5, 6), 6: (6, 1)}, RING_COORDINATES, bad_forward_ways={1, 2},
        regulations=regulations,
    )
    generator = await engine_over(ring, avoid_weight=1.0)

    candidates = (await generator.generate_via_waypoints(
        node_point(ring, 1), [node_point(ring, 3)], destination=None, max_routes=1, start_time=DEPARTURE)).candidates

    assert [candidate.node_ids for candidate in candidates] == [[node_key(n) for n in [1, 2, 3, 4, 5, 6, 1]]]


async def test_a_loop_ridden_the_other_way_round_keeps_the_elevation_of_its_line(engine_over):
    """逆に回って出る周回も、線の点は標高を持つ（RFC 7946 の3つ目）。逆回りの道は、順方向に引いた形と断面を反転して使う
    ——断面を写し忘れると、逆回りの候補だけ標高のグラフと GPX の標高が消える。"""
    ring = road_network(
        {1: (1, 2), 2: (2, 3), 3: (3, 4), 4: (4, 5), 5: (5, 6), 6: (6, 1)}, RING_COORDINATES, bad_forward_ways={1, 2},
        elevation_of={way: (10.0 + way, 11.0 + way) for way in range(1, 7)},
    )
    generator = await engine_over(ring, avoid_weight=1.0)

    (candidate,) = (await generator.generate_via_waypoints(
        node_point(ring, 1), [node_point(ring, 3)], destination=None, max_routes=1, start_time=DEPARTURE)).candidates

    assert candidate.node_ids == [node_key(n) for n in [1, 6, 5, 4, 3, 2, 1]]
    assert all(len(point) == 3 for point in candidate.geometry["coordinates"])


def _made_alike(candidates) -> list[tuple]:
    """候補の作り方・種類・名前・逆回りが見える所（id・種類・名前・最速の印・通るノードの並び）。"""
    return [(c.id, c.kind, c.direction_label, c.is_fastest, c.node_ids) for c in candidates]


@pytest.mark.parametrize(
    ("network", "origin", "waypoints", "distance"),
    [
        pytest.param(grid_network(), CENTER, [], (4.0, 1.5), id="距離あり・経由地なし"),
        pytest.param(LATTICE, lattice_node(2, 2), [lattice_node(2, 3), lattice_node(3, 3)], (12.0, 2.0),
                     id="距離あり・経由地を通って"),
        # 逆に回ったほうが易しい輪（上のテスト）で、逆回りも同じに出ることを見る。
        pytest.param(RING, 1, [3], None, id="距離なし・経由地を通って"),
    ],
)
async def test_a_destination_on_the_origin_makes_the_same_loops_as_no_destination(
    engine_over, network, origin, waypoints, distance,
):
    """目的地を出発地に置いても、目的地を置かない周回と同じ候補（種類・方位の名前・逆回り・最速の印なし）を作る。
    違うと、同じ周回を頼んだのに、目的地の置き方で名前・回る向き・候補が変わる。"""
    generator = await engine_over(network, avoid_weight=1.0)
    start = node_point(network, origin)
    stops = [node_point(network, point) for point in waypoints]

    async def generate(destination):
        if distance is None:
            return (await generator.generate_via_waypoints(
                start, stops, destination=destination, max_routes=3, start_time=DEPARTURE)).candidates
        target, tolerance = distance
        return (await generator.generate_loops(
            start, target, tolerance, max_routes=3, start_time=DEPARTURE,
            points=FixedPoints(waypoints=stops, destination=destination))).candidates

    without = await generate(None)
    on_origin = await generate(start)

    assert without and {c.kind for c in without} == {"loop"}
    assert _made_alike(on_origin) == _made_alike(without)


async def test_a_destination_that_snaps_to_the_origin_without_a_distance_or_waypoints_is_refused(engine_over):
    """出発地のすぐ近く（同じ道路のノードへ寄る所）に置いた目的地へ距離を決めずに向かう要求は、出発地のすぐ隣で折り返す
    だけの経路や空の経路を出さずに断る（理由の文は`test_route_generator.py`）。"""
    generator = await engine_over(grid_network())
    near_origin = Coordinates(latitude=at(CENTER).latitude + LAT_STEP / 30, longitude=at(CENTER).longitude)

    generated = await generator.generate_via_waypoints(
        at(CENTER), [], destination=near_origin, max_routes=3, start_time=DEPARTURE)

    assert generated.candidates == []
    assert generated.no_candidates_reason is not None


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


async def test_loops_spliced_together_are_evaluated_as_one_route_back_to_the_origin(engine_over):
    """周回の候補どうしを途中で乗り換えた経路も、出発地から出て出発地へ戻る1本として、送ったとおりに評価する。"""
    generator = await engine_over(grid_network())
    candidates = (await generator.generate_loops(
        at(CENTER), 4.0, 1.5, max_routes=5, start_time=DEPARTURE, points=NO_POINTS)).candidates
    edges = _spliced_at_a_shared_node(candidates)

    (spliced,) = (await generator.generate_spliced_route(at(CENTER), NO_POINTS, tuple(edges), start_time=DEPARTURE)).candidates

    assert spliced.edge_ids == edges
    assert_connected(spliced, CENTER, CENTER)


async def test_a_spliced_loop_running_far_from_the_origin_is_evaluated(engine_over):
    """経由地を置かない周回の乗り換えでも、出発地から探索の最小の余白（約2km）より遠くを走る経路を評価する。範囲を
    出発地のまわりだけで作ると、遠い区間が未知として断られ、評価が出ない。"""
    generator = await engine_over(LATTICE)
    edges = lattice_ring_edges(4)

    (spliced,) = (await generator.generate_spliced_route(lattice_at(0, 0), NO_POINTS, tuple(edges), start_time=DEPARTURE)).candidates

    assert spliced.edge_ids == edges


@pytest.mark.parametrize(
    ("network", "origin", "waypoints"),
    [
        pytest.param(LATTICE, lattice_node(1, 1), [lattice_node(1, 4), lattice_node(4, 4)], id="経由地2つ"),
        # Wだけを置いた周回は逆に回って出る（上のテスト）ので、逆回りの経由地の道のりを見る。
        pytest.param(RING, 1, [3], id="逆に回った経由地1つ"),
    ],
)
async def test_each_placed_point_is_listed_at_the_distance_where_the_route_passes_it(
    engine_over, network, origin, waypoints,
):
    """経由地ごとの道のりは、置いた順に、経路がその経由地を通るまでの道の長さ——違う距離だと、道のりのグラフの
    経由地の印が地図のピンと別の所に出る。"""
    generator = await engine_over(network, avoid_weight=1.0)

    candidates = (await generator.generate_via_waypoints(
        node_point(network, origin), [node_point(network, point) for point in waypoints], destination=None,
        max_routes=3, start_time=DEPARTURE)).candidates

    assert candidates
    for candidate in candidates:
        osm_ids = nodes_of(candidate)
        road_km = [0.0, *accumulate(
            haversine_distance_km(node_point(network, a), node_point(network, b)) for a, b in zip(osm_ids, osm_ids[1:])
        )]
        expected, position = [], 0
        for point in waypoints:
            position = osm_ids.index(point, position)
            expected.append(road_km[position])
        assert candidate.waypoint_distances_km == pytest.approx(expected, abs=0.02)


async def test_a_destination_on_an_isolated_road_is_moved_to_the_nearest_reachable_node(engine_over):
    """指した先が本線とつながらない小塊だと、そこへ着く経路は無い。すぐ近くの本線へ移して、移したことを返す。"""
    generator = await engine_over(grid_network(island=True))

    generated = await generator.generate_via_waypoints(
        at(SOUTH_WEST), [], destination=at(91), max_routes=3, start_time=DEPARTURE)

    assert generated.candidates
    for candidate in generated.candidates:
        assert_connected(candidate, SOUTH_WEST, NORTH_EAST)
    assert generated.corrected_destination == at(NORTH_EAST)


async def test_a_point_on_roads_closed_to_bicycles_at_the_time_is_moved_to_a_road_open_then(engine_over):
    """出発の時間帯に自転車も通れなくなる道（歩行者天国等）にしかつながらない所に置いた出発地は、その時間帯に出入りできる道へ
    寄せる——寄せないと、出る区間が全部除かれ、経路が見つからない。南西の角から出る2本の道に、朝（7〜10時）だけ自転車も通れない
    規制が当たり、8時10分に出る。"""
    morning = RegulationSlot(True, hours_from=7 * 60, hours_to=10 * 60)
    regulations = NetworkRegulations(
        regulation_count=1, regulation_kind=np.full(1, REGULATION_KINDS.index(RegulationKind.TRAFFIC_CLOSURE)), hit_way=np.array([100, 200]), hit_segment=np.array([0, 0]), hit_regulation=np.array([0, 0]), hit_forward=np.full(2, HIT_BOTH_WAYS),
        slot_regulation=np.array([0]), slot_values=np.array([morning.as_values()], dtype=np.int16))
    generator = await engine_over(grid_network(regulations=regulations))

    generated = await generator.generate_via_waypoints(
        at(SOUTH_WEST), [], destination=at(NORTH_EAST), max_routes=3, start_time=DEPARTURE)

    assert generated.candidates
    for candidate in generated.candidates:
        assert node_key(SOUTH_WEST) not in candidate.node_ids


def _stuck_by_north_east(east_deg: float) -> tuple[RoadNetwork, Coordinates]:
    """格子と、北東の角から`east_deg`だけ東の点。その点の一番近い道は、格子とつながらない道。"""
    end = (COORDINATES[NORTH_EAST][0], COORDINATES[NORTH_EAST][1] + east_deg)
    ways = {**WAYS, ISLAND_WAY: (90, 91)}
    coordinates = {**COORDINATES, 90: (end[0], end[1] - 0.004), 91: end}
    return road_network(ways, coordinates), Coordinates(latitude=end[0], longitude=end[1])


@pytest.mark.parametrize("placed", ["origin_of_distance_loop", "waypoint"])
async def test_a_point_whose_nearest_road_cannot_be_left_is_moved_to_the_nearest_road_that_can(engine_over, placed):
    """出発地・経由地の一番近い道から格子へ出入りできないと、そこを通る経路は無い。すぐ近くの出入りできる道へ寄せて出す。"""
    network, point = _stuck_by_north_east(0.008)
    generator = await engine_over(network)

    if placed == "origin_of_distance_loop":
        candidates = (await generator.generate_loops(point, 6.0, 1.5, max_routes=3, start_time=DEPARTURE, points=NO_POINTS)).candidates  # 角から回れる長さ
    else:
        candidates = (await generator.generate_via_waypoints(
            at(SOUTH_WEST), [point], destination=None, max_routes=3, start_time=DEPARTURE)).candidates

    assert candidates
    start = SOUTH_WEST if placed == "waypoint" else NORTH_EAST
    for candidate in candidates:
        assert_connected(candidate, start, start)
        assert node_key(NORTH_EAST) in candidate.node_ids


@pytest.mark.parametrize(("nearest", "placed"), [
    ("cannot_be_left", "origin"),
    # 寄せる判断は1つで、置いた点の種類ごとには寄せていることを1行で見る。
    ("far", "origin"),
    ("far", "waypoint"),
    ("far", "destination"),
])
async def test_a_point_with_no_road_it_can_ride_nearby_is_refused(engine_over, nearest, placed):
    """出入りできる道が近くに無いなら、指した覚えのない遠くの道へ黙って寄せない。一番近い道が出入りできない
    （`cannot_be_left`）ときも、一番近い道が格子の角で、それ自体が遠い（`far`。川・山の中を指した）ときも同じ。"""
    if nearest == "cannot_be_left":
        network, point = _stuck_by_north_east(0.03)  # 北東の角から約2.7km
    else:
        network = grid_network()
        point = Coordinates(latitude=COORDINATES[NORTH_EAST][0], longitude=COORDINATES[NORTH_EAST][1] + 0.015)  # 約1.4km
    generator = await engine_over(network)

    if placed == "origin":
        generated = await generator.generate_loops(point, 6.0, 1.5, max_routes=3, start_time=DEPARTURE, points=NO_POINTS)  # 角から回れる長さ
    elif placed == "waypoint":
        generated = await generator.generate_via_waypoints(
            at(SOUTH_WEST), [point], destination=None, max_routes=3, start_time=DEPARTURE)
    else:
        generated = await generator.generate_via_waypoints(
            at(SOUTH_WEST), [], destination=point, max_routes=3, start_time=DEPARTURE)

    assert generated.candidates == []
    assert generated.no_candidates_reason

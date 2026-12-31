"""ルート生成の振る舞いを、公開の入口（`RouteGenerator`）だけから確かめる。

小さな道路網（3×3の格子、1辺約1km）を`RoadNetwork`で組み、生成の結果（`RouteCandidate`）の性質を見る。
探索の途中状態・キャッシュ・内部の関数には触らない——道路網の持ち方やエンジンの組み立てを作り替えても、
同じ道路網と設定から同じ性質の経路が出ることを、このファイルが通り続けることで示す。

ここで見ないもの:
- 出てくるルートの長さ・重さ・並び → `test_route_requirements.py`、ターンの費用 → `test_turn_structure.py`
- 候補の並べ方・周回の距離の幅・理由の文面・候補のidとラベル（戦略層） → `test_route_generator.py`。ここでは、エンジンが断った
  ときに候補が空になることまでを見る
- 材料の値の求め方 → `test_material_values.py`
- 候補の区間の表示（到達予想・曲がる所・道のり・標高・区分）と費用の内訳 → `test_route_generation_segments.py`
- ルート編集の入口 → `test_route_editing_behavior.py`

道路網と、それをエンジンへ渡す道具は`tests/route_world.py`が持つ（HTTPの入口のテストと共有）。
"""

import math
from contextlib import ExitStack
from itertools import accumulate

import numpy as np
import pytest

from app.domain.geo import KM_PER_DEGREE_LATITUDE, haversine_distance_km, km_per_degree_longitude
from app.domain.graph import node_key, parse_edge_id
from app.domain.road_network import RoadNetwork, edge_row_of
from app.domain.road_network_build import HIT_BOTH_WAYS, NetworkRegulations
from app.domain.route import Coordinates, DrawnLine, RoadLine, RoadWaypoint
from app.domain.traffic_regulation import DIRECTED_REGULATION_KINDS, REGULATION_KINDS, RegulationKind, RegulationSlot
from app.domain.wind import WeatherForecastSeries
from tests.cost_axes_fixture import cost_axes, cost_axes_declared
from tests.road_network_fixture import turns_prohibited
from app.domain.route_request import FixedPoints
from tests.route_world import (
    BAD_MATERIAL,
    CALM,
    BASE_LAT,
    BASE_LON,
    CENTER,
    DEPARTURE,
    LATTICE,
    LAT_STEP,
    LON_STEP,
    NODE_OF,
    NORTH_EAST,
    SOUTH_EAST,
    SOUTH_WEST,
    STRAIGHT_THROUGH_THE_CENTER,
    assert_connected,
    at,
    edges_of,
    fastest_of,
    generator_for,
    grid_network,
    TOWN_BLOCKS_PER_KM,
    town_coordinates,
    town_node,
    lattice_at,
    lattice_network,
    lattice_node,
    lattice_ways,
    edges_along,
    node_point,
    nodes_of,
    road_network,
    straight_through_the_center_prohibited,
    ways_of,
)


#: 避けたい材料の道の、`avoid_weight` 1あたりの1kmあたりの重さ（道のストレスの軸`BAD_AXIS`）。重さ1の道1kmの代償は、標準の
#: 強さ・βで時速20kmの1kmの所要時間の0.7倍。
BAD_PER_KM_PER_WEIGHT = 1.0


def town_road_km(network: RoadNetwork, candidate) -> list[float]:
    """候補の区間ごとの長さ（km）。"""
    rows = [edge_row_of(network, *parse_edge_id(edge_id)) for edge_id in candidate.edge_ids]
    return (np.asarray(network.distance_m)[rows] / 1000).tolist()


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

    candidates = (await generator.generate(
        at(NODE_OF[2, 1]), FixedPoints(waypoints=[], destination=at(NODE_OF[0, 1])), None, max_routes=3, start_time=DEPARTURE)).candidates

    assert candidates
    assert any(way in middle and not forward for c in candidates for way, _, forward in edges_of(c)) == rides_down_the_middle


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
    generator = await engine_over(straight_through_the_center_prohibited(slot))

    candidates = (await generator.generate(
        at(NODE_OF[0, 1]), FixedPoints(waypoints=[at(node) for node in waypoints], destination=at(NODE_OF[2, 1])), None, max_routes=3, start_time=DEPARTURE)).candidates

    assert candidates
    for candidate in candidates:
        assert_connected(candidate, NODE_OF[0, 1], NODE_OF[2, 1])
    straight = list(STRAIGHT_THROUGH_THE_CENTER)
    assert any(c.edge_ids[i:i + 2] == straight for c in candidates for i in range(len(c.edge_ids))) == rides_straight


@pytest.mark.parametrize("destination", [None, (1, 5)], ids=["周回", "目的地"])
@pytest.mark.parametrize(("point", "rideable"), [
    ("locked", False), ("closed", False), ("elevator", True), ("cycle_barrier", True),
], ids=["鍵のかかった門", "自転車通行止めの柵", "エレベーター", "自転車止めの柵"])
async def test_a_route_never_rides_a_road_with_a_gate_a_bicycle_cannot_pass(engine_over, destination, point, rideable):
    """門・柵の点のある道（北へ1つ目の横の列）は、ほかの道より易しくても、自転車では通れない点のときだけ周回にも目的地への道にも
    使わない。降りて押せば通れる点の道は、これまでどおり使う。"""
    size = 6
    ways = lattice_ways(size)
    marked = [way for way, ends in ways.items() if set(ends) <= {lattice_node(1, col) for col in range(size)}]
    network = lattice_network(size, bad_ways=set(ways) - set(marked), dismounts_of={way: [(0.5, point)] for way in marked})
    generator = await engine_over(network, avoid_weight=1.0)
    fixed = FixedPoints(waypoints=[], destination=None if destination is None else lattice_at(*destination))

    candidates = (await generator.generate(
        lattice_at(0, 2), fixed, 12.0 if destination is None else None, max_routes=5,
        start_time=DEPARTURE)).candidates

    assert candidates
    assert any(set(ways_of(candidate)) & set(marked) for candidate in candidates) == rideable


# --- 候補の選び方 ---


async def test_the_fastest_route_stays_the_same_whatever_weight_the_penalties_have(engine_over):
    """最速の印のルートは所要時間だけで選ぶ。避けたい道の重みを変えても、その道と所要時間は変わらない。"""
    async def fastest(weight: float):
        generator = await engine_over(grid_network(bad_ways={100}), avoid_weight=weight)
        return fastest_of((await generator.generate(
            at(SOUTH_WEST), FixedPoints(waypoints=[], destination=at(SOUTH_EAST)), None, max_routes=3, start_time=DEPARTURE)).candidates)

    light, heavy = await fastest(1.0), await fastest(5.0)

    assert (heavy.edge_ids, heavy.estimated_duration_seconds) == (light.edge_ids, light.estimated_duration_seconds)


async def test_the_same_request_returns_the_same_routes(engine_over):
    """同点の候補も毎回同じ順で返す。変わると、ルート編集で送り返すidが指す先が変わる。"""
    first = (await (await engine_over(grid_network())).generate(
        at(SOUTH_WEST), FixedPoints(waypoints=[], destination=at(NORTH_EAST)), None, max_routes=5, start_time=DEPARTURE)).candidates
    second = (await (await engine_over(grid_network())).generate(
        at(SOUTH_WEST), FixedPoints(waypoints=[], destination=at(NORTH_EAST)), None, max_routes=5, start_time=DEPARTURE)).candidates

    assert [c.edge_ids for c in first] == [c.edge_ids for c in second]


#: `_dead_end_network`の袋小路のノード。東の1本道（途中の2点と行き止まり）・北の先に小さな輪のある1本道・西の1本道。
EAST_SPUR = (9001, 9002, 9003)
NORTH_POCKET = (9101, 9102, 9103)
WEST_SPUR = (9201, 9202)


def _dead_end_network() -> RoadNetwork:
    """1辺6kmの街の格子（どの道も避けたい道）に、易しい道の袋小路を3つ付けた道路網。東は南東の角から東へ3kmの
    行き止まり、北は北西の角から北へ1kmの道の先に1辺約1kmの三角の輪、西は中ほどの西の端から西へ2kmの行き止まり。"""
    side_km = 6
    coordinates, ways = town_coordinates(side_km), lattice_ways(side_km * TOWN_BLOCKS_PER_KM + 1)
    bad_ways = list(ways)

    def spur(start: int, nodes: tuple[int, ...], steps: list[tuple[float, float]]) -> None:
        lat, lon = coordinates[start]
        previous = start
        for node, (north, east) in zip(nodes, steps):
            coordinates[node] = (lat + north * LAT_STEP, lon + east * LON_STEP)
            ways[len(ways) + 1] = (previous, node)
            previous = node

    spur(town_node(0, side_km), EAST_SPUR, [(0, 1), (0, 2), (0, 3)])
    spur(town_node(side_km, 0), NORTH_POCKET, [(1, 0), (1.9, 0.5), (1.9, -0.5)])
    ways[len(ways) + 1] = (NORTH_POCKET[2], NORTH_POCKET[0])
    spur(town_node(3, 0), WEST_SPUR, [(0, -1), (0, -2)])
    return road_network(ways, coordinates, bad_ways=bad_ways)


# --- 経由地・目的地の扱い ---


#: 置いた点（経由地・目的地）を通る生成を見る街。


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


#: 北東の角（ノード4）で、道4から道3へ曲がるのを禁じた交通規制。輪を逆に回る（O→南西→W→A→O）と、ここを通る。
_NORTH_EAST_TURN_PROHIBITED = turns_prohibited(RegulationSlot(True), [4, 0, 0, 3, 0, 0])


async def test_no_loop_is_ridden_through_a_prohibited_turn_whichever_way_round_it_goes(engine_over):
    """逆回りは曲がる向きも逆になる。逆に回ったほうが易しい輪で、逆回りだけが通る曲がりを禁じても、どの候補もその曲がりを
    通らない——順回りの曲がりだけを照らすと、禁止の曲がりを通る周回を出す。"""
    ring = road_network(
        {1: (1, 2), 2: (2, 3), 3: (3, 4), 4: (4, 5), 5: (5, 6), 6: (6, 1)}, RING_COORDINATES, bad_forward_ways={1, 2},
        regulations=_NORTH_EAST_TURN_PROHIBITED,
    )
    generator = await engine_over(ring, avoid_weight=1.0)

    candidates = (await generator.generate(
        node_point(ring, 1), FixedPoints(waypoints=[node_point(ring, 3)], destination=None), None, max_routes=3, start_time=DEPARTURE)).candidates

    assert candidates
    for candidate in candidates:
        ways = ways_of(candidate)
        assert (4, 3) not in set(zip(ways, ways[1:]))


#: `_relay_detour_network`の寄り道の先のノード。
DETOUR_TIP = 6


def _relay_detour_network(regulations: NetworkRegulations | None = None) -> tuple[RoadNetwork, Coordinates]:
    """出発地（ノード1）を角の1つとする5角の道の、出発地の向かいの辺 A–B（ノード3–4、0.3km）の外へ、易しい道の寄り道
    A→`DETOUR_TIP`→B（各0.7km）を付けた道路網と出発地。5角の辺は避けたい道。5角を回る周回（11.5km）も、寄り道へ回る周回（12.6km）も、12km±1.5kmに入る。"""
    km_lon = km_per_degree_longitude(BASE_LAT)
    far_side_km = 1.2 + math.sqrt(3.58**2 - 1.45**2)
    east_north_km = {
        1: (0.0, 0.0), 2: (-1.6, 1.2), 3: (-0.15, far_side_km), 4: (0.15, far_side_km), 5: (1.6, 1.2),
        DETOUR_TIP: (0.0, far_side_km + math.sqrt(0.7**2 - 0.15**2)),
    }
    # 寄り道の付け根から1kmの所。遠回りは決まった長さの区間で見るので、付け根のそばの道をその長さより短くしておく。
    for node, root, corner in ((7, 3, 2), (8, 4, 5)):
        ratio = 1.0 / math.dist(east_north_km[root], east_north_km[corner])
        east_north_km[node] = tuple(a + (b - a) * ratio for a, b in zip(east_north_km[root], east_north_km[corner]))
    coordinates = {node: (BASE_LAT + north / KM_PER_DEGREE_LATITUDE, BASE_LON + east / km_lon)
                   for node, (east, north) in east_north_km.items()}
    ways = {1: (1, 2), 2: (7, 3), 3: (3, 4), 4: (4, 8), 5: (5, 1), 6: (3, DETOUR_TIP), 7: (DETOUR_TIP, 4), 8: (2, 7), 9: (8, 5)}
    network = road_network(ways, coordinates, bad_ways={1, 2, 3, 4, 5, 8, 9}, regulations=regulations)
    return network, node_point(network, 1)


@pytest.mark.parametrize(
    ("network", "origin", "waypoints"),
    [
        pytest.param(LATTICE, lattice_node(1, 1), [lattice_node(1, 4), lattice_node(4, 4)], id="経由地2つ"),
        # Wだけを置いた周回は逆に回ったほうが易しい（`RING`）ので、逆回りの経由地の道のりを見る。
        pytest.param(RING, 1, [3], id="逆に回った経由地1つ"),
    ],
)
async def test_each_placed_point_is_listed_at_the_distance_where_the_route_passes_it(
    engine_over, network, origin, waypoints,
):
    """経由地ごとの道のりは、置いた順に、経路がその経由地を通るまでの道の長さ——違う距離だと、道のりのグラフの
    経由地の印が地図のピンと別の所に出る。"""
    generator = await engine_over(network, avoid_weight=1.0)

    candidates = (await generator.generate(
        node_point(network, origin), FixedPoints(waypoints=[node_point(network, point) for point in waypoints], destination=None), None, max_routes=3, start_time=DEPARTURE)).candidates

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


async def test_a_point_on_roads_closed_to_bicycles_at_the_time_is_moved_to_a_road_open_then(engine_over):
    """出発の時間帯に自転車も通れなくなる道（歩行者天国等）にしかつながらない所に置いた出発地は、その時間帯に出入りできる道へ
    寄せる——寄せないと、出る区間が全部除かれ、経路が見つからない。南西の角から出る2本の道に、朝（7〜10時）だけ自転車も通れない
    規制が当たり、8時10分に出る。"""
    morning = RegulationSlot(True, hours_from=7 * 60, hours_to=10 * 60)
    regulations = NetworkRegulations(
        regulation_count=1, regulation_kind=np.full(1, REGULATION_KINDS.index(RegulationKind.TRAFFIC_CLOSURE)), hit_way=np.array([100, 200]), hit_segment=np.array([0, 0]), hit_regulation=np.array([0, 0]), hit_forward=np.full(2, HIT_BOTH_WAYS),
        slot_regulation=np.array([0]), slot_values=np.array([morning.as_values()], dtype=np.int16))
    generator = await engine_over(grid_network(regulations=regulations))

    generated = await generator.generate(
        at(SOUTH_WEST), FixedPoints(waypoints=[], destination=at(NORTH_EAST)), None, max_routes=3, start_time=DEPARTURE)

    assert generated.candidates
    for candidate in generated.candidates:
        assert node_key(SOUTH_WEST) not in candidate.node_ids


async def test_a_loop_on_a_single_road_turns_back_on_the_spot(engine_over):
    """横道の無い一本道では、走った道をその場で折り返して戻る周回を出す。"""
    road = road_network({100 + i: (i, i + 1) for i in range(16)}, {i: (35.60 + i * 0.0045, 139.60) for i in range(17)})
    generator = await engine_over(road)

    candidates = (await generator.generate(
        node_point(road, 0), FixedPoints(waypoints=[], destination=None), 10.0, max_routes=3, start_time=DEPARTURE)).candidates

    assert candidates
    for candidate in candidates:
        ways = ways_of(candidate)
        assert ways == ways[::-1] and 8.5 <= candidate.distance_km <= 11.5


async def test_roads_that_close_during_the_ride_are_ridden_only_before_they_close(engine_over):
    """街の道の4本に1本が、出発の15分後から通行止めになる。閉まる前に着く所は通ってよく、閉まった後（着くまでの時間の15%の余裕を含む）は、
    どのルートも通らない。着く時刻は、止まらずに時速20kmで走った時刻より早くならない。"""
    side_km = 5
    ways = lattice_ways(side_km * TOWN_BLOCKS_PER_KM + 1)
    closing = np.sort(np.random.default_rng(1).choice(sorted(ways), len(ways) // 4, replace=False))
    closes = (DEPARTURE.hour * 60 + DEPARTURE.minute) + 15
    regulations = NetworkRegulations(
        regulation_count=1, regulation_kind=np.full(1, REGULATION_KINDS.index(RegulationKind.TRAFFIC_CLOSURE)),
        hit_way=closing, hit_segment=np.zeros(len(closing), dtype=int), hit_regulation=np.zeros(len(closing), dtype=int),
        hit_forward=np.full(len(closing), HIT_BOTH_WAYS), slot_regulation=np.array([0]),
        slot_values=np.array([RegulationSlot(True, hours_from=closes, hours_to=closes + 600).as_values()], dtype=np.int16))
    town = road_network(ways, town_coordinates(side_km), regulations=regulations)
    generator = await engine_over(town)

    candidates = (await generator.generate(
        node_point(town, town_node(side_km / 2, side_km / 2)), FixedPoints(waypoints=[], destination=None), 9.0, max_routes=8, start_time=DEPARTURE)).candidates

    assert candidates
    ridden_km = [before for candidate in candidates
                 for way, before in zip(ways_of(candidate), [0.0, *accumulate(town_road_km(town, candidate))], strict=False) if way in closing]
    assert ridden_km
    assert all(before / 20.0 * 60 * 1.15 < 15.0 for before in ridden_km)


def _road(cells: list[tuple[int, int]], pressed: list[int]) -> RoadWaypoint:
    """`LATTICE`の交差点`cells`を順にたどる線の、経由地の道。`pressed`は押した点の、`cells`での位置。"""
    return RoadWaypoint(points=[lattice_at(*cells[at]) for at in pressed], line=[lattice_at(*cell) for cell in cells])


def _ridden_at(candidate, edges: list[str]) -> int:
    """候補が区間の並び`edges`を続けて走り始める位置。走らなければ-1。"""
    return next((at for at in range(len(candidate.edge_ids)) if candidate.edge_ids[at:at + len(edges)] == edges), -1)


@pytest.mark.parametrize("target_km", [None, 18.0], ids=["距離の指定なし", "目標距離"])
async def test_every_route_rides_each_road_drawn_along_its_line_in_the_order_placed(engine_over, target_km):
    """経由地に道を2本引くと、どの候補も、それぞれの道を引いた向きに途切れずに全部走り、置いた順に走る——どれかを外すと、
    利用者が選んだ道を走らないルートが出る。"""
    # 1本目は、押した点（両端）を結ぶ一番短い道（まっすぐ東へ）と違う、北へ回り込む線。
    first, second = [(2, 1), (3, 1), (3, 2), (3, 3), (2, 3)], [(4, col) for col in range(4, 0, -1)]
    generator = await engine_over(LATTICE)

    candidates = (await generator.generate(
        lattice_at(0, 0), FixedPoints(waypoints=[_road(first, [0, 4]), _road(second, [0, 3])], destination=None), target_km,
        max_routes=3, start_time=DEPARTURE)).candidates

    assert candidates
    ways = lattice_ways(6)
    for candidate in candidates:
        at = [_ridden_at(candidate, edges_along(ways, [lattice_node(*cell) for cell in road])) for road in (first, second)]
        assert -1 < at[0] < at[1]
        assert candidate.road_joins == [0, 0]


async def test_only_the_part_off_the_line_is_joined_by_nearby_roads(engine_over):
    """線の途中に引いた向きへ走れない一方通行があると、そこだけを近くの道でつなぎ、線のほかの所は線のとおりに走り、つないだ数を
    返す——線から外れた所を数えないと、利用者は引いた道と違う所を走ると知らずに選ぶ。"""
    ways = lattice_ways(6)
    oneway = next(way for way, pair in ways.items() if pair == (lattice_node(2, 2), lattice_node(2, 3)))
    road = [(2, col) for col in range(4, 0, -1)]
    generator = await engine_over(lattice_network(6, oneway_ways=[oneway]))

    candidates = (await generator.generate(
        lattice_at(0, 0), FixedPoints(waypoints=[_road(road, [0, 3])], destination=None), None, max_routes=3, start_time=DEPARTURE)).candidates

    assert candidates
    for candidate in candidates:
        before, after = (_ridden_at(candidate, edges_along(ways, [lattice_node(*cell) for cell in part])) for part in (road[:2], road[2:]))
        assert -1 < before < after
        assert (oneway, 0, False) not in edges_of(candidate)
        assert candidate.road_joins == [1]


async def test_a_road_too_short_to_leave_its_crossing_is_passed_as_a_point(engine_over):
    """押した点がどれも同じ交差点へ寄るほど短い道は、その交差点を通る経由地にする——道として扱うと走る区間が無く、ルートが1本も出ない。"""
    generator = await engine_over(LATTICE)

    candidates = (await generator.generate(
        lattice_at(0, 0), FixedPoints(waypoints=[_road([(2, 2), (2, 2)], [0, 1])], destination=None), None,
        max_routes=3, start_time=DEPARTURE)).candidates

    assert candidates
    for candidate in candidates:
        assert candidate.waypoint_distances_km
        assert candidate.road_joins == [0]


def _cells_of(line: RoadLine) -> list[tuple[int, int]]:
    """つないだ線`line`の点を、`LATTICE`の交差点の（行, 列）にしたもの。どの交差点でもない点があれば落ちる。"""
    cells = {(row, col): lattice_at(row, col) for row in range(6) for col in range(6)}
    return [next(cell for cell, at in cells.items() if haversine_distance_km(at, point) < 0.001) for point in line.line]


async def test_a_road_joined_by_pressing_and_drawing_is_ridden_as_shown(engine_over):
    """押した2点は一番短い道でつなぎ、違う道へ線を引いて直すとその道を通る。返した線を経由地の道に置くと、どの候補もその道を
    つながずに走る——返す線と生成の道がずれると、画面で見せた道と違う道を走るルートが出る。"""
    generator = await engine_over(LATTICE)
    detour = [(2, 1), (3, 1), (3, 2), (3, 3), (2, 3)]

    straight = await generator.road_line([lattice_at(2, 1), lattice_at(2, 3)], [], DEPARTURE)
    drawn = await generator.road_line(
        [lattice_at(2, 1), lattice_at(2, 3)], [DrawnLine(line=[lattice_at(*cell) for cell in detour], half_m=50.0)], DEPARTURE)

    assert isinstance(straight, RoadLine) and isinstance(drawn, RoadLine)
    assert _cells_of(straight) == [(2, 1), (2, 2), (2, 3)]
    assert _cells_of(drawn) == detour
    candidates = (await generator.generate(
        lattice_at(0, 0), FixedPoints(waypoints=[RoadWaypoint(points=drawn.points, line=drawn.line)], destination=None), None,
        max_routes=3, start_time=DEPARTURE)).candidates
    assert candidates
    for candidate in candidates:
        assert _ridden_at(candidate, edges_along(lattice_ways(6), [lattice_node(*cell) for cell in detour])) > -1
        assert candidate.road_joins == [0]


async def test_pressed_points_are_joined_around_a_one_way_road(engine_over):
    """押した2点の間の一番短い道に逆向きの一方通行があると、そこだけを近くの道で回ってつなぐ——逆走する線を返すと、利用者は
    走れない道を必ず通る道に選ぶ。"""
    ways = lattice_ways(6)
    oneway = next(way for way, pair in ways.items() if pair == (lattice_node(2, 2), lattice_node(2, 3)))
    generator = await engine_over(lattice_network(6, oneway_ways=[oneway]))

    line = await generator.road_line([lattice_at(2, 4), lattice_at(2, 1)], [], DEPARTURE)

    assert isinstance(line, RoadLine)
    cells = _cells_of(line)
    assert (cells[0], cells[-1]) == ((2, 4), (2, 1))
    assert ((2, 3), (2, 2)) not in set(zip(cells, cells[1:]))

"""停止要因と交差点の数（`batch/derive_counts.py`）が、経路の上でどう通っても1か所1回になること。

生データ（道・ノードのタグ）から派生の段を本物のまま通し、区間の値を経路に沿って足す。
見ないもの: 道の値が区間の和であること → `test_derive_counts.py`の流し直しのテスト。道に属さないノードの
種別と行 → `test_derive_nodes.py`。
"""

import asyncpg
import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncSession

from app.batch import derive_topology
from app.domain.road_classes import EMPTY_ROAD_CLASSES
from app.domain.geo import KM_PER_DEGREE_LATITUDE
from app.domain.traffic import SIGNAL_COUNT_KIND, STOP_COUNT_KIND, poi_density_material_id
from app.domain.tuning import STOP_CLUSTER_DISTANCE_ID
from app.infrastructure.road_graph_repository import RoadGraphRepository
from tests.source_ingest import (
    WAY_ORIGIN,
    derive_counts_at_default_tuning,
    derive_nodes_at_default_radius,
    ingest_records,
    point_record,
    way_record,
)
from tests.tuning_fixture import TUNING

# moduleスコープのroad_graph_engine（conftest.py）の上のDBを使うため、.claude/rules/testing-backend.mdのパターン2どおり
# loop_scope="module"が必須。
pytestmark = pytest.mark.asyncio(loop_scope="module")

BASE_LON, BASE_LAT = WAY_ORIGIN
SIGNAL = {"highway": "traffic_signals"}
LEVEL_CROSSING = {"railway": "level_crossing"}
#: まとめる距離を緯度の差の度へ直す係数。南北に並べた2点の地面の距離が、まとめる距離の何倍かを決める。
_CLUSTER_DISTANCE_DEGREES = TUNING[STOP_CLUSTER_DISTANCE_ID] / (KM_PER_DEGREE_LATITUDE * 1000.0)

#: ノード → (経度の差, 緯度の差, タグ)。0.0001度は約10m、同じ種別の点をまとめる距離の内側。
NODES: dict[int, tuple[float, float, dict[str, str]]] = {
    # 4本の道が集まる交差点。信号は交差点のノードではなく、3本の流入路の途中にある。
    100: (0.0, 0.0, {}),
    11: (-0.002, 0.0, {}), 12: (-0.0001, 0.0, SIGNAL),
    21: (0.002, 0.0, {}), 22: (0.0001, 0.0, SIGNAL),
    31: (0.0, 0.002, {}), 32: (0.0, 0.0001, SIGNAL),
    41: (0.0, -0.002, {}), 42: (0.0, -0.0001, {}),
    # 交差点から離れた、道の途中の信号（横断歩道の押しボタン信号など）。
    51: (0.01, 0.0, {}), 52: (0.0105, 0.0, SIGNAL), 53: (0.011, 0.0, {}),
    # 道の継ぎ目のノードに乗る信号。
    61: (0.0, 0.01, {}), 62: (0.0005, 0.01, SIGNAL), 63: (0.001, 0.01, {}),
    # 複線の踏切（線路1本ごとに1点）。
    81: (0.0, 0.02, {}), 82: (0.0005, 0.02, LEVEL_CROSSING),
    83: (0.00055, 0.02, LEVEL_CROSSING), 84: (0.001, 0.02, {}),
    # 南北に並んだ2つの信号。地面の距離がまとめる距離のすぐ内側の組と、すぐ外側の組。
    91: (0.0, 0.03, {}), 92: (0.0, 0.0305, SIGNAL),
    93: (0.0, 0.0305 + 0.9 * _CLUSTER_DISTANCE_DEGREES, SIGNAL), 94: (0.0, 0.032, {}),
    101: (0.0, 0.04, {}), 102: (0.0, 0.0405, SIGNAL),
    103: (0.0, 0.0405 + 1.1 * _CLUSTER_DISTANCE_DEGREES, SIGNAL), 104: (0.0, 0.042, {}),
    # 脇道だけに一時停止がある交差点。標識は、交差点へ向かう向きに走る車へのもの。
    110: (0.02, 0.0, {}), 111: (0.02, 0.002, {}), 112: (0.02, 0.0001, {"highway": "stop", "direction": "forward"}),
    113: (0.02, -0.002, {}), 114: (0.02, -0.0001, {"highway": "stop", "direction": "Backward"}),
    115: (0.018, 0.0, {}), 116: (0.022, 0.0, {}),
    # 道の継ぎ目の、向きを言う一時停止と、道の途中の、向きを言わない一時停止。
    121: (0.02, 0.01, {}), 122: (0.0205, 0.01, {"highway": "stop", "direction": "forward"}), 123: (0.021, 0.01, {}),
    131: (0.02, 0.02, {}), 132: (0.0205, 0.02, {"highway": "stop"}), 133: (0.021, 0.02, {}),
    124: (0.0205, 0.009, {}), 134: (0.0205, 0.019, {}),
    # 戻りの道の途中の点。どれも数える点から約90m以上離れる。
    54: (0.0105, -0.001, {}), 64: (0.0005, 0.009, {}), 85: (0.0005, 0.019, {}),
    95: (0.001, 0.031, {}), 105: (0.001, 0.041, {}),
}

WAYS: dict[int, list[int]] = {
    1: [11, 12, 100], 2: [100, 22, 21], 3: [31, 32, 100], 4: [100, 42, 41],
    5: [51, 52, 53],
    6: [61, 62], 7: [62, 63],
    8: [81, 82, 83, 84],
    9: [91, 92, 93, 94], 10: [101, 102, 103, 104],
    11: [111, 112, 110], 12: [110, 114, 113], 13: [115, 110], 14: [110, 116],
    15: [121, 122], 16: [122, 123], 17: [131, 132, 133],
    # 輪を閉じる戻りの道（区間を作る段は行き止まりの枝を道路網に入れない）。
    1001: [11, 31], 1002: [21, 41], 1005: [53, 54, 51], 1006: [63, 64, 61],
    1008: [84, 85, 81], 1009: [94, 95, 91], 1010: [104, 105, 101],
    1011: [111, 115], 1012: [113, 116], 1015: [123, 124, 121], 1017: [133, 134, 131],
}

#: 経路（通る道の並び）。どの道も区間1本になる（途中のノードはどれも2本以上の道が通らない）。
ROUTES: dict[str, tuple[int, ...]] = {
    "交差点を直進": (1, 2),
    "交差点を信号の無い流入路へ曲がる": (1, 4),
    "信号の無い流入路から直進": (4, 3),
    "道の途中の信号を通る": (5,),
    "継ぎ目の信号を通る": (6, 7),
    "複線の踏切を渡る": (8,),
}


def _point(node_id: int) -> tuple[float, float]:
    dlon, dlat, _ = NODES[node_id]
    return (BASE_LON + dlon, BASE_LAT + dlat)


@pytest_asyncio.fixture(scope="module", loop_scope="module")
async def stop_conn(derive_conn):
    """道とノードを取り込み、区間・ノードの材料・数え上げまで作った状態。"""
    await ingest_records("osm_way", [
        way_record(way_id, [_point(n) for n in node_ids], node_ids)
        for way_id, node_ids in WAYS.items()], conn=derive_conn)
    await ingest_records("osm_node", [
        point_record(node_id, *_point(node_id), tags)
        for node_id, (_, _, tags) in NODES.items()], conn=derive_conn)
    await derive_topology.derive(derive_conn, road_classes=EMPTY_ROAD_CLASSES)
    await derive_nodes_at_default_radius(derive_conn)
    await derive_counts_at_default_tuning(derive_conn)
    return derive_conn


async def _along(conn: asyncpg.Connection, column: str) -> dict[str, float]:
    """経路ごとに、通る区間の値を足す（どの道も区間1本）。"""
    values = {r["osm_way_id"]: r["v"] for r in await conn.fetch(
        f"SELECT osm_way_id, {column} AS v FROM edge_counts")}
    return {name: sum(values[w] for w in ways) for name, ways in ROUTES.items()}


async def test_each_stop_place_counts_once_on_any_route_through_it(stop_conn):
    """まとまり1つ（信号交差点・道の途中の信号・複線の踏切）は、どの経路で通っても1回。

    区間の端に乗る点だけを数えると、流入路の途中にある信号・道の途中の信号・踏切が0回になる。
    端の0.5を整数へ丸めると、継ぎ目の信号が2回になる。
    """
    signals = await _along(stop_conn, "poi_signal")
    crossings = await _along(stop_conn, "poi_level_crossing")
    level_crossing_route = "複線の踏切を渡る"
    assert signals == {name: 0.0 if name == level_crossing_route else 1.0 for name in ROUTES}
    assert crossings == {name: 1.0 if name == level_crossing_route else 0.0 for name in ROUTES}


@pytest.mark.parametrize(("ways", "stops"), [
    ([(11, True), (12, True)], 1), ([(12, False), (11, False)], 1), ([(13, True), (14, True)], 0), ([(11, True), (14, True)], 1),
    ([(13, True), (12, True)], 0), ([(15, True), (16, True)], 1), ([(16, False), (15, False)], 0), ([(17, True)], 1), ([(17, False)], 1)],
    ids=["脇道から脇道へ", "脇道から逆に", "優先の道をまっすぐ", "脇道から優先の道へ", "優先の道から脇道へ", "継ぎ目の標識の向きに",
         "継ぎ目の標識の逆に", "向きを言わない標識", "向きを言わない標識を逆に"])
async def test_a_stop_sign_counts_only_when_ridden_the_way_it_faces(stop_conn, road_graph_engine, ways, stops):
    """一時停止の標識は、標識の向きに標識へ着くときだけ1回数える。向きを読まないと、優先の道をまっすぐ走っても、脇道の標識で止まると
    数える。向きを言わない標識は、どちら向きでも数える。"""
    async with AsyncSession(road_graph_engine) as session:
        materials = await RoadGraphRepository(session).get_edge_material_arrays(
            [way for way, _ in ways], [0] * len(ways), [forward for _, forward in ways])
    column = materials.numeric_ids.index(poi_density_material_id(STOP_COUNT_KIND))
    assert materials.numeric_values[:, column].sum() == stops


async def test_stop_points_are_grouped_by_their_distance_on_the_ground(stop_conn):
    """同じ種別の点は、地面の距離がまとめる距離の内なら1か所、外なら2か所に数える。

    Web Mercator の m で測ると、関東の緯度では南北の地面の距離を約1.2倍に測り、内側の組まで2か所になって
    経路の所要時間へ信号の待ちを余計に足す。
    """
    values = {r["osm_way_id"]: r["poi_signal"] for r in await stop_conn.fetch(
        "SELECT osm_way_id, poi_signal FROM edge_counts WHERE osm_way_id IN (9, 10)")}
    assert values == {9: 1.0, 10: 2.0}


async def test_an_intersection_counts_once_on_a_route_through_it(stop_conn):
    """枝の多い交差点のノードは、入る区間と出る区間が0.5ずつ持ち、通れば1回になる。
    枝の少ないノード（道の継ぎ目・行き止まり）は交差点に数えない。"""
    through_intersection = {name for name, ways in ROUTES.items()
                            if any(100 in WAYS[w] for w in ways)}
    assert await _along(stop_conn, "intersection_count") == {
        name: 1.0 if name in through_intersection else 0.0 for name in ROUTES}


async def test_the_nodes_inside_a_stop_place_are_those_whose_roads_carry_its_half(stop_conn):
    """場所の中の頂点は、区間の数で場所の半分を持つ端と同じ。そこから出る経路は、最初の区間が持つその半分を数えない。道の途中の点
    （道の途中の信号・複線の踏切）の場所は、頂点を中に持たない。"""
    rows = await stop_conn.fetch("SELECT osm_node_id, count_kind FROM stop_place_nodes")
    assert {(r["osm_node_id"], r["count_kind"]) for r in rows} == {(100, SIGNAL_COUNT_KIND), (62, SIGNAL_COUNT_KIND)}

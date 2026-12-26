"""ノードの種別と信号の交差点（`batch/derive_nodes.py`）の、点を交差点へ入れる判定。

見ないもの: タグから種別・信号への読み替えの両側 → `test_tag_classification.py`。管理画面で変えた半径が
この段へ渡ること → `test_derive_cli.py`。
"""

import asyncpg
import pytest
import pytest_asyncio

from app.batch import derive_topology
from app.domain.road_classes import EMPTY_ROAD_CLASSES
from tests.conftest import empty_ingested_tables
from tests.source_ingest import WAY_ORIGIN, derive_nodes_at_default_radius, ingest_records, point_record, way_record

# moduleスコープのroad_graph_engine（conftest.py）の上のDBを使うため、.claude/rules/testing-backend.mdのパターン2どおり
# loop_scope="module"が必須。
pytestmark = pytest.mark.asyncio(loop_scope="module")

BASE_LON, BASE_LAT = WAY_ORIGIN
#: 経度0.001度は約90m。信号の交差点へ点を入れる半径と、信号の点をまとめる距離より十分に遠い。
STEP = 0.001
#: 経度0.0001度は約9m。半径の内側。
NEAR = 0.0001

WAYS: tuple[tuple[int, list[int]], ...] = ((100, [1, 3]), (200, [3, 5]))

#: (ノードid, 経度, 緯度, タグ)。9はどの道にも属さない信号で、ノード5のすぐ隣に立つ。
NODES: tuple[tuple[int, float, float, dict[str, str]], ...] = (
    (1, BASE_LON + STEP * 1, BASE_LAT, {}),
    (3, BASE_LON + STEP * 3, BASE_LAT, {"highway": "traffic_signals"}),
    (5, BASE_LON + STEP * 5, BASE_LAT, {}),
    (9, BASE_LON + STEP * 5 + NEAR, BASE_LAT, {"highway": "traffic_signals"}),
)


async def _ingest(conn: asyncpg.Connection) -> None:
    """`WAYS`と`NODES`を取り込む。"""
    position = {node_id: (lon, lat) for node_id, lon, lat, _ in NODES}
    await ingest_records("osm_way", [
        way_record(way_id, [position[n] for n in node_ids], node_ids)
        for way_id, node_ids in WAYS], conn=conn)
    await ingest_records("osm_node", [
        point_record(node_id, lon, lat, tags)
        for node_id, lon, lat, tags in NODES], conn=conn)


async def _places(conn: asyncpg.Connection) -> dict[int, int]:
    """点ごとの、入る信号の交差点の番号（入らない点は無い）。"""
    return {r["osm_node_id"]: r["place_id"] for r in await conn.fetch("SELECT osm_node_id, place_id FROM signal_place_nodes")}


@pytest_asyncio.fixture(loop_scope="module")
async def node_conn(derive_conn):
    """同じ生データを取り込み、作り直した状態。"""
    await empty_ingested_tables(derive_conn)
    await _ingest(derive_conn)
    await derive_topology.derive(derive_conn, road_classes=EMPTY_ROAD_CLASSES)
    await derive_nodes_at_default_radius(derive_conn)
    return derive_conn


async def test_a_point_near_a_signal_enters_its_intersection_and_a_far_one_does_not(node_conn):
    """信号の点から半径の内にある点（信号の点自身を含む）だけが、その信号の交差点に入る。まとめる距離より離れた信号は別の交差点。"""
    places = await _places(node_conn)

    assert set(places) == {3, 5, 9}
    assert places[5] == places[9] != places[3]
    assert await node_conn.fetchval("SELECT count(*) FROM signal_places") == 2

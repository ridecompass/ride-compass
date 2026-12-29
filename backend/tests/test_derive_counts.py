"""区間に付く数の値（`batch/derive_counts.py`）が、意図した区間へ数を付けること。

見るもの: 道路網に乗らない停止要因、分かれ目の車止め・ゲート類を数えないこと、区間の上の柵等の種類、降りる点の位置、信号の近くの横断歩道を信号として数える呼び出し、
数えるものの無い区間も0の行を持つこと。
見ないもの: 停止要因と交差点の数え方（場所1つを経路の上で1回） → `test_derive_stop_counts.py`。タグから
種別・数える種別への読み替えの両側 → `test_tag_classification.py`。生データから消えた道の行が残らないことは
`derive_topology`が表を空にして入れ直すことで、外すと主キーの重複で作り直しが落ちる。
"""

import asyncpg
import pytest
import pytest_asyncio
from shapely import LineString, Point
from sqlalchemy.ext.asyncio import AsyncSession

from app.batch import derive_topology
from app.domain.attributes import CategoricalColumn
from app.domain.road_classes import EMPTY_ROAD_CLASSES
from app.domain.geo import KM_PER_DEGREE_LATITUDE
from app.domain.hard_spots import DISMOUNT_POINTS
from app.domain.road_network import edge_key
from app.domain.traffic import POI_COUNT_KINDS, poi_count_column
from app.infrastructure.road_graph_repository import RoadGraphRepository
from tests.conftest import empty_ingested_tables
from tests.source_ingest import (
    WAY_ORIGIN,
    WAY_STEP,
    derive_counts_at_default_tuning,
    derive_nodes_at_default_radius,
    ingest_records,
    point_record,
    way_record,
    zigzag_point,
    zigzag_way_record,
)

# moduleスコープのroad_graph_engine（conftest.py）の上のDBを使うため、.claude/rules/testing-backend.mdのパターン2どおり
# loop_scope="module"が必須。
pytestmark = pytest.mark.asyncio(loop_scope="module")

BASE_LON, BASE_LAT = WAY_ORIGIN


#: (wayのid, 参照ノードid列)。道100〜300はノード3で接し、道400・500が輪を閉じる（区間を作る段は行き止まりの枝を
#: 道路網に入れない）。道600は、道500の途中のノード2から南へ出る行き止まりの枝で、道路網に入らない。
WAYS: tuple[tuple[int, list[int]], ...] = (
    (300, [1, 3]),
    (200, [3, 4]),
    (100, [5, 3]),
    (400, [4, 5]),
    (500, [4, 2, 0, 1]),
)
DEAD_END = 600
TIED_NODE = 3
#: 道300（ノード1から3へ東西に延びる）の中ほど。ほかの道はここから約90m以上離れる。
BESIDE_WAY = (BASE_LON + WAY_STEP * 2, BASE_LAT + WAY_STEP)

CROSSING = {"highway": "crossing"}


def _north_of_way(meters: float) -> tuple[float, float]:
    """道300の中ほどから北へ`meters`離れた点。"""
    lon, lat = BESIDE_WAY
    return (lon, lat + meters / (KM_PER_DEGREE_LATITUDE * 1000.0))


async def _derive_with_nodes(conn: asyncpg.Connection,
                             nodes: dict[int, tuple[tuple[float, float], dict[str, str]]]) -> None:
    """{ノードid: (位置, タグ)} のノードを取り込み、ノードの段から流し直す。"""
    await ingest_records("osm_node", [
        point_record(node_id, lon, lat, tags) for node_id, ((lon, lat), tags) in nodes.items()], conn=conn)
    await derive_nodes_at_default_radius(conn)
    await derive_counts_at_default_tuning(conn)


async def _stop_counts(conn: asyncpg.Connection) -> dict[int, dict[str, float]]:
    """道ごとの、停止要因の集計キーごとの数（0は省く）。"""
    columns = {kind: poi_count_column(kind) for kind in sorted(POI_COUNT_KINDS)}
    rows = await conn.fetch(
        "SELECT osm_way_id, " + ", ".join(f"sum({c}) AS {c}" for c in columns.values())
        + " FROM edge_counts GROUP BY osm_way_id")
    return {r["osm_way_id"]: {kind: r[c] for kind, c in columns.items() if r[c]} for r in rows}


def _way_records():
    """足場の道（`WAYS`と道600）。"""
    lon, lat = zigzag_point(2)
    return [*(zigzag_way_record(*way) for way in WAYS),
            way_record(DEAD_END, [(lon, lat), (lon, lat - WAY_STEP)], [2, DEAD_END])]


@pytest_asyncio.fixture(loop_scope="module")
async def counts_conn(derive_conn):
    """テストごとに同じ生データから作り直す。どのテストも生データと派生の表を書き換えるため。"""
    await empty_ingested_tables(derive_conn)
    await ingest_records("osm_way", _way_records(), conn=derive_conn)
    await derive_topology.derive(derive_conn, road_classes=EMPTY_ROAD_CLASSES)
    await derive_counts_at_default_tuning(derive_conn)
    return derive_conn


async def test_a_crossing_near_a_signal_is_counted_as_a_signal(counts_conn):
    """近くに信号がある横断歩道は、横断歩道ではなく信号として数える。

    地図も同じ読み替えで信号の点を出す（`test_point_tiles.py`）。信号のノード9は道から北へ約10mで、
    どの区間にも乗らない。
    """
    lon, lat = zigzag_point(TIED_NODE)
    await _derive_with_nodes(counts_conn, {
        TIED_NODE: ((lon, lat), CROSSING), 9: ((lon, lat + 0.0001), {"highway": "traffic_signals"})})

    rows = await counts_conn.fetch(
        "SELECT DISTINCT m.poi_signal, m.poi_crossing FROM edge_counts m JOIN road_edges e"
        "  ON e.osm_way_id = m.osm_way_id AND e.segment_index = m.segment_index"
        " WHERE $1 IN (e.from_node_id, e.to_node_id)", TIED_NODE)
    assert [(r["poi_signal"] > 0, r["poi_crossing"]) for r in rows] == [(True, 0)]


async def test_a_barrier_at_a_junction_is_not_counted(counts_conn):
    """車止め・ゲート類の点は、道が端どうしで2本つながる点なら両方の区間で数え、道の分かれ目の点は数えない（数えると、枝の道の入口の
    門を本線で数える）。分かれ目は道路網の道で数え、道路網に入らない枝（ノード2の道600）が付くだけの点は分かれ目でない。分かれ目の
    ほかの停止要因は数える（`test_a_crossing_near_a_signal_is_counted_as_a_signal`）。"""
    await _derive_with_nodes(counts_conn, {
        5: (zigzag_point(5), {"barrier": "lift_gate"}),
        TIED_NODE: (zigzag_point(TIED_NODE), {"barrier": "bollard"}),
        2: (zigzag_point(2), {"barrier": "gate"}),
    })

    assert await _stop_counts(counts_conn) == {
        100: {"barrier": 0.5}, 400: {"barrier": 0.5}, 500: {"barrier": 1.0}, 200: {}, 300: {}}


async def test_a_barrier_where_a_pruned_branch_left_two_roads_is_counted(counts_conn):
    """分かれ目は区間を作る段が行き止まりの枝を刈った後の道路網で決める。道800（ノード5→80→81）の80→81は行き止まりとして刈られ、
    ノード80には道800と、道路網へつながる道810（80→4）の2本だけが残るので、80の門は両方の区間で数える。"""
    lon, lat = zigzag_point(5)
    gate, dead_end = (lon + WAY_STEP, lat + 2 * WAY_STEP), (lon + 2 * WAY_STEP, lat + 3 * WAY_STEP)
    await ingest_records("osm_way", [
        *_way_records(), way_record(800, [(lon, lat), gate, dead_end], [5, 80, 81]),
        way_record(810, [gate, zigzag_point(4)], [80, 4])], conn=counts_conn)
    await derive_topology.derive(counts_conn, road_classes=EMPTY_ROAD_CLASSES)
    await _derive_with_nodes(counts_conn, {80: (gate, {"barrier": "gate"})})

    counts = await _stop_counts(counts_conn)

    assert (counts[800], counts[810]) == ({"barrier": 0.5}, {"barrier": 0.5})


async def test_segments_carry_every_kind_of_barrier_on_them_away_from_junctions(counts_conn):
    """区間の上の柵等の点の種類（止まる回数に数えない縁石も、点の値に並べた種類も）を全部、区間が持つ（道の区分の条件が種類で
    読む）。道が端どうしで2本つながる点の柵は両方の区間に付き、道の分かれ目の柵と、道の形の上にあっても道を構成しない点（橋の下等）は
    付かない（付けると、枝の道の入口の門や橋の下の柵で本線を避ける）。点の無い区間は値を持たない。"""
    await _derive_with_nodes(counts_conn, {
        2: (zigzag_point(2), {"barrier": "kerb"}),
        0: (zigzag_point(0), {"barrier": "Gate; bollard"}),
        5: (zigzag_point(5), {"barrier": "lift_gate"}),
        TIED_NODE: (zigzag_point(TIED_NODE), {"barrier": "wall"}),
        9: (BESIDE_WAY, {"barrier": "wall"}),
    })

    rows = await counts_conn.fetch("SELECT osm_way_id, barrier FROM edge_counts")
    column = CategoricalColumn.encode(r["barrier"] for r in rows)
    assert {r["osm_way_id"]: column.value_at(i) for i, r in enumerate(rows)} == {
        500: "bollard;gate;kerb", 100: "lift_gate", 400: "lift_gate", 200: None, 300: None}


async def test_dismount_points_are_kept_with_their_place_on_the_segment(counts_conn, road_graph_engine):
    """降りる点は、乗る区間ごとに、道の形の始まりからの割合で残る。端どうしをつなぐ点は両方の区間に乗る。道の分かれ目の点は、門なら
    （枝の道の入口の門で本線を止めないよう）乗せず、エレベーターなら（どの道から来ても乗るので）全部の区間に乗せる。"""
    await _derive_with_nodes(counts_conn, {
        2: (zigzag_point(2), {"barrier": "Cycle_barrier"}),
        5: (zigzag_point(5), {"barrier": "gate", "locked": "yes", "access": "no"}),
        4: (zigzag_point(4), {"barrier": "gate", "locked": "yes"}),
        TIED_NODE: (zigzag_point(TIED_NODE), {"highway": "elevator"}),
        0: (zigzag_point(0), {"barrier": "bollard"}),
    })

    async with AsyncSession(road_graph_engine) as session:
        points = await RoadGraphRepository(session).get_dismount_points()
    mid = LineString([zigzag_point(n) for n in (4, 2, 0, 1)]).project(Point(zigzag_point(2)), normalized=True)
    assert [(kind, list(DISMOUNT_POINTS)[code], share) for kind, code, share in zip(
        points["dismount_key"].tolist(), points["dismount_kind"].tolist(), points["dismount_position"].tolist())] == [
        (edge_key(way, 0), kind, pytest.approx(share)) for way, kind, share in (
            (100, "closed", 0.0), (100, "locked", 0.0), (100, "elevator", 1.0), (200, "elevator", 0.0), (300, "elevator", 1.0),
            (400, "closed", 1.0), (400, "locked", 1.0), (500, "cycle_barrier", mid))]


@pytest.mark.parametrize("position", [_north_of_way(5.0), BESIDE_WAY])
async def test_a_stop_point_on_no_segment_is_not_counted(counts_conn, position):
    """どの区間にも乗らない停止要因の点（取り込んでいない道の上の点・道の形の上にあっても道を構成しない点）は、すぐ隣や真上の道にも
    数えない。数えるものの無い区間も0の行を持つ（行が無いと、その区間は材料の欠損に数えられ、地図では値の無い道に塗られる。どの道も
    区間は1本）。"""
    await _derive_with_nodes(counts_conn, {9: (position, CROSSING)})

    assert await _stop_counts(counts_conn) == {100: {}, 200: {}, 300: {}, 400: {}, 500: {}}

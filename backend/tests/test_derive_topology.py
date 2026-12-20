"""道路網の形の導出（`batch/derive_topology.py`）が、意図した形の派生を作ること。

見るのは、道路網に入れる道（車道に付く区分の道と行き止まりの枝を外す）・切る位置（道路網に入れない道は区間にならず、切る位置も
作らない）・閉じた区間の切り直し・頂点とその位置・頂点に集まる道の本数・区間の形と、長さと方位の測り方。
長さと方位は、緯線に沿って東へ延びる道（`PARALLEL_WAY`）の、座標から手で出せる値と比べる。

ここで見ないもの:
- 区分の条件の当て方と、車道に付く区分の条件が道のタグのほかを読むと断ること → `test_road_classes.py`
- 区間の端点がノードの行を持つこと——`road_edges`の端点の外部キー（`derived_models.py`）が断る
- 表へ入れられない区間（方位が無い・長さ0）を落とすこと——ここの道はどれも長さと方位を持ち、
  落とす分岐を通さない
- 本数を読む段（交差点の数・交通規制）と道路網の配列 → それぞれの段のテストと`test_derive_stages.py`
"""

import math

import pytest
import pytest_asyncio

from app.batch import derive_topology
from tests.road_class_fixture import classification, fact_is, road_classes
from tests.source_ingest import WAY_ORIGIN, WAY_STEP, ingest_records, way_record

# moduleスコープのroad_graph_engine（conftest.py）の上のDBを使うため、.claude/rules/testing-backend.mdのパターン2どおり
# loop_scope="module"が必須。
pytestmark = pytest.mark.asyncio(loop_scope="module")

#: 座標そのものに意味は無く、測地線長が0にならない間隔であればよい。
BASE_LON, BASE_LAT = WAY_ORIGIN

#: (wayのid, 参照ノードid列, 種別)。種別の無い道は自転車道。
#: - 道100・200・300・900が輪をつくる。道100の頭（ノード1〜3）は行き止まりの枝で、道100はノード3から先だけが残る。
#: - 道200の中ほどのノード5に、二股の行き止まりの枝（道600・610。ノード9で分かれる）が付く。枝を外すと、ノード5は道200しか
#:   通らないので切らない。
#: - 道300の中ほどのノード7を、道路網に入れない道（面で描いた広場の外周、道500）が通る。
#: - 道700は、輪のノード3と4をつなぐ歩道（車道に付く区分に当たりうる道）。
#: - 道400と410が三角の輪をつくる（道400は`PARALLEL_WAY`）。道800はひとりで閉じた輪。
WAYS: tuple[tuple[int, list[int], str], ...] = (
    (100, [1, 2, 3, 4], "cycleway"),
    (200, [3, 5, 6], "cycleway"),
    (300, [6, 7, 4], "cycleway"),
    (900, [3, 14, 6], "cycleway"),
    (600, [5, 9, 13], "cycleway"),
    (610, [9, 11], "cycleway"),
    (700, [3, 12, 4], "footway"),
    (410, [21, 22, 20], "cycleway"),
    (800, [30, 31, 32, 30], "cycleway"),
)
#: 道300の中ほどのノード7を通る、道路網に入れない道（面で描いた広場の外周）。
AREA = (500, [7, 8])

#: 歩道を車道に付く区分にする道の区分。
ATTACHED = road_classes({"kind": classification({"walk": [fact_is("highway", "footway")]})},
                        attached_classes={"kind": ["walk"]})

#: 緯線に沿って東へ延びる1区間の道（wayのid, 始点・終点のノードid, 緯度, 始点の経度, 経度の差）。
#: 2点が同じ緯度にあり、長さと方位を楕円体の式から手で出せる。道410と輪をつくり、ほかの道と離すため緯度をずらす。
PARALLEL_WAY = (400, [20, 21], 35.60, BASE_LON, 0.01)

#: WGS84の長半径（m）と扁平率。
WGS84_A, WGS84_F = 6378137.0, 1 / 298.257223563


def _point(node_id: int) -> tuple[float, float]:
    """ノードidから座標を作る。同じノードはどの道でも同じ位置で、閉じる道の終端は始点と同じ位置へ戻る。"""
    _, (start, end), lat, lon, d_lon = PARALLEL_WAY
    if node_id in (start, end):
        return (lon + (d_lon if node_id == end else 0.0), lat)
    if node_id == 22:
        return (lon + d_lon / 2, lat + d_lon / 2)
    return (BASE_LON + WAY_STEP * node_id, BASE_LAT + WAY_STEP * (node_id % 3))


@pytest_asyncio.fixture(scope="module", loop_scope="module")
async def topology_conn(derive_conn):
    """道を取り込み、歩道を車道に付く区分にして区間まで作った状態。"""
    parallel_id, parallel_nodes, *_ = PARALLEL_WAY
    await ingest_records("osm_way", [
        *(way_record(way_id, [_point(n) for n in node_ids], node_ids, {"highway": highway})
          for way_id, node_ids, highway in WAYS),
        way_record(parallel_id, [_point(n) for n in parallel_nodes], parallel_nodes),
        way_record(AREA[0], [_point(n) for n in AREA[1]], AREA[1], {"highway": "footway", "area": "yes"}),
    ], conn=derive_conn)
    await derive_topology.derive(derive_conn, road_classes=ATTACHED)
    return derive_conn


#: 歩道を車道に付く区分にしたときの区間 (way, 番号, 始点, 終点)。
EDGES = [(100, 0, 3, 4), (200, 0, 3, 6), (300, 0, 6, 4), (400, 0, 20, 21), (410, 0, 21, 20),
         (800, 0, 30, 31), (800, 1, 31, 30), (900, 0, 3, 6)]
#: そのときの頂点ごとの本数。
BRANCHES = {3: 3, 4: 2, 6: 3, 20: 2, 21: 2, 30: 2, 31: 2}


@pytest.mark.parametrize(
    ("definitions", "edges", "branches"),
    [
        # 車道に付く区分に当たる歩道は区間にならず、本数にも数えない。
        (ATTACHED, EDGES, BRANCHES),
        # 車道に付く区分が無ければ、歩道も輪の道として区間になる。
        (road_classes({}), sorted([*EDGES, (700, 0, 3, 4)]), {**BRANCHES, 3: 4, 4: 3}),
    ],
)
async def test_the_network_keeps_the_loops_without_attached_ways_and_dead_end_branches(topology_conn, definitions, edges, branches):
    """道路網に入れるのは、車道に付く区分に当たらない道のうち、行き止まりの枝（端が1つの頂点を繰り返し外して消える区間）を除く
    部分。切る位置は、外したあとに2本以上の道が通るノードで、枝が取り付いていたノード5・広場の外周だけが通るノード7では切らない。
    頂点ごとの本数は、頂点を端に持つ区間の端の数。"""
    await derive_topology.derive(topology_conn, road_classes=definitions)
    try:
        rows = await topology_conn.fetch(
            "SELECT osm_way_id, segment_index, from_node_id, to_node_id FROM road_edges ORDER BY 1, 2")
        counts = await topology_conn.fetch("SELECT osm_node_id, branch_count FROM road_nodes")
    finally:
        await derive_topology.derive(topology_conn, road_classes=ATTACHED)

    assert [tuple(r) for r in rows] == edges
    assert {r["osm_node_id"]: r["branch_count"] for r in counts} == branches


async def test_the_nodes_are_the_segment_ends_at_their_positions(topology_conn):
    """頂点は区間の端点で、閉じた道の切り直しで生まれた端点（31）も入る。区間の端にならないノード（外した枝の5・9、
    形の途中の7・14・22・32）は頂点にならない。ここはノードの生データを取り込まない——取込範囲の外の端点も、道の形から
    位置を持ち、道路網から抜けない。"""
    rows = await topology_conn.fetch("SELECT osm_node_id, ST_X(geom) AS lon, ST_Y(geom) AS lat FROM road_nodes")
    assert {r["osm_node_id"]: (r["lon"], r["lat"]) for r in rows} == {n: _point(n) for n in BRANCHES}


async def _parallel_edge(conn):
    return await conn.fetchrow(
        "SELECT distance_m, bearing_deg FROM road_edges WHERE osm_way_id = $1", PARALLEL_WAY[0])


async def test_distance_is_the_geodesic_length_of_the_geometry(topology_conn):
    """長さは形状から導ける値そのもの。測地線（楕円体）で測り、丸めない。

    丸めないのは、4.8 cmの区間が0へ落ちないようにするため。球で近似しないのは、
    費用が変わらないのに近似になるため。期待値は緯線の弧長（卯酉線の曲率半径×cos緯度×経度の差）で、
    1 kmに満たない区間では測地線長との差が1 mmに届かない。球で測ると2 mずれる。
    """
    _, _, lat, _, d_lon = PARALLEL_WAY
    sin_lat = math.sin(math.radians(lat))
    prime_vertical_radius = WGS84_A / math.sqrt(1 - WGS84_F * (2 - WGS84_F) * sin_lat**2)
    expected = prime_vertical_radius * math.cos(math.radians(lat)) * math.radians(d_lon)

    assert (await _parallel_edge(topology_conn))["distance_m"] == pytest.approx(expected, abs=0.01)


async def test_the_bearing_is_measured_from_the_shape_start_to_its_end(topology_conn):
    """順方向の方位は、始点から終点を見た測地線の向き。

    同じ緯度の2点を結ぶ測地線は極の側へ膨らむので、始点では真東より北へ傾く（傾きは atan(sin緯度×tan(経度の差/2))）。
    経度緯度を平面として測ると傾きが0になる。
    """
    _, _, lat, _, d_lon = PARALLEL_WAY
    tilt = math.degrees(math.atan(math.sin(math.radians(lat)) * math.tan(math.radians(d_lon / 2))))

    assert (await _parallel_edge(topology_conn))["bearing_deg"] == pytest.approx(90 - tilt, abs=1e-4)


async def test_geometry_follows_the_shape_between_the_cut_points(topology_conn):
    """区間の形状は、切った位置の間の頂点をそのまま並べたもの。道の範囲を縮めた区間（道100の残り）も、残った範囲の頂点から作る。"""
    rows = await topology_conn.fetch(
        "SELECT osm_way_id, ST_NumPoints(geom) AS n, ST_X(ST_StartPoint(geom)) AS lon, ST_Y(ST_StartPoint(geom)) AS lat"
        " FROM road_edges WHERE osm_way_id IN (100, 200) AND segment_index = 0 ORDER BY osm_way_id")
    # 道100はノード3・4の2頂点。道200はノード3・5・6の3頂点（外した枝が付いていたノード5は切らないが形状には残る）。
    # どちらもノード3から始まる。
    assert [(r["osm_way_id"], r["n"], (r["lon"], r["lat"])) for r in rows] == [
        (100, 2, pytest.approx(_point(3))), (200, 3, pytest.approx(_point(3)))]

"""歩行者用の道の層のタイル（`infrastructure/footpath_tile_sql.py: FOOTPATH_TILE_MVT_SQL`）が焼く中身。

SQL を読み出しの口（`RoadGraphRepository.get_tile_mvt`）で流し、タイルに出る道の種類を見る。道は取込の入口
（`tests/source_ingest.py: ingest_records`）から入れ、道路網の道（表`road_ways`）は道路網の段（`derive_topology`）を本物のまま流して作る。

ここで見ないもの:
- 取り込んだ範囲の判定そのもの（どのrunの範囲か・範囲の境目） → `test_ingested_area.py`
- 道路網に入れる道の選び方（行き止まりの枝・車道に付く区分） → `test_derive_topology.py`
- 配信（キャッシュ・空タイル・ズームの下限・DB障害） → `test_region_service.py`・`test_region_routes.py`
"""

from collections import Counter

import mapbox_vector_tile
import pytest
import pytest_asyncio

from app.batch import derive_topology
from app.domain.footpaths import FOOTPATH_KIND_PROPERTY, FootpathKind
from app.domain.region import BoundingBox, tile_bounds_lonlat, tiles_covering_bbox
from app.infrastructure.footpath_tile_sql import FOOTPATH_TILE_MVT_SQL
from app.infrastructure.road_graph_repository import RoadGraphRepository
from app.infrastructure.vector_tile import FOOTPATH_LAYER_NAME
from tests.conftest import raw_connection
from tests.road_class_fixture import road_classes
from tests.source_ingest import ingest_records, way_record

pytestmark = pytest.mark.asyncio(loop_scope="module")

Z = 16
[(X, Y)] = tiles_covering_bbox(
    BoundingBox(min_latitude=35.6501, min_longitude=139.7001, max_latitude=35.6502, max_longitude=139.7002), Z)
TILE = tile_bounds_lonlat(Z, X, Y)
#: 取り込みの範囲（(min_lat, min_lon, max_lat, max_lon)）。タイルを含む。
COVERING = (35.6, 139.6, 35.7, 139.8)
#: 取り込みの範囲の外のタイル。
[OUTSIDE] = tiles_covering_bbox(
    BoundingBox(min_latitude=34.6501, min_longitude=135.5001, max_latitude=34.6502, max_longitude=135.5002), Z)

#: (wayのid, タグ, 期待する道の種類（載せないならNone）)。道はどれも離して置き、つながらない。
WAYS: tuple[tuple[int, dict[str, str], FootpathKind | None], ...] = (
    (1, {"highway": "steps"}, FootpathKind.STEPS),
    # 橋の上の階段は、押して上り下りする所として階段に描く。
    (2, {"highway": "steps", "bridge": "yes"}, FootpathKind.STEPS),
    (3, {"highway": "footway", "bridge": "yes"}, FootpathKind.BRIDGE),
    (4, {"highway": "footway", "tunnel": "yes"}, FootpathKind.TUNNEL),
    (5, {"highway": "path"}, FootpathKind.PATH),
    (6, {"highway": "pedestrian"}, FootpathKind.PATH),
    # 敷地の中の道・駐車場の通路は載せない。
    (7, {"highway": "service"}, None),
    # 道が水面・地面から浮く橋の値は、OSM wiki の Key:bridge の意味のとおり橋に描く。
    (8, {"highway": "footway", "bridge": "movable"}, FootpathKind.BRIDGE),
    (9, {"highway": "footway", "bridge": "trestle"}, FootpathKind.BRIDGE),
    (13, {"highway": "footway", "bridge": "aqueduct"}, FootpathKind.BRIDGE),
    (14, {"highway": "footway", "bridge": "suspension_bridge"}, FootpathKind.BRIDGE),
    # 水面すれすれの沈下橋は、道が地表を通るので橋に描かない。
    (15, {"highway": "footway", "bridge": "low_water_crossing"}, FootpathKind.PATH),
)
#: 輪をつくる自転車道と歩道。歩道は道路網の道（`road_ways`）に入るので、地図の道の線が描き、この層には載せない。
NETWORK_LOOP: tuple[tuple[int, list[int], str], ...] = ((100, [101, 102, 103], "cycleway"), (200, [103, 104, 101], "footway"))


def _point(row: int, column: int) -> tuple[float, float]:
    """タイルの中の点。行ごとに緯度をずらし、行の中で経度を進める。"""
    width = TILE.max_longitude - TILE.min_longitude
    height = TILE.max_latitude - TILE.min_latitude
    return (TILE.min_longitude + width * (0.1 + 0.2 * column), TILE.min_latitude + height * (0.05 + 0.05 * row))


#: 輪のノードの位置（行, 列）。
LOOP_POINTS = {101: (10, 0), 102: (10, 2), 103: (12, 2), 104: (12, 0)}


@pytest_asyncio.fixture(loop_scope="module")
async def footpaths(road_graph_session):
    """道を取り込み、道路網の段を流した状態（行はテストごとに`road_graph_session`の後片付けが消す）。"""
    await ingest_records("osm_way", [
        *(way_record(way_id, [_point(way_id, 0), _point(way_id, 1)], [way_id * 10, way_id * 10 + 1], tags)
          for way_id, tags, _ in WAYS),
        *(way_record(way_id, [_point(*LOOP_POINTS[n]) for n in node_ids], node_ids, {"highway": highway})
          for way_id, node_ids, highway in NETWORK_LOOP),
    ], bbox=COVERING)
    async with raw_connection() as conn:
        await derive_topology.derive(conn, road_classes=road_classes({}))
        assert await conn.fetchval("SELECT count(*) FROM road_ways WHERE osm_way_id = $1", NETWORK_LOOP[1][0]) == 1


async def _tile(repository: RoadGraphRepository, x: int, y: int) -> bytes | None:
    return await repository.get_tile_mvt(FOOTPATH_TILE_MVT_SQL, FOOTPATH_LAYER_NAME, Z, x, y, tile_bounds_lonlat(Z, x, y))


async def test_the_tile_draws_each_walking_way_with_its_kind_and_leaves_out_network_and_service_ways(
        footpaths, road_graph_repository):
    """歩道橋・地下道・階段を見分けて描き、道路網の道と敷地の通路は描かない（描くと、自転車で走れる道が押し歩きに見える）。"""
    tile = await _tile(road_graph_repository, X, Y)

    assert tile
    features = mapbox_vector_tile.decode(tile)[FOOTPATH_LAYER_NAME]["features"]
    assert Counter(f["properties"][FOOTPATH_KIND_PROPERTY] for f in features) == Counter(
        kind for _, _, kind in WAYS if kind is not None)


async def test_a_tile_outside_the_imported_roads_is_not_baked(footpaths, road_graph_repository):
    """道を取り込んでいない所は、範囲の外として空タイルへ回る（無いと誤読させない）。"""
    assert await _tile(road_graph_repository, *OUTSIDE) is None

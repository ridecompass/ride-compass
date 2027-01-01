"""施設の敷地の中の外す区間（`batch/derive_premises.py`が書く`edge_premises`）が、道路網の材料（敷地の中か）になる
ことと、区間ごとに敷地を1つ持つこと。

生データを取込の入口から入れ、派生の作り直し（`batch/derive_cli.py: run`）を本物のまま通して、作り直しが置いた道路網の配列と表で見る。
道路網の置き場はテストごとの一時ディレクトリ（`backend/tests/conftest.py: road_network_root`）。

ここで見ないもの:
- どの面を敷地として採るか・面を PBF から組むこと → `test_premises.py`・`test_osm_pbf.py`
- 段の宣言（読むソース・書く表） → `test_derive_stages.py`
- 敷地の中の道をルートが通らないこと → `test_route_generation_behavior.py`
"""

import shapely
from shapely.geometry import box
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.batch import derive_cli
from app.batch.ingest import SourceRecord
from app.domain.material_catalog import PREMISES
from app.domain.road_network import edge_facts
from app.infrastructure import road_network_store
from tests.conftest import on_test_db, postgis_database_url, raw_connection
from tests.source_ingest import ingest_records, point_record, way_record

ORIGIN = (139.70, 35.68)
#: 格子の間隔（度。約100m）。
STEP = 0.001

#: ノード → 格子の (東, 北) の目。
_CELLS = {1: (0, 0), 2: (1, 0), 3: (2, 0), 4: (2, 1), 5: (1, 1), 6: (0, 1)}
#: 道100〜600が輪をつくり、道700が輪の弦になる（区間を作る段は行き止まりの枝を道路網に入れない）。
_WAYS = {100: [1, 2], 200: [2, 3], 300: [3, 4], 400: [4, 5], 500: [5, 6], 600: [6, 1], 700: [2, 5]}
#: 構内の歩道でない道のタグ: 自転車で通れると書かれた歩道・公道。
_TAGS = {500: {"highway": "footway", "bicycle": "yes"}, 600: {"highway": "residential"}}


def _point(east: float, north: float) -> tuple[float, float]:
    return (ORIGIN[0] + STEP * east, ORIGIN[1] + STEP * north)


def _area(west: float, south: float, east: float, north: float) -> bytes:
    return shapely.to_wkb(box(*_point(west, south), *_point(east, north)))


#: 敷地 → (タグ, 面)。南の工場は道100を全部と、道200の3割・道600と700の6割を囲み、その中に道100の6割を囲む競馬場（運動施設とも書かれている）と、道700の6割を
#: 囲む運動公園がある。北の有料の公園は道400と500を全部と、道300の3割を囲み、その中に道400の7割を囲む学校がある。
_PREMISES = {
    "way/1": ({"landuse": "industrial"}, _area(-0.5, -0.5, 1.3, 0.6)),
    "way/2": ({"leisure": "sports_centre", "amenity": "gambling"}, _area(-0.2, -0.2, 0.6, 0.2)),
    "way/3": ({"leisure": "sports_centre"}, _area(0.7, -0.2, 1.3, 0.6)),
    "way/4": ({"leisure": "park", "fee": "yes"}, _area(-0.5, 0.7, 2.5, 1.5)),
    "relation/5": ({"amenity": "school"}, _area(1.3, 0.7, 2.5, 1.5)),
}


async def _derive() -> None:
    async with raw_connection() as conn:
        await ingest_records("osm_node", [point_record(n, *_point(*cell)) for n, cell in _CELLS.items()], conn=conn)
        await ingest_records("osm_way", [
            way_record(way_id, [_point(*_CELLS[n]) for n in node_ids], node_ids,
                       _TAGS.get(way_id, {"highway": "footway"}))
            for way_id, node_ids in _WAYS.items()], conn=conn)
        await ingest_records("osm_premises", [
            SourceRecord(natural_key=key, geom_wkb=area, attrs=tags)
            for key, (tags, area) in _PREMISES.items()], conn=conn)
    assert await derive_cli.run(postgis_database_url()) == 0


@on_test_db
async def test_an_edge_mostly_inside_premises_is_closed_by_the_paid_or_smallest_one_unless_it_is_a_through_road(
        road_graph_engine, road_network_root):
    """線の半分より長く敷地の内側にある区間が、敷地の中の材料を持つ。公道と、自転車で通れると書かれた道は持たない。いくつもの敷地に
    入る区間は、有料の敷地、無ければ一番小さい敷地で決まり、それが通り抜けられる敷地なら持たない。"""
    await _derive()
    await road_network_store.ensure_current(async_sessionmaker(road_graph_engine))
    network = road_network_store.current()

    inside = edge_facts(network)[PREMISES]
    assert {int(way): bool(inside[row] == 1.0) for row, way in enumerate(network.edge_way_id)} == {
        100: True, 200: False, 300: False, 400: True, 500: False, 600: False, 700: False}
    async with raw_connection() as conn:
        rows = await conn.fetch("SELECT osm_way_id, premises_key FROM edge_premises")
    assert {row["osm_way_id"]: row["premises_key"] for row in rows} == {100: "way/2", 400: "way/4"}

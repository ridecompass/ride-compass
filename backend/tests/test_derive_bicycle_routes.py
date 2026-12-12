"""道が入っている自転車ルートの関係（`batch/derive_bicycle_routes.py`が書く`way_bicycle_routes`）が、道路網の材料
（入っているか・種類）になって道の区分の条件が事実として読めることと、道ごとに関係ごとの名前を引けること。

生データを取込の入口から入れ、派生の作り直し（`batch/derive_cli.py: run`）を本物のまま通して、作り直しが置いた道路網の配列と表で見る。
道路網の置き場はテストごとの一時ディレクトリ（`backend/tests/conftest.py: road_network_root`）。

ここで見ないもの:
- 関係を PBF から読むこと → `test_osm_pbf.py`
- 段の宣言（読むソース・書く表） → `test_derive_stages.py`
- 区分の列を条件から作る式そのもの → `test_road_classes.py`
"""

import shapely
from shapely.geometry import Point
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.batch import derive_cli
from app.batch.ingest import SourceRecord
from app.batch.source_adapters.osm_pbf import relation_payload
from app.domain.road_classes import class_material_id
from app.domain.road_network import edge_facts, road_class_columns
from app.infrastructure import road_network_store
from tests.conftest import on_test_db, postgis_database_url, raw_connection
from tests.road_class_fixture import classification, fact_is, road_classes
from tests.source_ingest import ingest_records, point_record, way_record, zigzag_point

#: ノード → (経度, 緯度)。
_NODES = {n: zigzag_point(n) for n in (1, 2, 3, 4)}

#: 道100〜400が輪をつくる（区間を作る段は行き止まりの枝を道路網に入れない）。
_WAYS = {100: [1, 2], 200: [2, 3], 300: [3, 4], 400: [4, 1]}

ARAKAWA = "荒川サイクリングロード（右岸）"
PACIFIC = "太平洋岸自転車道"
FOREST = "林のコース"

#: 関係 → (メンバーの道（役割, 道）, タグ)。道100は地元のルートだけ、道200は地元・国・種類の無いルート、道300は種類の無い
#: ルートだけに入り、道400はどれにも入らない。道999は道路網に無い。同じ道が往復の役割で2回並ぶこともある。種類の綴りは
#: 大文字のことも、名前の無い関係もある。
_RELATIONS = {
    9001: ([("forward", 100), ("backward", 100), ("", 200), ("", 999)],
           {"type": "route", "route": "bicycle", "network": "lcn", "name": ARAKAWA}),
    9002: ([("", 200)], {"type": "route", "route": "bicycle", "network": "NCN", "name": PACIFIC}),
    9003: ([("", 200), ("", 300)], {"type": "route", "route": "mtb", "name": FOREST}),
    9004: ([("", 300)], {"type": "route", "route": "mtb"}),
}


async def _derive() -> None:
    async with raw_connection() as conn:
        await ingest_records("osm_node", [point_record(n, *_NODES[n]) for n in _NODES], conn=conn)
        await ingest_records("osm_way", [
            way_record(way_id, [_NODES[n] for n in node_ids], node_ids, {"highway": "residential"})
            for way_id, node_ids in _WAYS.items()], conn=conn)
        await ingest_records("osm_bicycle_route", [
            SourceRecord(natural_key=str(relation_id), geom_wkb=shapely.to_wkb(Point(_NODES[1])), attrs=tags,
                         payload=relation_payload([("w", role, way) for role, way in members]))
            for relation_id, (members, tags) in _RELATIONS.items()], conn=conn)
    assert await derive_cli.run(postgis_database_url()) == 0


@on_test_db
async def test_each_way_carries_its_widest_network_and_the_name_of_each_route_and_a_road_class_reads_them(
        road_graph_engine, road_network_root):
    """道ごとに、入っているか・一番広い種類（小文字にそろえる）が材料になる。種類の無いルートにだけ入る道も「入っている」で、
    どのルートにも入らない道は値を持たない。管理DBの道の区分「自転車ルート」が、入っているかの事実で道を選べる。名前は関係ごとに
    関係の id と同じ並びで引ける。"""
    await _derive()
    await road_network_store.ensure_current(async_sessionmaker(road_graph_engine))
    network = road_network_store.current()

    facts = edge_facts(network)
    classes, _ = road_class_columns(network, road_classes({
        "kind": classification({"route": [fact_is("bicycle_route", "true")]})}))
    by_way = {
        int(way): (bool(facts["bicycle_route"][row] == 1.0), facts["bicycle_route_network"].value_at(row),
                   classes[class_material_id("kind")].value_at(row))
        for row, way in enumerate(network.edge_way_id)}
    assert by_way == {
        100: (True, "lcn", "route"),
        200: (True, "ncn", "route"),
        300: (True, None, "route"),
        400: (False, None, None),
    }
    async with raw_connection() as conn:
        rows = await conn.fetch("SELECT osm_way_id, route_relation_ids, route_names FROM way_bicycle_routes")
    assert {row["osm_way_id"]: (row["route_relation_ids"], row["route_names"]) for row in rows} == {
        100: ([9001], [ARAKAWA]),
        200: ([9001, 9002, 9003], [ARAKAWA, PACIFIC, FOREST]),
        300: ([9003, 9004], [FOREST, None]),
    }

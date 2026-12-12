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
_NODES = {n: zigzag_point(n) for n in (1, 2, 3, 4, 5, 6)}

#: 道100〜400が輪をつくり、道500・600と、700・800のつながりと、900・901のつながりが輪の弦になる（区間を作る段は行き止まりの
#: 枝を道路網に入れない）。
_WAYS = {100: [1, 2], 200: [2, 3], 300: [3, 4], 400: [4, 1], 500: [1, 3], 600: [2, 4], 700: [1, 5], 800: [5, 3],
         900: [1, 6], 901: [6, 3]}

ARAKAWA = "荒川サイクリングロード（右岸）"
PACIFIC = "太平洋岸自転車道"
FOREST = "林のコース"
SAGAMI = "相模川サイクリングロード（左岸）"
PLANNED = "計画中のルート"
SECTION = "相模川サイクリングロード（左岸）の区間"

#: 関係 → (メンバー（種類, 役割, id）, タグ)。道100は地元のルートだけ（往復の役割で2回並ぶ）、道200は地元と国のルート（種類の
#: 綴りは大文字）、道300は MTB・種類も名前も無い今ある自転車ルート・計画中（state と、route が別の値の接頭辞の2通り）のルートに
#: 入る。国をまたぐ種類の superroute 9005 の子は次のとおり: タグの無い子（親をメンバーに持ち返して輪になる）の道400は親の
#: ルートに入る。計画中の区間のルート9009の道500と、その下の迂回（state=alternate）の子の道900は、区間の計画中のルートにだけ
#: 入る。自転車でないルートの子と、ルートの形でない子（multipolygon）が束ねる道600は入らない。state だけを持つ計画中の子の
#: 道700は親の乗り物で計画中になる。道901は、親から直にと、計画中の子の下からの2つの道筋で届く。国の種類の区間のルートの道800は
#: 区間と親に入り、広い親の種類を持つ。道999は道路網に無い。
_RELATIONS = {
    9001: ([("w", "forward", 100), ("w", "backward", 100), ("w", "", 200), ("w", "", 999)],
           {"type": "route", "route": "bicycle", "network": "lcn", "name": ARAKAWA}),
    9002: ([("w", "", 200)], {"type": "route", "route": "bicycle", "network": "NCN", "name": PACIFIC}),
    9003: ([("w", "", 300)], {"type": "route", "route": "mtb", "network": "rcn", "name": FOREST}),
    9004: ([("w", "", 300)], {"type": "route", "route": "bicycle"}),
    9005: ([("r", "", 9006), ("r", "", 9009), ("r", "", 9010), ("r", "", 9011), ("r", "", 9012), ("r", "", 9013),
            ("r", "", 9017)],
           {"type": "superroute", "route": "bicycle", "network": "icn", "name": SAGAMI}),
    9006: ([("w", "", 400), ("r", "", 9005)], {}),
    9007: ([("w", "", 300)], {"type": "route", "route": "bicycle", "state": "proposed", "name": PLANNED}),
    9008: ([("w", "", 300)], {"type": "route", "route": "hiking", "proposed:route": "bicycle", "network": "ncn"}),
    9009: ([("w", "", 500), ("r", "", 9016)], {"type": "route", "route": "bicycle", "state": "proposed"}),
    9010: ([("w", "", 600)], {"type": "route", "route": "road"}),
    9011: ([("w", "", 700), ("r", "", 9017)], {"state": "proposed"}),
    9012: ([("w", "", 600)], {"type": "multipolygon"}),
    9013: ([("w", "", 800)], {"type": "route", "route": "bicycle", "network": "ncn", "name": SECTION}),
    9016: ([("w", "", 900)], {"state": "alternate"}),
    9017: ([("w", "", 901)], {}),
}


async def _derive() -> None:
    async with raw_connection() as conn:
        await ingest_records("osm_node", [point_record(n, *_NODES[n]) for n in _NODES], conn=conn)
        await ingest_records("osm_way", [
            way_record(way_id, [_NODES[n] for n in node_ids], node_ids, {"highway": "residential"})
            for way_id, node_ids in _WAYS.items()], conn=conn)
        await ingest_records("osm_bicycle_route", [
            SourceRecord(natural_key=str(relation_id), geom_wkb=shapely.to_wkb(Point(_NODES[1])), attrs=tags,
                         payload=relation_payload(members))
            for relation_id, (members, tags) in _RELATIONS.items()], conn=conn)
    assert await derive_cli.run(postgis_database_url()) == 0


@on_test_db
async def test_each_way_carries_the_kinds_of_routes_it_is_in_and_the_name_of_each_route_and_a_road_class_reads_them(
        road_graph_engine, road_network_root):
    """道ごとに、今ある自転車ルート・今ある MTB のルート・計画中のルートに入るかと、今ある自転車ルートの一番広い種類（小文字に
    そろえる）が材料になる。ルートの一部の入れ子の子の道は親のルートに入り（輪になった関係でも止まる。state だけを持つ子は
    道筋のどこかが計画中なら計画中）、ルートの形でない子の道は入らない。区間のルートの道は親の性質を受け継がず、親の id・名前を
    持ち、種類は区間と親のうち広い方になる。種類の無いルートにだけ入る道も「入っている」で、
    どのルートにも入らない道は値を持たない。管理DBの道の区分「自転車ルート」が、入っているかの事実で道を選べる。名前は関係ごとに
    関係の id と同じ並びで引ける。"""
    await _derive()
    await road_network_store.ensure_current(async_sessionmaker(road_graph_engine))
    network = road_network_store.current()

    facts = edge_facts(network)
    classes, _ = road_class_columns(network, road_classes({
        "kind": classification({"route": [fact_is("bicycle_route", "true")]})}))
    by_way = {
        int(way): (*(bool(facts[material][row] == 1.0) for material in ("bicycle_route", "mtb_route", "proposed_bicycle_route")),
                   facts["bicycle_route_network"].value_at(row), classes[class_material_id("kind")].value_at(row))
        for row, way in enumerate(network.edge_way_id)}
    assert by_way == {
        100: (True, False, False, "lcn", "route"),
        200: (True, False, False, "ncn", "route"),
        300: (True, True, True, None, "route"),
        400: (True, False, False, "icn", "route"),
        500: (False, False, True, None, None),
        600: (False, False, False, None, None),
        700: (False, False, True, None, None),
        800: (True, False, False, "icn", "route"),
        900: (False, False, True, None, None),
        901: (False, False, True, None, None),
    }
    async with raw_connection() as conn:
        rows = await conn.fetch("SELECT osm_way_id, route_relation_ids, route_names FROM way_bicycle_routes")
    assert {row["osm_way_id"]: (row["route_relation_ids"], row["route_names"]) for row in rows} == {
        100: ([9001], [ARAKAWA]),
        200: ([9001, 9002], [ARAKAWA, PACIFIC]),
        300: ([9003, 9004, 9007, 9008], [FOREST, None, PLANNED, None]),
        400: ([9005], [SAGAMI]),
        500: ([9005, 9009], [SAGAMI, None]),
        700: ([9005], [SAGAMI]),
        800: ([9005, 9013], [SAGAMI, SECTION]),
        900: ([9005, 9009], [SAGAMI, None]),
        901: ([9005], [SAGAMI]),
    }

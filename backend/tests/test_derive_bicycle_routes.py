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
#: 枝を道路網に入れない）。道999は道路網に無い。
_WAYS = {100: [1, 2], 200: [2, 3], 300: [3, 4], 400: [4, 1], 500: [1, 3], 600: [2, 4], 700: [1, 5], 800: [5, 3],
         900: [1, 6], 901: [6, 3]}

ARAKAWA = "荒川サイクリングロード（右岸）"
PACIFIC = "太平洋岸自転車道"
FOREST = "林のコース"
SAGAMI = "相模川サイクリングロード（左岸）"
PLANNED = "計画中のルート"
SECTION = "相模川サイクリングロード（左岸）の区間"

#: 関係 → (メンバー（種類, 役割, id）, タグ)。並びは`domain/bicycle_routes.py`の決まりの行の順。
_RELATIONS = {
    # 自分のルートの直: 道100（往復の役割で2回並ぶ）。道200は2つの自分のルートの種類のうち広い方（綴りは大文字）。
    9001: ([("w", "forward", 100), ("w", "backward", 100), ("w", "", 200), ("w", "", 999)],
           {"type": "route", "route": "bicycle", "network": "lcn", "name": ARAKAWA}),
    9002: ([("w", "", 200)], {"type": "route", "route": "bicycle", "network": "NCN", "name": PACIFIC}),
    # 乗り物と計画中: 道300は MTB・種類も名前も無い自転車・state=proposed・proposed:route（route は別の値）の自分のルートを持つ。
    9003: ([("w", "", 300)], {"type": "route", "route": "mtb", "network": "rcn", "name": FOREST}),
    9004: ([("w", "", 300)], {"type": "route", "route": "bicycle"}),
    9007: ([("w", "", 300)], {"type": "route", "route": "bicycle", "state": "proposed", "name": PLANNED}),
    9008: ([("w", "", 300)], {"type": "route", "route": "hiking", "proposed:route": "bicycle", "network": "ncn"}),
    # 国をまたぐ種類の superroute。一部経由・輪: タグの無い子9006（親をメンバーに持ち返す）の道400。
    9005: ([("r", "", 9006), ("r", "", 9009), ("r", "", 9010), ("r", "", 9011), ("r", "", 9012), ("r", "", 9013),
            ("r", "", 9017), ("r", "", 9018)],
           {"type": "superroute", "route": "bicycle", "network": "icn", "name": SAGAMI}),
    9006: ([("w", "", 400), ("r", "", 9005)], {}),
    # superroute の区間・区間に種類が無い: 道800。区間に種類がある（親より狭い）: 道700。
    9013: ([("w", "", 800)], {"type": "route", "route": "bicycle", "name": SECTION}),
    9018: ([("w", "", 700)], {"type": "route", "route": "bicycle", "network": "ncn"}),
    # state=proposed の親（区間9009）の下の alternate の子9016: 道900。区間の道500。
    9009: ([("w", "", 500), ("r", "", 9016)], {"type": "route", "route": "bicycle", "state": "proposed"}),
    9016: ([("w", "", 900)], {"state": "alternate"}),
    # 2つの道筋で違う state: 子9017の道901へ、親から直にと、state=proposed の子9011の下からの2つの道筋で届く。
    9011: ([("r", "", 9017)], {"state": "proposed"}),
    9017: ([("w", "", 901)], {}),
    # multipolygon の子9012と、ほかの乗り物のルートの子9010: 道600はどれにも入らない。
    9010: ([("w", "", 600)], {"type": "route", "route": "road"}),
    9012: ([("w", "", 600)], {"type": "multipolygon"}),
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
    """道ごとに、`domain/bicycle_routes.py`の決まりのとおりに、今ある自転車ルート・今ある MTB のルート・計画中のルートに入るかと
    種類（小文字にそろえる）が材料になり、関係の id と名前（id と同じ並び）が表に入る。どのルートにも入らない道は値を持たない。
    管理DBの道の区分「自転車ルート」が、入っているかの事実で道を選べる。"""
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
        300: (True, True, True, "ncn", "route"),
        400: (True, False, False, "icn", "route"),
        500: (False, False, True, "icn", None),
        600: (False, False, False, None, None),
        700: (True, False, False, "icn", "route"),
        800: (True, False, False, "icn", "route"),
        900: (False, False, True, "icn", None),
        901: (True, False, True, "icn", "route"),
    }
    async with raw_connection() as conn:
        rows = await conn.fetch("SELECT osm_way_id, route_relation_ids, route_names FROM way_bicycle_routes")
    assert {row["osm_way_id"]: (row["route_relation_ids"], row["route_names"]) for row in rows} == {
        100: ([9001], [ARAKAWA]),
        200: ([9001, 9002], [ARAKAWA, PACIFIC]),
        300: ([9003, 9004, 9007, 9008], [FOREST, None, PLANNED, None]),
        400: ([9005], [SAGAMI]),
        500: ([9005, 9009], [SAGAMI, None]),
        700: ([9005, 9018], [SAGAMI, None]),
        800: ([9005, 9013], [SAGAMI, SECTION]),
        900: ([9005, 9009], [SAGAMI, None]),
        901: ([9005], [SAGAMI]),
    }

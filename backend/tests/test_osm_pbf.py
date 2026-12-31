"""`batch/source_adapters/osm_pbf.py`——OSMのPBFのアダプタ。

入口はwayとノードと関係と敷地のソースの取込（`read_osm_ways`・`read_osm_nodes`・`read_osm_restrictions`・`read_osm_routes`・`read_osm_premises`）。取込は、本物の
プロファイル（`source_profile.yaml`）で手で書いたOSMのファイルを読む。差し替えるのは読むファイルの置き場だけ。
見るのは、wayのソースが出す行（形・参照ノードの並び・参照ノードの欠けた道を落とすこと）と、ノードのソースが採る点
（道の頂点・道の外の補給・休憩の点と面）と、関係のソースが採る関係（経由が点1つの曲がりの禁止・自転車ルート）・採らない関係（経由が点2つの禁止・type の無い関係・route の無い superroute）と位置。
補給・休憩かの判定（`domain/traffic.py: has_supply_poi_tag`）の空白・大文字の揃えと、何を売るかによらない自販機も、
ほかに通すテストが無いのでここで通す。

ここで見ないもの:
- 要るノードの位置だけを持つこと → `test_pbf_source.py`
- どのタグの面を敷地として採るか → `test_premises.py`
"""

import asyncio
import dataclasses
import threading
from pathlib import Path
from xml.sax.saxutils import quoteattr

import shapely
from shapely.geometry import Point, Polygon

from app.batch.source_adapters import osm_pbf
from app.batch.source_profile import load_source_profile

BASE_LAT, BASE_LON = 35.69, 139.70

#: ノード → (緯度の差, 経度の差, タグ)。
NODES: dict[int, tuple[float, float, dict[str, str]]] = {
    # 採る道の頂点。タグの無い頂点も、補給・休憩のタグを持つ頂点も採る。
    1: (0.0, 0.0, {}),
    3: (0.0, 0.002, {"amenity": "drinking_water"}),
    # 採らない道（建物の中の通路）の頂点。
    4: (0.001, 0.0, {}),
    5: (0.001, 0.001, {}),
    # 道の頂点でない点。
    10: (0.0005, 0.0005, {"amenity": "drinking_water"}),
    11: (0.0005, 0.0006, {"amenity": "vending_machine", "vending": "cigarettes"}),
    12: (0.0005, 0.0007, {"shop": "bakery"}),
    # コンビニは OpenStreetMap からは取らない（Overture の地点から出す）。
    15: (0.0005, 0.0009, {"shop": "convenience"}),
    13: (0.0005, 0.0008, {"amenity": " Toilets "}),
    14: (5.0, 0.0, {"amenity": "drinking_water"}),
    16: (5.0, 0.001, {}),
    # 面で描かれたトイレの輪郭。
    20: (-0.001, 0.0, {}),
    21: (-0.001, 0.0004, {}),
    22: (-0.0014, 0.0004, {}),
    23: (-0.0014, 0.0, {}),
    # 敷地の輪郭。30〜33は四角、34〜37は穴のある面の外周、38〜40はその穴、41・42は閉じない線、43〜45は範囲の外の三角。
    30: (0.002, 0.0, {}),
    31: (0.002, 0.001, {}),
    32: (0.003, 0.001, {}),
    33: (0.003, 0.0, {}),
    34: (0.004, 0.0, {}),
    35: (0.004, 0.002, {}),
    36: (0.006, 0.002, {}),
    37: (0.006, 0.0, {}),
    38: (0.0045, 0.0005, {}),
    39: (0.0045, 0.001, {}),
    40: (0.005, 0.001, {}),
    41: (0.007, 0.0, {}),
    42: (0.007, 0.001, {}),
    43: (5.0, 0.0, {}),
    44: (5.0, 0.001, {}),
    45: (5.001, 0.001, {}),
}

#: way → (ノードの並び, タグ)。
WAYS: dict[int, tuple[list[int], dict[str, str]]] = {
    1: ([1, 3], {"highway": "residential"}),
    2: ([4, 5], {"highway": "footway", "indoor": "yes"}),
    3: ([20, 21, 22, 23, 20], {"building": "yes", "amenity": "toilets", "name": "公衆便所"}),
    # ファイルに無いノード（99）を参照する道。抽出ファイルの境界で起きる。
    4: ([1, 99], {"highway": "residential"}),
    # 範囲の外の道。
    5: ([14, 16], {"highway": "residential"}),
    # 範囲の外から描き始めて中へ入る、道でない線（自転車ルートのメンバー）。
    6: ([16, 5], {}),
    # 敷地: 閉じた道の遊園地・入場料の書かれていない公園（採らない）・範囲の外の遊園地（採らない）。
    30: ([30, 31, 32, 33, 30], {"tourism": "theme_park"}),
    31: ([30, 31, 32, 33, 30], {"leisure": "park"}),
    35: ([43, 44, 45, 43], {"tourism": "theme_park"}),
    # 面の関係のメンバー: 外周を2本に分けて描く線と、穴の輪と、閉じない線。
    32: ([34, 35, 36], {}),
    33: ([36, 37, 34], {}),
    34: ([38, 39, 40, 38], {}),
    37: ([41, 42], {}),
}


#: 関係 → (メンバーの並び（種類, 役割, id）, タグ)。
RELATIONS: dict[int, tuple[list[tuple[str, str, int]], dict[str, str]]] = {
    # 採る関係: 経由が点1つの曲がりの禁止。
    100: ([("w", "from", 1), ("n", "via", 3), ("w", "to", 1)], {"type": "restriction", "restriction": "no_u_turn"}),
    # 採らない曲がりの禁止: 経由が道・経由が点2つ・経由の点がファイルに無い・経由の点が範囲の外。
    101: ([("w", "from", 1), ("w", "via", 2), ("w", "to", 1)], {"type": "restriction", "restriction": "no_u_turn"}),
    124: ([("w", "from", 1), ("n", "via", 1), ("n", "via", 3), ("w", "to", 1)], {"type": "restriction", "restriction": "no_u_turn"}),
    103: ([("w", "from", 1), ("n", "via", 99), ("w", "to", 4)], {"type": "restriction", "restriction": "no_left_turn"}),
    104: ([("w", "from", 1), ("n", "via", 14), ("w", "to", 1)], {"type": "restriction", "restriction": "no_u_turn"}),
    # 自転車ルート（曲がりの禁止のソースは採らない）。行は`domain/bicycle_routes.py`の決まりの行の順。
    # 自分のルートの直: 最初の道が範囲の中・最初の道は範囲の外で次の道が範囲の中（MTB のルート）・道が範囲の外から描き始めて中へ入る。
    102: ([("w", "", 1), ("n", "stop", 3)], {"type": "route", "route": "bicycle"}),
    105: ([("w", "", 5), ("w", "forward", 2)], {"type": "route", "route": "mtb", "name": "林のコース"}),
    109: ([("w", "", 6)], {"type": "route", "route": "bicycle"}),
    # 採らない: 道が範囲の外だけ・道がファイルに無い・自転車でないルート。
    106: ([("w", "", 5)], {"type": "route", "route": "bicycle"}),
    107: ([("w", "", 98)], {"type": "route", "route": "bicycle"}),
    108: ([("w", "", 1)], {"type": "route", "route": "hiking"}),
    # 計画中のルートを接頭辞で書いたものは採らない。
    112: ([("w", "", 1)], {"type": "route", "proposed:route": "bicycle"}),
    # superroute。一部経由・輪: 一部の子111（親をメンバーに持ち返す）は採り、その道の点が親の位置になる。
    110: ([("r", "", 111), ("r", "", 116), ("r", "", 117), ("r", "", 113), ("r", "", 115), ("r", "", 122), ("r", "", 123),
           ("r", "", 199)],
          {"type": "superroute", "route": "bicycle"}),
    111: ([("w", "", 2), ("r", "", 110)], {"type": "route"}),
    # superroute の区間（種類が無い・ある）と、区間の下の alternate の子119。
    116: ([("w", "", 1), ("r", "", 119)], {"type": "route", "route": "bicycle"}),
    117: ([("w", "", 1)], {"type": "route", "route": "bicycle", "network": "ncn"}),
    119: ([("w", "", 1)], {"type": "route", "state": "alternate"}),
    # 採らない子: ほかの乗り物のルート・multipolygon・`type`の無い関係・`route`の無い superroute・抽出に無い子（199）。
    113: ([("w", "", 1)], {"type": "route", "route": "road"}),
    115: ([("w", "", 1)], {"type": "multipolygon"}),
    122: ([("w", "", 1)], {"state": "alternate"}),
    123: ([("r", "", 117)], {"type": "superroute", "network": "icn"}),
    # ルートの一部になりうる関係は、どのルートの子でなくても採る（どのルートの一部かは派生がたどる）。道がファイルに無い一部は
    # 落とすが、置けなかったルートとしては数えない。
    121: ([("w", "", 1)], {"type": "route"}),
    125: ([("w", "", 98)], {"type": "route"}),
    # 敷地: 穴のある動物園（外周の線は逆向きにつながる順で並ばない）・面でない関係の動物園（採らない）・面の組めない有料の公園。
    130: ([("w", "inner", 34), ("w", "outer", 33), ("w", "outer", 32)], {"type": "multipolygon", "tourism": "zoo"}),
    131: ([("w", "outer", 30)], {"type": "boundary", "tourism": "zoo"}),
    132: ([("w", "outer", 37)], {"type": "multipolygon", "leisure": "park", "fee": "yes"}),
}
_MEMBER_TYPES = {"n": "node", "w": "way", "r": "relation"}


def _tags_xml(tags: dict[str, str]) -> str:
    return "".join(f"<tag k={quoteattr(k)} v={quoteattr(v)}/>" for k, v in tags.items())


def _refs_xml(node_ids: list[int]) -> str:
    return "".join(f'<nd ref="{n}"/>' for n in node_ids)


def _write_osm(path: Path) -> None:
    nodes = "".join(
        f'<node id="{node_id}" version="1" lat="{BASE_LAT + dlat}" lon="{BASE_LON + dlon}">{_tags_xml(tags)}</node>'
        for node_id, (dlat, dlon, tags) in NODES.items())
    ways = "".join(
        f'<way id="{way_id}" version="1">{_refs_xml(node_ids)}{_tags_xml(tags)}</way>'
        for way_id, (node_ids, tags) in WAYS.items())
    relations = "".join(
        f'<relation id="{relation_id}" version="1">'
        + "".join(f'<member type="{_MEMBER_TYPES[kind]}" ref="{ref}" role="{role}"/>' for kind, role, ref in members)
        + f"{_tags_xml(tags)}</relation>"
        for relation_id, (members, tags) in RELATIONS.items())
    path.write_text(f'<?xml version="1.0" encoding="UTF-8"?><osm version="0.6">{nodes}{ways}{relations}</osm>',
                    encoding="utf-8")


def _profile(tmp_path: Path, monkeypatch):
    _write_osm(tmp_path / "scene.osm")
    monkeypatch.setattr(osm_pbf, "DATA_DIR", tmp_path)
    profile = load_source_profile(None)
    sources = tuple(
        dataclasses.replace(spec, rows=dataclasses.replace(spec.rows, file="scene.osm"))
        if spec.name == "osm_way" else spec
        for spec in profile.sources)
    return dataclasses.replace(profile, sources=sources)


async def _read(tmp_path: Path, monkeypatch) -> dict[str, tuple[shapely.Geometry, dict[str, str]]]:
    profile = _profile(tmp_path, monkeypatch)
    node = profile.source("osm_node")
    records = [r async for r in osm_pbf.read_osm_nodes(
        node, profile, osm_pbf.referenced_pbf_inputs(node, profile), {})]
    keys = [r.natural_key for r in records]
    assert len(keys) == len(set(keys))
    return {r.natural_key: (shapely.from_wkb(r.geom_wkb), r.attrs) for r in records}


def _position(node_id: int) -> tuple[float, float]:
    """ノードの（経度, 緯度）。OSMの座標は1e-7度の整数なので、その刻みへ丸める。"""
    dlat, dlon, _ = NODES[node_id]
    return round(BASE_LON + dlon, 7), round(BASE_LAT + dlat, 7)


async def test_ways_become_lines_through_their_nodes_and_ways_missing_a_node_are_dropped(tmp_path, monkeypatch):
    """道は種類を問わず（道路網に入れない建物の中の通路も）、参照ノードの座標を結んだ線と、参照ノードのidの並びと、全部のタグを
    持って入る。参照ノードが1つでもファイルに無い道は入らない——入れると、区間へ切るときにノードの並びと線の頂点がずれる。"""
    profile = _profile(tmp_path, monkeypatch)
    way = profile.source("osm_way")
    records = [r async for r in osm_pbf.read_osm_ways(way, profile, osm_pbf.osm_way_inputs(way, profile), {})]

    assert [r.natural_key for r in records] == ["1", "2"]
    record = records[0]
    node_ids, tags = WAYS[1]
    assert list(shapely.from_wkb(record.geom_wkb).coords) == [_position(n) for n in node_ids]
    assert record.payload == osm_pbf.way_payload(node_ids)
    assert record.attrs == tags


async def test_road_vertices_and_supply_points_off_the_road_are_taken(tmp_path, monkeypatch):
    """道路網に入れる道の頂点に加え、道から離れた補給・休憩の点を採る。範囲の外と、補給・休憩でない点と、道路網に入れない道
    （建物の中の通路の道2）の頂点は採らない。"""
    taken = await _read(tmp_path, monkeypatch)

    assert set(taken) == {"1", "3", "10", "11", "13", "-3"}
    assert taken["10"][1] == {"amenity": "drinking_water"}
    assert taken["3"] == (Point(_position(3)), NODES[3][2])


async def test_supply_area_becomes_one_point_inside_it_keyed_by_the_negated_way_id(tmp_path, monkeypatch):
    """面で描かれた施設は、面の内側の1点として、wayのタグを持って入る。"""
    taken = await _read(tmp_path, monkeypatch)

    point, tags = taken["-3"]
    outline = Polygon([(BASE_LON + NODES[n][1], BASE_LAT + NODES[n][0]) for n in WAYS[3][0]])
    assert outline.contains(point)
    assert tags == WAYS[3][1]


async def test_turn_restrictions_through_one_node_are_placed_at_that_node_with_their_members(tmp_path, monkeypatch):
    """曲がりの禁止の関係のうち経由が点1つのものが、経由の点の位置に、全部のタグとメンバーの並びを持って入る。経由が道・点2つの関係・
    曲がりの禁止でない関係・経由の点がファイルに無い関係・経由の点が範囲の外の関係は入らない。"""
    profile = _profile(tmp_path, monkeypatch)
    spec = profile.source("osm_restriction")
    records = [r async for r in osm_pbf.read_osm_restrictions(
        spec, profile, osm_pbf.referenced_pbf_inputs(spec, profile), {})]

    members, tags = RELATIONS[100]
    assert [(r.natural_key, shapely.from_wkb(r.geom_wkb), r.attrs, r.payload) for r in records] == [
        ("100", Point(_position(3)), tags, osm_pbf.relation_payload(members))]


async def test_bicycle_routes_are_placed_at_the_first_point_of_their_member_ways_inside_the_area(tmp_path, monkeypatch, caplog):
    """自転車ルートの関係と、ルートの一部になりうる関係（`domain/bicycle_routes.py: is_route_part`）が、全部のタグとメンバーの
    並びを持って、メンバーの道の点を並びの順に見て範囲に入る最初の点に入る（範囲の端をまたぐルートも、範囲の外から描き始めた道だけの
    ルートも落とさない）。採った子の道の点も親の位置の候補になる（輪になっていても止まる）。置けずに落としたと知らせる数は、
    ルートだけを数える（数えたルートを取り直す人が、どのルートの子でもない一部まで探さずに済む）。"""
    profile = _profile(tmp_path, monkeypatch)
    spec = profile.source("osm_bicycle_route")
    records = [r async for r in osm_pbf.read_osm_routes(spec, profile, osm_pbf.referenced_pbf_inputs(spec, profile), {})]

    assert [(r.natural_key, shapely.from_wkb(r.geom_wkb), r.attrs, r.payload) for r in records] == [
        (str(relation_id), Point(_position(node_id)), RELATIONS[relation_id][1], osm_pbf.relation_payload(RELATIONS[relation_id][0]))
        for relation_id, node_id in ((102, 1), (105, 4), (109, 5), (110, 4), (111, 4), (116, 1), (117, 1), (119, 1), (121, 1))]
    assert "取り込まなかったルートの関係: 1件" in caplog.text


def _outline(node_ids: list[int]) -> list[tuple[float, float]]:
    return [_position(n) for n in node_ids]


async def test_premises_are_built_into_areas_from_closed_ways_and_multipolygons(tmp_path, monkeypatch, caplog):
    """敷地の閉じた道と面の関係が、組んだ面（関係は外周の線を端の点でつなぎ、穴を引く）と全部のタグを持って、道と関係で別の
    キーで入る。採らない面と範囲の外の面は入らず、面が組めない敷地は数えて知らせる（入れると、どの道も中に無い敷地として黙って消える）。"""
    profile = _profile(tmp_path, monkeypatch)
    spec = profile.source("osm_premises")
    records = [r async for r in osm_pbf.read_osm_premises(spec, profile, osm_pbf.referenced_pbf_inputs(spec, profile), {})]

    assert {r.natural_key: r.attrs for r in records} == {"way/30": WAYS[30][1], "relation/130": RELATIONS[130][1]}
    areas = {r.natural_key: shapely.from_wkb(r.geom_wkb) for r in records}
    assert areas["way/30"].equals(Polygon(_outline(WAYS[30][0])))
    assert areas["relation/130"].equals(Polygon(_outline([34, 35, 36, 37, 34]), [_outline(WAYS[34][0])]))
    assert "面が組めなくて取り込まなかった敷地: 1件" in caplog.text


def test_stopping_reading_partway_does_not_hang(tmp_path, monkeypatch):
    """取込の書き込みが途中で落ちて読むのをやめても、PBFを読む側が止まって終わる。終わらないと、取込は失敗を報告せずに
    止まったままになる。待ち行列があふれる数の頂点を持つ道を読み、1件目でやめる。止まった場合に備えて別のスレッドで流す。"""
    count = osm_pbf.HANDOFF_BATCH * (osm_pbf.QUEUE_DEPTH + 2)
    nodes = "".join(f'<node id="{i}" version="1" lat="{BASE_LAT}" lon="{BASE_LON + i * 1e-6}"/>'
                    for i in range(1, count + 1))
    way = f'<way id="1" version="1">{_refs_xml(list(range(1, count + 1)))}{_tags_xml({"highway": "residential"})}</way>'
    (tmp_path / "long.osm").write_text(f'<?xml version="1.0" encoding="UTF-8"?><osm version="0.6">{nodes}{way}</osm>',
                                       encoding="utf-8")
    monkeypatch.setattr(osm_pbf, "DATA_DIR", tmp_path)
    profile = load_source_profile(None)
    profile = dataclasses.replace(profile, sources=tuple(
        dataclasses.replace(spec, rows=dataclasses.replace(spec.rows, file="long.osm"))
        if spec.name == "osm_way" else spec
        for spec in profile.sources))
    node = profile.source("osm_node")

    async def take_one() -> None:
        records = osm_pbf.read_osm_nodes(node, profile, osm_pbf.referenced_pbf_inputs(node, profile), {})
        await anext(records)
        await records.aclose()

    reader = threading.Thread(target=asyncio.run, args=(take_one(),), daemon=True)
    reader.start()
    reader.join(timeout=60)
    assert not reader.is_alive()

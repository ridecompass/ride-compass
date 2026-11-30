"""`batch/source_adapters/osm_pbf.py`——OSMのPBFのアダプタ。

入口はwayとノードのソースの取込（`read_osm_ways`・`read_osm_nodes`）と、wayの条件の型（`OsmWayRows`）。取込は、本物の
プロファイル（`source_profile.yaml`）で手で書いたOSMのファイルを読む。差し替えるのは読むファイルの置き場だけ。
見るのは、wayのソースが出す行（形・参照ノードの並び・参照ノードの欠けた道を落とすこと）と、ノードのソースが採る点
（道の頂点・道の外の補給・休憩の点と面）と、道の種別を含まない条件を断ること。
補給・休憩かの判定（`domain/traffic.py: has_supply_poi_tag`）の空白・大文字の揃えと、何を売るかによらない自販機も、
ほかに通すテストが無いのでここで通す。

ここで見ないもの:
- 要るノードの位置だけを持つこと → `test_pbf_source.py`
"""

import asyncio
import dataclasses
import threading
from pathlib import Path
from xml.sax.saxutils import quoteattr

import pytest
import shapely
from shapely.geometry import Point, Polygon

from app.batch.source_adapters import osm_pbf
from app.batch.source_adapters.osm_pbf import OsmWayRows
from app.batch.source_profile import SourceProfileError, load_source_profile

BASE_LAT, BASE_LON = 35.69, 139.70

#: ノード → (緯度の差, 経度の差, タグ)。
NODES: dict[int, tuple[float, float, dict[str, str]]] = {
    # 採る道の頂点。タグの無い頂点も、補給・休憩のタグを持つ頂点も採る。
    1: (0.0, 0.0, {}),
    3: (0.0, 0.002, {"amenity": "drinking_water"}),
    # 採らない道（自転車の通れない歩道）の頂点。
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
    # 面で描かれたトイレの輪郭。
    20: (-0.001, 0.0, {}),
    21: (-0.001, 0.0004, {}),
    22: (-0.0014, 0.0004, {}),
    23: (-0.0014, 0.0, {}),
}

#: way → (ノードの並び, タグ)。
WAYS: dict[int, tuple[list[int], dict[str, str]]] = {
    1: ([1, 3], {"highway": "residential"}),
    2: ([4, 5], {"highway": "footway"}),
    3: ([20, 21, 22, 23, 20], {"building": "yes", "amenity": "toilets", "name": "公衆便所"}),
    # ファイルに無いノード（99）を参照する道。抽出ファイルの境界で起きる。
    4: ([1, 99], {"highway": "residential"}),
}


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
    path.write_text(f'<?xml version="1.0" encoding="UTF-8"?><osm version="0.6">{nodes}{ways}</osm>',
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
        node, profile, osm_pbf.osm_node_inputs(node, profile), {})]
    keys = [r.natural_key for r in records]
    assert len(keys) == len(set(keys))
    return {r.natural_key: (shapely.from_wkb(r.geom_wkb), r.attrs) for r in records}


def _position(node_id: int) -> tuple[float, float]:
    """ノードの（経度, 緯度）。OSMの座標は1e-7度の整数なので、その刻みへ丸める。"""
    dlat, dlon, _ = NODES[node_id]
    return round(BASE_LON + dlon, 7), round(BASE_LAT + dlat, 7)


async def test_ways_become_lines_through_their_nodes_and_ways_missing_a_node_are_dropped(tmp_path, monkeypatch):
    """道は種類を問わず（道路網に入れない歩道も）、参照ノードの座標を結んだ線と、参照ノードのidの並びと、全部のタグを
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
    （歩道の道2）の頂点は採らない。"""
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
        records = osm_pbf.read_osm_nodes(node, profile, osm_pbf.osm_node_inputs(node, profile), {})
        await anext(records)
        await records.aclose()

    reader = threading.Thread(target=asyncio.run, args=(take_one(),), daemon=True)
    reader.start()
    reader.join(timeout=60)
    assert not reader.is_alive()


def test_a_way_condition_without_road_kind_is_refused():
    """種別を問わない条件は種別の無い道を採りうるので、取込を始める前に止める。"""
    with pytest.raises(SourceProfileError, match="highway を含む必要があります.*'bicycle'"):
        OsmWayRows(any_of=[{"highway": ["cycleway"]}, {"bicycle": ["designated"]}])

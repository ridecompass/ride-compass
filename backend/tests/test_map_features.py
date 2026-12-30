"""地図のフィーチャーの選び方とつなぎ方と形と辿れる向き（`domain/road_features.py`の`map_edges`・`map_features`・`feature_lines`・
`nearest_features`・`travel_rows`）と、押した道の事実（`domain/road_inspection.py`の`feature_rows`・`feature_section`）。路面タイル・レンズ・押した所の道は、どれもここで選んでつないだ
フィーチャーを読む（派生データベースの書き出しは区間ごとのフィーチャーを1行ずつ読み、つながない）。

ここで見ないもの:
- フィーチャーの材料と地図の線の層の値 → `test_feature_materials.py`
- 選んだフィーチャーをタイルに焼くこと → `test_road_tile_sql.py`
"""

import numpy as np
import pytest
import shapely

from app.domain.material_catalog import HIGHWAY
from app.domain.region import ROAD_SURFACE_ALL_WAYS_MIN_ZOOM, ROAD_SURFACE_TILE_HIGHWAYS, ROAD_TILE_MAX_ZOOM
from app.domain.road_features import (
    feature_lines,
    map_edges,
    map_features,
    nearest_features,
    travel_rows,
)
from app.domain.road_classes import EMPTY_ROAD_CLASSES
from app.domain.road_inspection import feature_rows, feature_section
from app.domain.landcover import LANDCOVER_CLASSES
from app.domain.map_display import segment_series_layer
from app.domain.road_network import MAX_KEYED_SEGMENT, MAX_KEYED_WAY, rows_in_bbox, slice_rows
from app.domain.route_road_classes import SegmentClassReader
from tests.road_class_fixture import classification, fact_is, road_classes
from tests.road_network_fixture import road_network

#: 道1は東へ2区間（北緯35度の上）、道2はその約55m北に東へ1区間で、西へしか走れない一方通行。
_COORDINATES = {1: (35.0, 139.000), 2: (35.0, 139.001), 3: (35.0, 139.002), 4: (35.0005, 139.000), 5: (35.0005, 139.001)}
_SEGMENTS = {(1, 0): (1, 2), (1, 1): (2, 3), (2, 0): (4, 5)}
#: 道1の区間0の約11m北（道2の区間0まで約44m、道1の区間1まで約47m）。
_PRESSED = (139.0005, 35.0001)
#: 道1の区間0と道2の区間0に掛かり、道1の区間1に掛からない範囲。
_RANGE = (139.0001, 34.9999, 139.0008, 35.0006)


def _network(**materials):
    return road_network(_COORDINATES, _SEGMENTS, backward=[(2, 0)], **materials)


def _lines(network, features) -> dict[str, list[tuple[float, float]]]:
    return {key: [tuple(point) for point in shapely.get_coordinates(line).tolist()]
            for key, line in zip(features.keys, feature_lines(network, features), strict=True)}


def _edges(network, z=ROAD_TILE_MAX_ZOOM, box=_RANGE, whole_ways=True, definitions=EMPTY_ROAD_CLASSES):
    return map_edges(network, z, rows_in_bbox(network, *box), definitions, whole_ways=whole_ways)


_ROAD_1_0 = [(139.000, 35.0), (139.001, 35.0)]
_ROAD_1_1 = [(139.001, 35.0), (139.002, 35.0)]
_ROAD_2_0 = [(139.000, 35.0005), (139.001, 35.0005)]


@pytest.mark.parametrize(("whole_ways", "expected"), [
    (True, {"1-0": (_ROAD_1_0, True), "1-1": (_ROAD_1_1, False), "2-0": (_ROAD_2_0, True)}),
    (False, {"1-0": (_ROAD_1_0, True), "2-0": (_ROAD_2_0, True)}),
], ids=["道の全区間", "範囲に掛かる区間だけ"])
def test_the_edges_of_a_range_are_its_segments_or_all_the_segments_of_the_ways_it_reaches(whole_ways, expected):
    """範囲に掛かる区間を区間ごとに選ぶ。どの範囲から見ても同じ鍵と形が要る読み手には、範囲の外の区間も含めた道の全区間を選ぶ。
    形はどれも道の向きに描く（逆向きにしか走れない一方通行も）。"""
    network = _network()

    edges, touched = _edges(network, whole_ways=whole_ways)

    assert {key: (line, bool(hit)) for (key, line), hit in zip(_lines(network, edges).items(), touched, strict=True)} \
        == pytest.approx(expected)


@pytest.mark.parametrize(("values", "kept", "box", "expected"), [
    ([[0.0], [0.0], [0.0]], None, _RANGE, {"1-0-1": [(139.000, 35.0), (139.001, 35.0), (139.001, 35.0), (139.002, 35.0)],
                                          "2-0": [(139.000, 35.0005), (139.001, 35.0005)]}),
    ([[np.nan], [np.nan], [0.0]], None, _RANGE, {"1-0-1": [(139.000, 35.0), (139.001, 35.0), (139.001, 35.0), (139.002, 35.0)],
                                                "2-0": [(139.000, 35.0005), (139.001, 35.0005)]}),
    ([[0.0], [1.0], [0.0]], None, _RANGE, {"1-0": [(139.000, 35.0), (139.001, 35.0)],
                                          "2-0": [(139.000, 35.0005), (139.001, 35.0005)]}),
    ([[0.0], [0.0], [0.0]], [False, True, True], (139.0001, 34.9999, 139.0018, 35.0006),
     {"1-1": [(139.001, 35.0), (139.002, 35.0)], "2-0": [(139.000, 35.0005), (139.001, 35.0005)]}),
], ids=["同じ値はつなぐ", "値なしどうしもつなぐ", "値の違う区間で切り、範囲に掛からない方は選ばない", "読み手が外した区間で切る"])
def test_neighbouring_segments_of_a_way_with_the_same_values_are_one_feature(values, kept, box, expected):
    """同じ道の続いた区間で、読み手が載せる値が全部同じものを1本につなぎ、鍵は区間の範囲を持つ。値が変わる所と、読み手が外した
    区間（生成が通らない区間等）で切る。範囲に掛かる区間を含まないフィーチャーは選ばない。"""
    network = _network()
    edges, touched = _edges(network, box=box)

    features, _ = map_features(edges, touched, np.array(values), None if kept is None else np.array(kept))

    assert _lines(network, features) == pytest.approx(expected)


@pytest.mark.parametrize(("radius_m", "limit", "expected"), [
    (100.0, 3, ["1-0", "2-0", "1-1"]),
    (30.0, 3, ["1-0"]),
    (100.0, 1, ["1-0"]),
], ids=["近い順", "距離の外", "数の上限"])
def test_the_roads_near_the_pressed_place_come_nearest_first(radius_m, limit, expected):
    network = _network()
    edges, touched = _edges(network, box=(139.0, 34.999, 139.002, 35.001))
    features, _ = map_features(edges, touched, np.arange(len(edges), dtype=float)[:, None])

    picked = nearest_features(network, features, *_PRESSED, radius_m, limit)

    assert [features.keys[i] for i in picked.tolist()] == expected


#: 道1の区間1だけ公園（「公園・水辺」で一番多いクラス）。
_PARK = LANDCOVER_CLASSES[0].percent_field
_LANDCOVER_LAYER = segment_series_layer("landcoverClass")


@pytest.mark.parametrize(("key", "line", "classes"), [
    ("1-0-1", [*_ROAD_1_0, _ROAD_1_1[1]], [None, _PARK]),
    ("1-1", _ROAD_1_1, [_PARK]),
    ("2-0", _ROAD_2_0[::-1], [None]),
    ("1-0-2", None, None),
    ("1-1-0", None, None),
    ("1", None, None),
    (f"1-0-{MAX_KEYED_SEGMENT + 1}", None, None),
    (f"{MAX_KEYED_WAY + 1}-0", None, None),
    ("9" * 5000 + "-0", None, None),
], ids=["つないだ区間は道の向き", "1区間", "一方通行は走れる向き", "配列に無い区間を含む", "終わりが始まりより前", "道の番号だけ",
        "区間の番号が鍵へ詰められない", "道の番号が鍵へ詰められない", "桁の長すぎる数"])
def test_a_pressed_road_tells_the_facts_of_its_segments_in_the_direction_it_can_be_ridden(key, line, classes):
    """押した道の小窓は、送られた鍵の範囲の区間（押した線と同じ範囲）をつないだ線で、標高・勾配・道の区分を出す。走る向きの決まる
    前に見るので、両向きに走れる道は道の向きに、一方通行は走れる向きに並べる（平均勾配の符号はその向き）。続く坂は、どちら向きに
    走っても出会う坂なので、登りと下りのうち急なほうの大きさ（緩い登りと急な下りの道で登りを出すと、急な坂を見落とす）。区間が配列に無い・形の違う
    鍵では出さない——出すと、押していない区間の値を見せる。区間の鍵へ詰められない番号は、詰めると別の道の区間に重なるので読まず、
    桁の長すぎる数は数へ直す前に断る。"""
    network = _network(elevation_of={(1, 0): (10.0, 12.0), (1, 1): (12.0, 6.0), (2, 0): (30.0, 33.0)},
                       numeric={c.percent_field: (lambda rows, field=c.percent_field: np.where(
                           (rows.way == 1) & (rows.segment == 1) & (field == _PARK), 80.0, np.nan))
                                for c in LANDCOVER_CLASSES})

    rows = feature_rows(network, key)

    if line is None:
        assert rows is None
        return
    assert rows is not None
    section = feature_section(network, rows, SegmentClassReader.of(slice_rows(network, ({}, {}), np.array(sorted(rows)))))
    assert section.geometry is not None
    assert [tuple(point[:2]) for point in section.geometry["coordinates"]] == pytest.approx(line)
    assert [stretch.value for stretch in section.road_classes[_LANDCOVER_LAYER]] == classes
    length = float(network.distance_m[0])
    rise, steepest = {"1-0-1": (-4.0 / 2, 6.0), "1-1": (-6.0, 6.0), "2-0": (-3.0, 3.0)}[key]
    assert section.average_gradient_percent == pytest.approx(rise / length * 100, abs=0.05)
    assert section.sustained_gradient_percent == pytest.approx(steepest / length * 100, abs=0.05)


@pytest.mark.parametrize(("values", "expected"), [
    ([[0.0], [0.0], [0.0]], {"1-0-1": (True, True), "2-0": (False, True)}),
    ([[0.0], [1.0], [0.0]], {"1-0": (True, False), "1-1": (True, True), "2-0": (False, True)}),
], ids=["つないだ道", "区間ごと"])
def test_a_road_tells_which_ways_along_its_line_the_route_can_take(values, expected):
    """フィーチャーごとの、線の順に辿れるか・逆に辿れるか。上下線が分かれた道の片側（一方通行の材料は偽で、走る向きの行だけを
    持つ）を地図が向きで選ぶ。違えば、矢印の向きと逆に走る側の線へ寄る。つないだフィーチャーは、どれかの区間が辿れる向き。"""
    network = road_network(_COORDINATES, _SEGMENTS, oneway=[(1, 0)], backward=[(2, 0)])
    edges, touched = _edges(network, box=(139.0, 34.999, 139.002, 35.001))
    features, _ = map_features(edges, touched, np.array(values))

    along, against = travel_rows(network, features, None).directions()

    assert dict(zip(features.keys, zip(along.tolist(), against.tolist(), strict=True), strict=True)) == expected


def test_a_zoomed_out_map_draws_only_the_main_roads_and_cycleways():
    """引いた地図は、細い道まで描くと持ちに当たらない1枚に数秒かかる。z10は国道・主な県道と自転車道、z11はそれに地域の道を
    足した道だけを描き、全部の道を描くズームからは細い道も描く。"""
    kinds = {1: "primary", 2: "cycleway", 3: "tertiary", 4: "residential"}
    network = road_network({way * 10 + end: (35.0 + way * 0.001, 139.0 + end * 0.001) for way in kinds for end in (0, 1)},
                           {(way, 0): (way * 10, way * 10 + 1) for way in kinds},
                           categorical={HIGHWAY: lambda rows: [kinds[way] for way in rows.way.tolist()]})

    def drawn(z: int) -> set[str]:
        return {kinds[way] for way in _edges(network, z, (138.99, 34.99, 139.01, 35.01))[0].way_ids.tolist()}

    assert [drawn(z) for z in (10, 11, ROAD_SURFACE_ALL_WAYS_MIN_ZOOM)] == [
        {"primary", "cycleway"},
        {"primary", "cycleway", "tertiary"},
        {"primary", "cycleway", "tertiary", "residential"},
    ]


def test_a_zoomed_out_map_leaves_out_the_ways_of_the_detail_classes():
    """引いた地図で描かない区分（管理データ）に当たる道は、全部の道を描くズームより引くと描かない（押しても小窓に出ず、レンズも
    塗らない）。描くと、見分けられない細い道が引いた地図のタイルを重くする。寄せれば描く。"""
    highways = ROAD_SURFACE_TILE_HIGHWAYS[ROAD_SURFACE_ALL_WAYS_MIN_ZOOM - 1]  # 引いた地図でも描く種別
    main, narrow = highways[0], highways[-1]
    kinds = {1: main, 2: narrow}
    network = road_network({way * 10 + end: (35.0 + way * 0.001, 139.0 + end * 0.001) for way in kinds for end in (0, 1)},
                           {(way, 0): (way * 10, way * 10 + 1) for way in kinds},
                           categorical={HIGHWAY: lambda rows: [kinds[way] for way in rows.way.tolist()]})
    definitions = road_classes({"kind": classification({"main": [fact_is(HIGHWAY, main)],
                                                        "narrow": [fact_is(HIGHWAY, narrow)]})},
                               detail_classes={"kind": ["narrow"]})

    def drawn(z: int) -> set[str]:
        edges = _edges(network, z, (138.99, 34.99, 139.01, 35.01), definitions=definitions)[0]
        return {kinds[way] for way in edges.way_ids.tolist()}

    assert [drawn(z) for z in (ROAD_SURFACE_ALL_WAYS_MIN_ZOOM - 1, ROAD_SURFACE_ALL_WAYS_MIN_ZOOM)] == [
        {main}, {main, narrow},
    ]

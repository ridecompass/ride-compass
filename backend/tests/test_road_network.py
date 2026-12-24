"""`domain/road_network.py`——取込範囲全体の道路網を番号で引く配列と、その切り出し。

入口は次のとおり。
- `RoadNetwork`: 組み立てた時点で行数・列数の食い違いと長さ0の区間を断る
- `rows_in_bbox`・`rows_in_disc`・`slice_rows`: 矩形・円に掛かる区間を選び、その両端のノードとともに取り出す
- `transposed_rows`: 材料の行列から切り出した区間の行を取り出す
- `bbox_covering_edges`: 探索の範囲を、送られた区間を取りこぼさずに組む
- `road_class_columns`・`material_arrays_of`: 区分の列と、切り出した区間の材料
- `RoadNetwork.numeric_means`: 欠けた数値の材料を埋める、取込範囲全体の平均（組むときに`domain/road_network_build.py`が求める）
- `elevation_attribute`: 1区間の標高属性（断面から組むときに求めた値）
- `edge_shape`・`edge_profile`: 1区間の形と断面の点を、走る向きに並べたもの
- `shape_along`: 区間の列を順に走る道の形と標高
- `edge_row_of`: `(道, 区間番号, 向き)`から区間の行

ここで見ないもの:
- 道路網をDBから組み立てて置いておくこと → `test_road_network_store.py`
- 切り出した範囲で経路を探すこと → `test_route_generation_behavior.py`

道路網は`tests/east_west_network.py: network`。
"""

from dataclasses import replace

import numpy as np
import pytest
from hypothesis import example, given
from hypothesis import strategies as st

from app.domain.material_catalog import GRADIENT_PERCENT
from app.domain.road_classes import class_material_id
from app.domain.road_network_build import NetworkRegulations, ReferenceRegulations, filled_bearings
from app.domain.geo import KM_PER_DEGREE_LATITUDE, LatLonPoint, km_per_degree_longitude, to_degrees
from app.domain.road_network import (
    bbox_covering_edges,
    edge_profile,
    edge_row_of,
    edge_shape,
    elevation_attribute,
    HIT_BOTH_WAYS,
    material_arrays_of,
    regulation_notes_along,
    road_class_columns,
    rows_in_bbox,
    rows_in_disc,
    shape_along,
    slice_rows,
    transposed_rows,
)
from app.domain.region import SearchDisc
from app.domain.traffic_regulation import REGULATION_KINDS, RegulationKind, RegulationSlot
from tests.east_west_network import EDGES, NODES, network
from tests.road_network_fixture import road_network
from tests.road_class_fixture import classification, fact_is, road_classes
from tests.tuning_fixture import TUNED

@pytest.mark.parametrize(
    "broken",
    [
        {"node_lat_e7": np.zeros(len(NODES) - 1, dtype=np.int32)},  # ノードの列が1行足りない
        {"distance_m": np.zeros(len(EDGES) + 1)},  # 区間の列が1行多い
        {"numeric_ids": ("num_a",)},  # 材料の行列の列数と名前の数が合わない
        {"categorical_vocab": ()},  # 分類の列に語彙が無い
        {"distance_m": np.zeros(len(EDGES))},  # 区間の長さが0
    ],
)
def test_arrays_breaking_the_contract_are_refused_where_they_are_built(broken):
    with pytest.raises(ValueError, match="道路網の配列"):
        replace(network(), **broken)


lons = st.floats(min_value=138.99, max_value=139.15, allow_nan=False)
lats = st.floats(min_value=34.98, max_value=35.02, allow_nan=False)


@given(lon_a=lons, lon_b=lons, lat_a=lats, lat_b=lats)
@example(lon_a=139.020, lon_b=139.100, lat_a=34.99, lat_b=35.01)  # 範囲の縁に区間の端がちょうど触れる
def test_a_slice_keeps_the_edges_and_their_ends_of_the_whole_network(lon_a, lon_b, lat_a, lat_b):
    """どの範囲でも、取る区間は各区間の両端を総当たりで範囲と比べた答えに一致し、切り出しの中の番号で引いた
    両端の座標は全体の区間の両端の座標に一致する。"""
    whole = network()
    min_lon, max_lon = sorted((lon_a, lon_b))
    min_lat, max_lat = sorted((lat_a, lat_b))

    road = slice_rows(whole, ({}, {}), rows_in_bbox(whole, min_lon, min_lat, max_lon, max_lat))

    expected = [
        edge
        for edge in EDGES
        if min(NODES[edge[3]][1], NODES[edge[4]][1]) <= max_lon
        and max(NODES[edge[3]][1], NODES[edge[4]][1]) >= min_lon
        and min_lat <= 35.0 <= max_lat
    ]
    assert sorted(_direction(whole, row) for row in road.rows) == sorted(edge[:3] for edge in expected)
    assert road.nodes.tolist() == sorted({end for edge in expected for end in edge[3:]})
    for position, global_row in enumerate(road.rows):
        assert road.node_lon[road.edge_from[position]] == to_degrees(whole.node_lon_e7[whole.edge_from[global_row]])
        assert road.node_lon[road.edge_to[position]] == to_degrees(whole.node_lon_e7[whole.edge_to[global_row]])


@given(lon=lons, lat=lats, radius_km=st.floats(min_value=0.1, max_value=8.0))
@example(lon=139.06, lat=35.0, radius_km=3.6)  # 道20と道30の間に中心があり、どちらにも届かない
def test_a_disc_takes_every_edge_reaching_into_it_and_none_far_outside(lon, lat, radius_km):
    """円で選ぶ区間は、形の上の点が円に入る区間を必ず含み、形のどの点からも円に届かない区間は含まない。取りこぼすと、
    起点の近くの道が探索に入らず、周回が組めない。形を細かく刻んだ点で中心からの距離を測り、刻みの幅ぶんだけ許す。"""
    whole = network()
    rows = set(rows_in_disc(whole, SearchDisc(LatLonPoint(lat, lon), radius_km)).tolist())

    steps = np.linspace(0.0, 1.0, 2001)
    reaching, far = set(), set()
    for row in range(whole.edge_count):
        lon_a, lon_b = (to_degrees(whole.node_lon_e7[end[row]]) for end in (whole.edge_from, whole.edge_to))
        east_km = (lon_a + (lon_b - lon_a) * steps - lon) * km_per_degree_longitude(lat)
        nearest_km = np.hypot(east_km, (35.0 - lat) * KM_PER_DEGREE_LATITUDE).min()
        step_km = abs(lon_b - lon_a) * km_per_degree_longitude(lat) / (len(steps) - 1)
        if nearest_km <= radius_km - step_km:
            reaching.add(row)
        if nearest_km > radius_km + step_km:
            far.add(row)
    assert reaching <= rows
    assert not far & rows


@given(
    matrix=st.integers(1, 200).flatmap(
        lambda count: st.lists(st.lists(st.floats(-1e6, 1e6), min_size=3, max_size=3), min_size=count, max_size=count),
    ),
    data=st.data(),
)
def test_the_rows_taken_from_a_material_matrix_are_the_rows_in_the_order_asked(matrix, data):
    """材料の行列から取り出す区間の行は、どの行の並び（飛び飛び・区切りをまたぐ数）でも、求めた順の行そのもの。ずれると、
    区間が別の区間の材料（勾配・路面）で費用を払う。"""
    values = np.array(matrix, dtype=np.float32)
    values.setflags(write=False)
    rows = np.array(sorted(data.draw(st.sets(st.integers(0, len(values) - 1)))), dtype=np.int64)

    np.testing.assert_array_equal(transposed_rows(values, rows), values[rows].T)


def _direction(whole, row):
    return int(whole.edge_way_id[row]), int(whole.edge_segment[row]), bool(whole.edge_forward[row])


@given(lon=lons, lat=lats, edges=st.lists(st.sampled_from(EDGES), unique=True))
@example(lon=139.000, lat=35.0, edges=[EDGES[-1]])  # 送られた区間が、置いた点から遠い東の端にある
def test_the_search_area_built_around_sent_edges_slices_every_one_of_them(lon, lat, edges):
    """探索の範囲を送られた区間（確定済みの経路）から組むと、その範囲で切り出す区間は送られた区間を必ず含む——取りこぼすと、
    経路の生成は送られた区間を探索範囲の外に見て失敗する。余裕を10mにして、送られた区間の端が矩形の縁のそばにある場面を作る。"""
    whole = network()
    sent = [(way, segment, forward) for way, segment, forward, *_ in edges]

    bbox = bbox_covering_edges(whole, [LatLonPoint(lat, lon)], [*sent, (999, 0, True)], 0.01)
    road = slice_rows(
        whole, ({}, {}), rows_in_bbox(whole, bbox.min_longitude, bbox.min_latitude, bbox.max_longitude, bbox.max_latitude),
    )

    assert {edge_row_of(whole, *edge) for edge in sent} <= set(road.rows.tolist())


def test_the_materials_and_road_classes_of_a_slice_follow_its_rows():
    """区分は取込範囲全体の事実から決め、切り出した区間の材料へ同じ行で足す。"""
    whole = network()
    classes = road_class_columns(whole, road_classes({"k": classification({"is_y": [fact_is("cat_a", "y")]})}))
    road = slice_rows(whole, classes, rows_in_bbox(whole, 139.015, 34.99, 139.11, 35.01))

    columns = material_arrays_of(road, TUNED).columns

    ways = [int(whole.edge_way_id[row]) for row in road.rows]
    assert dict(zip(ways, columns["num_a"].tolist(), strict=True)) == {20: 20.0, 30: 30.0}
    assert {way: columns["cat_a"].value_at(i) for i, way in enumerate(ways)} == {20: "y", 30: None}
    assert {way: columns[class_material_id("k")].value_at(i) for i, way in enumerate(ways)} == {20: "is_y", 30: None}


def test_the_numeric_means_are_the_distance_weighted_means_of_the_whole_network():
    """欠けを埋める数値の材料の平均は取込範囲全体の距離で重みを付けたもの（値の無い区間を除く）。"""
    whole = network()

    # 区間の長さは経度の差に比べて4:4:10:20:20（同じ緯度の上）。num_aは0〜40。勾配は道20と道30の1区間目だけ値が無い。
    # 勾配を長さで重みづけた和は区間の登りの和で、道10の両向きは打ち消し合い、道30の2区間目の3mだけが残る。
    assert whole.numeric_means == pytest.approx({
        "num_a": (10 * 4 + 20 * 10 + 30 * 20 + 40 * 20) / 58,
        GRADIENT_PERCENT: 3.0 * 100 / sum(whole.distance_m[edge_row_of(whole, *edge)]
                                          for edge in ((10, 0, True), (10, 0, False), (30, 1, True))),
    }, rel=1e-4)


def test_the_elevation_attribute_reads_the_average_grade_from_the_material_and_the_steepest_slopes():
    whole = network()
    row = edge_row_of(whole, 10, 0, True)
    grade = 12.0 / whole.distance_m[row] * 100  # 道10は両端の2点だけの一様な坂で、平均も一番急な所も同じ勾配

    attribute = elevation_attribute(whole, row, "10:0:f")

    assert attribute is not None
    assert attribute.model_dump() == {
        "edge_id": "10:0:f",
        "start_elevation_m": 10.0,
        "end_elevation_m": 22.0,
        "elevation_gain_m": 12.0,
        "elevation_loss_m": 0.0,
        "average_grade": pytest.approx(grade),
        "steepest_gain_percent": pytest.approx(grade),
        "steepest_loss_percent": 0.0,
    }


def test_the_reverse_direction_reads_the_same_ground_the_other_way():
    """逆向きの行の要約は、同じ地形を逆に走った値（始まりと終わり・登りと下り・一番急な登りと下りの入れ替えと、勾配の符号）。"""
    whole = network()
    row = edge_row_of(whole, 10, 0, False)
    grade = 12.0 / whole.distance_m[row] * 100

    attribute = elevation_attribute(whole, row, "10:0:b")

    assert attribute is not None
    assert attribute.model_dump() == {
        "edge_id": "10:0:b",
        "start_elevation_m": 22.0,
        "end_elevation_m": 10.0,
        "elevation_gain_m": 0.0,
        "elevation_loss_m": 12.0,
        "average_grade": pytest.approx(-grade),
        "steepest_gain_percent": 0.0,
        "steepest_loss_percent": pytest.approx(grade),
    }


def test_grades_missing_in_the_arrays_are_none_in_the_attribute():
    whole = network()
    attribute = elevation_attribute(whole, edge_row_of(whole, 20, 0, True), "20:0:f")

    assert attribute is not None
    assert attribute.average_grade is None


def test_both_directions_of_an_edge_read_one_shape_and_profile_in_the_order_they_ride():
    """区間の形と断面の点は区間ごとに1回だけ持ち、逆向きの行は逆順に読み、断面の位置を終わりから測り直す。"""
    whole = network()

    forward, backward = (edge_row_of(whole, 10, 0, direction) for direction in (True, False))

    assert edge_shape(whole, forward) == [[35.0, 139.0], [35.0, 139.004]]
    assert edge_shape(whole, backward) == [[35.0, 139.004], [35.0, 139.0]]
    assert edge_profile(whole, forward) == ((0.0, 10.0), (1.0, 22.0))
    assert edge_profile(whole, backward) == ((0.0, 22.0), (1.0, 10.0))
    assert edge_profile(whole, edge_row_of(whole, 30, 0, True)) == ()  # 標高の無い区間は点を持たない


@pytest.mark.parametrize(("edges", "longitudes", "elevations"), [
    ([(10, 0, True), (10, 0, False)], [139.0, 139.004, 139.0], [10.0, 22.0, 10.0]),
    ([(30, 0, True), (30, 1, True)], [139.1, 139.12, 139.14], [7.0, 7.0, 10.0]),
    ([(30, 0, True)], [139.1, 139.12], [np.nan, np.nan]),
], ids=["行って戻る", "標高の無い区間は隣と結ぶ", "どこにも標高が無い"])
def test_the_shape_of_a_path_follows_the_ride_and_carries_the_elevation(edges, longitudes, elevations):
    whole = network()

    latitude, longitude, elevation_m = shape_along(whole, np.array([edge_row_of(whole, *edge) for edge in edges]))

    assert latitude == pytest.approx([35.0] * len(longitudes))
    assert longitude == pytest.approx(longitudes)
    assert elevation_m == pytest.approx(elevations, abs=1e-3, nan_ok=True)


def test_a_rise_between_the_points_of_the_shape_is_kept():
    whole = network()
    row = edge_row_of(whole, 10, 0, False)
    position = whole.profile_position.copy()
    position[whole.edge_profile_start[row] + 1] = 0.25  # 道の順に4分の1の所で、標高22m

    _, longitude, elevation_m = shape_along(replace(whole, profile_position=position), np.array([row]))

    assert longitude == pytest.approx([139.004, 139.001, 139.0])
    assert elevation_m == pytest.approx([22.0, 22.0, 10.0], abs=1e-3)


@pytest.mark.parametrize(
    ("way", "segment", "forward", "found"),
    [
        (10, 0, False, True),
        (30, 1, True, True),
        (20, 0, False, False),  # 一方通行の逆向き
        (15, 0, True, False),  # 取込範囲に無い道
        (10, 2 * 2**16, True, False),  # 区間番号が鍵の桁を超え、鍵が道20の区間0に重なる
    ],
)
def test_an_edge_is_found_by_its_way_segment_and_direction(way, segment, forward, found):
    whole = network()
    row = edge_row_of(whole, way, segment, forward)

    assert (None if row is None else _direction(whole, row)) == ((way, segment, forward) if found else None)


def test_only_an_edge_whose_shape_gives_no_bearing_faces_from_its_start_node_to_its_end_node():
    """端のそばの向きが形から決まらない（NaNの）区間だけを始点の頂点から終点の頂点を見た向きで埋め、形から決まった向きは残す。"""
    lat, lon = np.array([35.0, 35.0, 35.001]), np.array([139.0, 139.001, 139.0])

    bearing = filled_bearings(np.array([10.0, np.nan]), lat, lon, np.array([0, 0]), np.array([2, 1]))

    assert bearing[0] == 10.0
    assert bearing[1] == pytest.approx(90.0, abs=0.01)  # 東の頂点へ向かう


#: 東へ一直線に並ぶ道1（区間0・1）と道2（区間0）と、そこへ当てた台帳の写しの規制。道1区間0の一方通行は道の形の向き（東行き）に
#: 効き、通行止めは両向きに効く。曲がる所の規制は道1区間1から道2区間0へ入るときだけ効く。
_REFERENCE_NOTES = (("一方通行", "いつも", "edge"), ("通行止め", "月〜金 7:30〜9:00", "edge"), ("指定方向外進行禁止", "いつも", "turn"))
_REFERENCES = ReferenceRegulations(
    hit_way=np.array([1, 1, 1, 1]), hit_segment=np.array([0, 0, 1, 1]), hit_forward=np.array([1, HIT_BOTH_WAYS, HIT_BOTH_WAYS, 1]),
    hit_exit_way=np.array([-1, -1, -1, 2]), hit_exit_segment=np.array([-1, -1, -1, 0]), hit_note=np.array([0, 1, 1, 2]),
    notes=_REFERENCE_NOTES)
#: 規制ごとの、地図で指す所（緯度, 経度）と向きと出る向き。一方通行は区間の真ん中で、走れる西向き。通行止めは道の全体に効くので
#: 指す所を持たない。曲がる所の規制は道2へ入る交差点で、東へ入って東へ出る。
_REFERENCE_PLACES = ((35.0, 139.0005, 270.0, None), (None, None, None, None), (35.0, 139.002, 90.0, 90.0))


@pytest.mark.parametrize(("path", "ridden", "pressed"), [
    ([(1, 0, True), (1, 1, True), (2, 0, True)], [(0, 1), (1, 2), ()], [(0, 1), (1, 2), ()]),
    ([(2, 0, False), (1, 1, False), (1, 0, False)], [(), (1,), (1,)], [(), (1, 2), (0, 1)]),
], ids=["一方通行の向きに走り、規制のある曲がる先へ入る", "逆向きに走り、曲がる先へは入らない"])
def test_the_reference_regulations_along_roads_follow_the_way_they_are_ridden(path, ridden, pressed):
    """ルートの区間（`directed`）は、走る向きに効く規制と、ルートが実際に曲がる所の規制だけを数える——正しい向きに走る一方通行や
    曲がらない交差点の規制を出すと、ルートが規制を破るように読める。押した道は、向きが決まらないので全部を数える。同じ規制は1つ。
    指す所と向きは、どちら向きの行から読んでも同じ——地図の印は道のどちら向きの小窓でも、同じ所で同じ向きを指す。"""
    network = road_network({1: (35.0, 139.000), 2: (35.0, 139.001), 3: (35.0, 139.002), 4: (35.0, 139.003)},
                           {(1, 0): (1, 2), (1, 1): (2, 3), (2, 0): (3, 4)}, references=_REFERENCES)
    rows = [edge_row_of(network, way, segment, forward) for way, segment, forward in path]

    for directed, expected in ((True, ridden), (False, pressed)):
        found = regulation_notes_along(network, rows, directed=directed)
        assert [tuple((note.label, note.when, note.place.value) for note in notes) for notes in found] == [
            tuple(_REFERENCE_NOTES[note] for note in notes) for notes in expected]
        for notes, numbers in zip(found, expected, strict=True):
            for note, number in zip(notes, numbers, strict=True):
                latitude, longitude, bearing, exit_bearing = _REFERENCE_PLACES[number]
                assert (note.latitude, note.longitude, note.exit_bearing_deg) == (
                    pytest.approx(latitude), pytest.approx(longitude), exit_bearing)
                assert note.bearing_deg == (None if bearing is None else pytest.approx(bearing, abs=1))


#: `_REFERENCES`と同じ道へ当てた、ルートが従う規制。道1区間0の一方通行は台帳の写しと同じで、道1区間1から道2区間0への
#: 指定方向外進行禁止は台帳の写しと効く時が違う。
_FOLLOWED = NetworkRegulations(
    regulation_count=2, regulation_kind=np.array([REGULATION_KINDS.index(RegulationKind.ONE_WAY),
                                                  REGULATION_KINDS.index(RegulationKind.TURN_PROHIBITION)]),
    hit_way=np.array([1]), hit_segment=np.array([0]), hit_regulation=np.array([0]), hit_forward=np.array([1]),
    slot_regulation=np.array([0, 1]),
    slot_values=np.array([RegulationSlot(True).as_values(), RegulationSlot(True, hours_from=7 * 60, hours_to=9 * 60).as_values()],
                         dtype=np.int16),
    turns=np.array([[1, 1, 1, 2, 0, 1]]))


@pytest.mark.parametrize(("path", "directed", "expected"), [
    ([(1, 0, True), (1, 1, True), (2, 0, True)], True, [
        (("一方通行", "いつも", True), ("一方通行", "いつも", False), ("通行止め", "月〜金 7:30〜9:00", False)),
        (("指定方向外進行禁止", "7:00〜9:00", True), ("通行止め", "月〜金 7:30〜9:00", False),
         ("指定方向外進行禁止", "いつも", False)),
        ()]),
    ([(1, 0, False)], False, [
        (("一方通行", "いつも", True), ("一方通行", "いつも", False), ("通行止め", "月〜金 7:30〜9:00", False))]),
], ids=["ルートの区間", "逆向きの行から押した道"])
def test_the_regulations_the_route_follows_and_the_reference_ones_form_one_list(path, directed, expected):
    """ルートが従う規制は台帳の写しの参考の規制と同じ向き・曲がる先の決まりで1つの並びに入り、ルートが従う側から先に並ぶ。
    台帳の写しと同じ規制は、ルートが従うかのほかが同じ1件になる——指す所や文が違えば、ルートが従う1件にまとめられず、同じ規制が
    参考の札の有り無しで2行に並ぶ。"""
    network = road_network({1: (35.0, 139.000), 2: (35.0, 139.001), 3: (35.0, 139.002), 4: (35.0, 139.003)},
                           {(1, 0): (1, 2), (1, 1): (2, 3), (2, 0): (3, 4)}, regulations=_FOLLOWED, references=_REFERENCES)
    rows = [edge_row_of(network, way, segment, forward) for way, segment, forward in path]

    found = regulation_notes_along(network, rows, directed=directed)

    assert [tuple((note.label, note.when, note.followed) for note in notes) for notes in found] == expected
    one_ways = [note.model_copy(update={"followed": True}) for note in found[0] if note.label == "一方通行"]
    assert one_ways[0] == one_ways[1]

"""地図のフィーチャーの材料を道路網の配列から引くこと（`domain/road_features.py: feature_materials`）と、路面タイルのフィーチャーと
地図の線の層の値（`domain/road_features.py: road_surface_features`）、押した道の小窓へ出す時刻の材料と辿れる向き
（`domain/road_features.py: materials_at`・`domain/road_features.py: travel_rows`）とタイルの名前の材料
（`domain/feature_materials.py: FeatureMaterials.tile_properties`）。

道路網は`tests/road_network_fixture.py`。東西に並ぶ道10（2区間）と道20（1区間）がある。

ここで見ないもの:
- 路面タイルの形と、焼いた値が鍵のフィーチャーへ載ること → `test_road_tile_sql.py`。区間の選び方とつなぎ方 →
  `test_map_features.py`
- 配列に材料を読み込むこと → `test_road_network_store.py`
"""

from datetime import datetime

import numpy as np
import pytest

from app.domain.attributes import CategoricalColumn
from app.domain.feature_materials import FeatureMaterials
from app.domain.hard_filters import HARD_FILTER_PROPERTY
from app.domain.legal_rules import DIRECTED_PROHIBITED_RULES
from app.domain.material_catalog import (
    ELEVATION_GAIN_PER_KM,
    GRADIENT_PERCENT,
    HIGHWAY,
    MATERIAL_CATALOG,
    ONEWAY,
    PAID_PREMISES,
)
from app.domain.region import ROAD_SURFACE_ALL_WAYS_MIN_ZOOM, ROAD_TILE_MAX_ZOOM
from app.domain.drawn_roads import HIGHWAY_PROPERTY, ONE_WAY_AGAINST, ONE_WAY_ALONG, ONE_WAY_PROPERTY
from app.domain.road_features import (
    feature_materials,
    map_edges,
    materials_at,
    road_surface_features,
    travel_rows,
)
from app.domain.road_classes import EMPTY_ROAD_CLASSES
from app.domain.road_conditions import TRUE_FACT_VALUE
from app.domain.road_network import rows_in_bbox
from app.domain.road_network_build import HIT_BOTH_WAYS, NetworkRegulations
from app.domain.time_zone import JST
from app.domain.traffic_regulation import (
    BICYCLE_PROHIBITED,
    REGULATION_KINDS,
    RegulationKind,
    RegulationSlot,
)
from tests.road_class_fixture import classification, fact_is, map_layer, road_classes
from tests.road_network_fixture import road_network

#: 道10の2区間（東へ約91m・約273m）と、道20。どれも北緯35度の上。
_COORDINATES = {1: (35.0, 139.000), 2: (35.0, 139.001), 3: (35.0, 139.004), 4: (35.0, 139.005), 5: (35.0, 139.006)}
_SEGMENTS = {(10, 0): (1, 2), (10, 1): (2, 3), (20, 0): (4, 5)}
#: どの区間も含む範囲。
_ALL = (138.9, 34.9, 139.1, 35.1)


def _by_edge(values: dict[tuple[int, int], object]):
    return lambda rows: [values.get((int(w), int(s))) for w, s in zip(rows.way, rows.segment, strict=True)]


def _materials(network) -> FeatureMaterials:
    edges, _ = map_edges(network, ROAD_TILE_MAX_ZOOM, rows_in_bbox(network, *_ALL), EMPTY_ROAD_CLASSES, whole_ways=False)
    return feature_materials(network, edges.keys, edges.shape_rows)


def _values(materials: FeatureMaterials, material_id: str) -> dict:
    column = materials.columns[material_id]
    if isinstance(column, CategoricalColumn):
        return {key: column.value_at(row) for row, key in enumerate(materials.feature_keys)}
    return {key: None if np.isnan(value) else float(value) for key, value in zip(materials.feature_keys, column.tolist())}


def _painted(network, definitions, at=None, z=ROAD_TILE_MAX_ZOOM, box=_ALL) -> dict[str, dict[str, str]]:
    return road_surface_features(network, z, rows_in_bbox(network, *box), definitions, at)[1]


#: 道40は東へ2区間（どちらも約91m）。区間0は両向きで10m登り、区間1は逆向き（西）にしか走れない一方通行で、東へ20m登る。
_SLOPE_COORDINATES = {6: (35.0, 139.010), 7: (35.0, 139.011), 8: (35.0, 139.012)}
_SLOPE_SEGMENTS = {(40, 0): (6, 7), (40, 1): (7, 8)}


def test_the_values_are_read_in_the_direction_the_road_is_drawn_even_where_it_runs_only_against_it():
    """地図・小窓・書き出しの値は、どれも道の向き（形の始点から終点）に走った値。逆向きにしか走れない一方通行の区間は、走れる向き
    の行しか持たないので、勾配の符号を返し、登りの量はその行の下りの量を読む——読み替えないと、東へ登る道が区間ごとに登りと下りに
    分かれて描かれる。"""
    network = road_network(_SLOPE_COORDINATES, _SLOPE_SEGMENTS, backward=[(40, 1)],
                           elevation_of={(40, 0): (0.0, 10.0), (40, 1): (10.0, 30.0)},
                           numeric={ELEVATION_GAIN_PER_KM: lambda rows: np.full(len(rows.way), np.nan)})
    km = float(network.distance_m[0]) / 1000.0

    materials = _materials(network)

    assert _values(materials, GRADIENT_PERCENT) == pytest.approx({"40-0": 1.0 / km, "40-1": 2.0 / km}, rel=1e-3)
    assert _values(materials, ELEVATION_GAIN_PER_KM) == pytest.approx({"40-0": 10.0 / km, "40-1": 20.0 / km}, rel=1e-3)


def test_the_layer_values_of_a_road_surface_tile_are_served_per_feature_without_roads_outside_every_class():
    """地図はフィーチャーごとの層の値で道の線を塗り、0次ハードフィルタに当たる道を「通らない」の色で塗る。区分の外の道の層を
    載せると、地図はその道を区分の色で塗れない値として受け取る。"""
    definitions = road_classes({"k": classification({"is_a": [fact_is("cat_a", "a")]})}, map_layers={"k": map_layer()})
    network = road_network(_COORDINATES, _SEGMENTS, categorical={
        "cat_a": _by_edge({(10, 0): "a", (10, 1): "b"}), "motorroad": _by_edge({(20, 0): "yes"})})

    assert _painted(network, definitions) == {"10-0": {"k": "is_a"}, "20-0": {HARD_FILTER_PROPERTY: "motorway"}}


#: 道30は東へ5区間（どれも約91m）。区間2だけが通行止め、区間3だけが自動車専用道路、区間4だけが入場料の要る園の中。区間0は降りて押せる柵、
#: 区間1は鍵のかかった門を持つ。
_PARTIAL_COORDINATES = {30 + node: (35.0, 139.000 + node * 0.001) for node in range(6)}
_PARTIAL_SEGMENTS = {(30, segment): (30 + segment, 31 + segment) for segment in range(5)}


@pytest.mark.parametrize("z", range(ROAD_SURFACE_ALL_WAYS_MIN_ZOOM, ROAD_TILE_MAX_ZOOM + 1))
def test_a_rule_on_a_part_of_a_road_is_drawn_only_on_that_part_at_every_zoom(z):
    """通行禁止は、当たる区間だけに付き、どのズームでも同じ範囲に出る（道1本にまとめると、1区間の通行止めが道全体の縞になる）。
    値の同じ続いた区間は1本につなぐ。"""
    network = road_network(_PARTIAL_COORDINATES, _PARTIAL_SEGMENTS, numeric={
        PAID_PREMISES: lambda rows: [float((int(w), int(s)) == (30, 4)) for w, s in zip(rows.way, rows.segment, strict=True)]},
        categorical={
        RegulationKind.TRAFFIC_CLOSURE.value: _by_edge({(30, 2): BICYCLE_PROHIBITED}), "motorroad": _by_edge({(30, 3): "yes"})},
        dismount_points={(30, 0): [(0.5, "cycle_barrier")], (30, 1): [(0.5, "locked")]})

    features, values = road_surface_features(network, z, rows_in_bbox(network, *_ALL), road_classes({}), None)

    assert features.keys == ("30-0", "30-1", "30-2", "30-3", "30-4")
    assert values == {"30-1": {HARD_FILTER_PROPERTY: "closing_point"}, "30-2": {HARD_FILTER_PROPERTY: "closure"},
                      "30-3": {HARD_FILTER_PROPERTY: "motorway"}, "30-4": {HARD_FILTER_PROPERTY: "paid_premises"}}


def test_a_network_without_segments_has_no_features():
    """区間を1本も持たない道路網（取込の直後）でも、タイルのフィーチャーを選ぶと空になる。"""
    network = road_network({}, {})

    features, values = road_surface_features(network, ROAD_TILE_MAX_ZOOM, rows_in_bbox(network, *_ALL), road_classes({}), None)

    assert (features.keys, values) == ((), {})


def test_the_popup_shows_the_values_by_their_tile_names_and_only_true_flags():
    """小窓は無い値を「値なし」として読むので、値の無い材料と非該当の真偽は出さない。"""
    flag, kind = (next(material for material, spec in MATERIAL_CATALOG.items() if spec.dtype == dtype and spec.tile_property)
                  for dtype in ("boolean", "categorical"))
    materials = FeatureMaterials(feature_keys=("1", "2"), columns={
        flag: np.array([1.0, 0.0]), kind: CategoricalColumn.encode(["a", None]),
    })

    assert [materials.tile_properties(row) for row in range(2)] == [
        {MATERIAL_CATALOG[flag].tile_property: True, MATERIAL_CATALOG[kind].tile_property: "a"}, {}]


def test_a_time_paints_the_roads_a_timed_regulation_reaches_by_the_regulations_active_then():
    """時刻を渡すと、規制の当たる区間の区分はその時刻に効く規制で決まる。道10の長い区間だけに昼の規制が当たり、効かない時刻には
    道10の区間がつながる。"""
    daytime = RegulationSlot(True, hours_from=8 * 60, hours_to=20 * 60)
    regulations = NetworkRegulations(
        regulation_count=1, regulation_kind=np.full(1, REGULATION_KINDS.index(RegulationKind.TRAFFIC_CLOSURE)), hit_way=np.array([10]), hit_segment=np.array([1]), hit_regulation=np.array([0]), hit_forward=np.full(1, HIT_BOTH_WAYS),
        slot_regulation=np.array([0]), slot_values=np.array([daytime.as_values()], dtype=np.int16))
    network = road_network(_COORDINATES, _SEGMENTS, regulations=regulations)
    definitions = road_classes({"k": classification({"closed": [fact_is(RegulationKind.TRAFFIC_CLOSURE.value, BICYCLE_PROHIBITED)]})},
                               map_layers={"k": map_layer()})

    def painted(hour: int) -> tuple[tuple[str, ...], dict[str, dict[str, str]]]:
        features, values = road_surface_features(network, ROAD_TILE_MAX_ZOOM, rows_in_bbox(network, *_ALL), definitions,
                                                 datetime(2026, 11, 24, hour, tzinfo=JST))
        return features.keys, values

    # 自転車も禁止の規制が効く道は、その時刻だけ0次ハードフィルタにも当たる（地図は縞で示す）。
    closed = {"k": "closed", HARD_FILTER_PROPERTY: "closure"}
    assert painted(9) == (("10-0", "10-1", "20-0"), {"10-1": closed})
    assert painted(21) == (("10-0-1", "20-0"), {})


def test_a_one_way_road_carries_the_direction_the_route_can_follow():
    """一方通行の道は、生成が辿れる向き（道路網の配列の有向の行）を載せ、地図はその向きに山形を描く。道10の区間0は道の向きだけ、
    区間1は逆向きだけに走れる。道20は一方通行だが自転車が通れない（0次ハードフィルタ）ので、生成は辿らず、向きを載せない。道の
    種別は、地図が背景の地図の道の幅を引くために載せる。"""
    flags = {(10, 0): 1.0, (10, 1): 1.0, (20, 0): 1.0}
    network = road_network(
        _COORDINATES,
        _SEGMENTS,
        oneway=[(10, 0), (20, 0)],
        backward=[(10, 1)],
        numeric={ONEWAY: lambda rows: [flags[(int(w), int(s))] for w, s in zip(rows.way, rows.segment, strict=True)]},
        categorical={
            HIGHWAY: lambda rows: ["residential"] * len(rows.way),
            "motorroad": lambda rows: ["yes" if int(w) == 20 else None for w in rows.way],
        },
    )

    road = {HIGHWAY_PROPERTY: "residential"}
    assert _painted(network, road_classes({})) == {
        "10-0": {**road, ONE_WAY_PROPERTY: ONE_WAY_ALONG},
        "10-1": {**road, ONE_WAY_PROPERTY: ONE_WAY_AGAINST},
        "20-0": {**road, HARD_FILTER_PROPERTY: "motorway"},
    }


def test_a_one_way_regulation_on_a_road_both_ways_carries_the_direction_it_leaves_open():
    """物理では両方向に走れる道10に、一日中自転車も対象の一方通行が区間0は逆向き、区間1は道の向きを塞いで当たる。地図は、規制が
    開けておく向きに山形を描く——物理の行だけで数えると両向きに見え、向きを載せない。"""
    regulations = NetworkRegulations(
        regulation_count=1, regulation_kind=np.full(1, REGULATION_KINDS.index(RegulationKind.ONE_WAY)),
        hit_way=np.array([10, 10]), hit_segment=np.array([0, 1]), hit_regulation=np.array([0, 0]),
        hit_forward=np.array([0, 1]), slot_regulation=np.array([0]),
        slot_values=np.array([RegulationSlot(True).as_values()], dtype=np.int16))
    network = road_network(_COORDINATES, _SEGMENTS, regulations=regulations,
                           numeric={ONEWAY: lambda rows: [1.0] * len(rows.way)},
                           categorical={HIGHWAY: lambda rows: ["residential"] * len(rows.way)})

    assert {key: value.get(ONE_WAY_PROPERTY) for key, value in _painted(network, road_classes({})).items()} == {
        "10-0": ONE_WAY_ALONG, "10-1": ONE_WAY_AGAINST, "20-0": None}


def _timed_one_ways(*hit_forward: int) -> NetworkRegulations:
    """道10の区間0に、昼（8:00〜20:00）だけ自転車も対象の一方通行が`hit_forward`の向きごとに1件ずつ当たる規制。"""
    daytime = RegulationSlot(True, hours_from=8 * 60, hours_to=20 * 60).as_values()
    count = len(hit_forward)
    return NetworkRegulations(
        regulation_count=count, regulation_kind=np.full(count, REGULATION_KINDS.index(RegulationKind.ONE_WAY)),
        hit_way=np.full(count, 10), hit_segment=np.zeros(count, dtype=np.int64), hit_regulation=np.arange(count),
        hit_forward=np.array(hit_forward), slot_regulation=np.arange(count),
        slot_values=np.array([daytime] * count, dtype=np.int16))


def _seen_at(network, definitions, at: datetime | None) -> tuple[dict[str, dict[str, str]], list[float], list[bool]]:
    """時刻`at`の地図の層の値と、押した道の小窓が出す一方通行の材料と、区間ごとの辿れる向き（順・逆の順に並べる）。"""
    edges, _ = map_edges(network, ROAD_TILE_MAX_ZOOM, rows_in_bbox(network, *_ALL), definitions, whole_ways=False)
    travel = travel_rows(network, edges, at)
    along, against = travel.directions()
    materials = materials_at(feature_materials(network, edges.keys, edges.shape_rows), travel)
    return (_painted(network, definitions, at), np.asarray(materials.columns[ONEWAY]).tolist(),
            [*along.tolist(), *against.tolist()])


def test_a_timed_one_way_regulation_makes_the_road_one_way_only_while_it_applies():
    """物理では両方向に走れる道10の区間0に、昼だけ自転車も対象の一方通行が逆向きを塞いで当たる。時刻を選んだ地図は、効く時刻だけ
    開けておく向きに山形を描き、押した道の小窓も一方通行で逆向きを辿れないと出す。時刻を選ばない地図と効かない時刻は、両方向の
    道のまま。道の区分は一方通行の材料の一日中の値で決める——時刻の値で決めると、同じ時刻のルートの生成（一日中の値で区分を決める）
    と地図で同じ道が違う区分になる。"""
    network = road_network(_COORDINATES, _SEGMENTS, regulations=_timed_one_ways(0),
                           numeric={ONEWAY: lambda rows: [0.0] * len(rows.way)},
                           categorical={HIGHWAY: lambda rows: ["residential"] * len(rows.way)})
    definitions = road_classes({"k": classification({"one_way": [fact_is(ONEWAY, TRUE_FACT_VALUE)]})},
                               map_layers={"k": map_layer()})
    road = {HIGHWAY_PROPERTY: "residential"}

    open_both_ways = ({"10-0-1": road, "20-0": road}, [0.0, 0.0, 0.0], [True] * 6)
    assert _seen_at(network, definitions, datetime(2026, 11, 24, 9, tzinfo=JST)) == (
        {"10-0": {**road, ONE_WAY_PROPERTY: ONE_WAY_ALONG}, "10-1": road, "20-0": road}, [1.0, 0.0, 0.0],
        [True, True, True, False, True, True])
    assert _seen_at(network, definitions, datetime(2026, 11, 24, 21, tzinfo=JST)) == open_both_ways
    assert _seen_at(network, definitions, None) == open_both_ways


def test_a_road_both_ways_closed_by_one_way_regulations_is_drawn_as_impassable_while_they_apply():
    """道10の区間0に、昼だけ効く逆の向きの一方通行が2件当たる。昼は区間を両向きとも辿れないので、地図は0次ハードフィルタの道と
    同じに通れない道として描き（名前は塞ぐ向きの通行禁止）、向きの山形は描かない。夜は両方向の道のまま。"""
    network = road_network(_COORDINATES, _SEGMENTS, regulations=_timed_one_ways(0, 1),
                           numeric={ONEWAY: lambda rows: [0.0] * len(rows.way)},
                           categorical={HIGHWAY: lambda rows: ["residential"] * len(rows.way)})
    road = {HIGHWAY_PROPERTY: "residential"}

    assert _seen_at(network, road_classes({}), datetime(2026, 11, 24, 9, tzinfo=JST)) == (
        {"10-0": {**road, HARD_FILTER_PROPERTY: next(iter(DIRECTED_PROHIBITED_RULES))}, "10-1": road, "20-0": road},
        [0.0, 0.0, 0.0], [False, True, True, False, True, True])
    assert _seen_at(network, road_classes({}), datetime(2026, 11, 24, 21, tzinfo=JST)) == (
        {"10-0-1": road, "20-0": road}, [0.0, 0.0, 0.0], [True] * 6)

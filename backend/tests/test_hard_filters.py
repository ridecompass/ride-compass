"""`domain/hard_filters.py`——いつも除く道・リクエストの避け方から、探索で除く区間と割り増す区間を決める判断。

ここで見ないもの:
- 避け方の段を、今の区分の行へ揃える規則 → `test_road_avoidance.py`
- 区分に道を振り分ける式 → `test_road_classes.py`
- いつも除く道が経路の組み立てから効くこと → `test_route_generation_behavior.py`
"""

import numpy as np
import pytest

from app.domain.attributes import CategoricalColumn, EdgeMaterialColumns
from app.domain.search_materials import ColumnsOrEmpty, build_search_materials
from app.domain.hard_filters import compute_search_exclusion
from app.domain.material_catalog import GRADIENT_PERCENT
from app.domain.road_classes import EMPTY_ROAD_CLASSES, class_columns, class_material_id
from app.domain.road_avoidance import avoidance_rows, level_multipliers, resolve_road_avoidance
from app.domain.traffic_regulation import BICYCLE_PROHIBITED, RegulationKind
from app.domain.wind_height import WindHeights
from tests.profile_fixture import grade_spans
from tests.tuning_fixture import TUNED


def edge(facts: dict[str, str] | None = None) -> EdgeMaterialColumns:
    """平らな勾配と、分類の事実（材料のid→値。区分の列もここへ書く）だけを持つ区間1本。"""
    nan = np.full(1, np.nan)
    facts = facts or {}
    return EdgeMaterialColumns(
        columns={GRADIENT_PERCENT: np.zeros(1), **{m: CategoricalColumn.encode([v]) for m, v in facts.items()}},
        distance_m=np.full(1, 100.0), bearing_deg=nan, mid_lat=nan, mid_lon=nan,
        elevation_spans=grade_spans(np.zeros(1), np.full(1, 100.0)),
        wind_heights=WindHeights(lambda _grid: np.ones((1, 2)), np.zeros(1, dtype=np.int64),
                                 lambda: np.zeros(1, dtype=bool)),
    )


MULTIPLIERS = level_multipliers(TUNED)


@pytest.mark.parametrize(
    ("levels", "excluded", "scaled_by", "deciding"),
    [
        ({"kind.national": "pass"}, False, "pass", None),
        ({"kind.national": "avoid"}, False, "avoid", ("kind.national", "avoid")),
        ({"kind.national": "exclude"}, True, "pass", ("kind.national", "exclude")),
        # 1つの道が2つの行に当たれば倍率の大きい方: 「通る」は何も指定していない扱いで、避ける側は好む側より大きい。
        ({"kind.national": "pass", "surface.gravel": "prefer"}, False, "prefer", ("surface.gravel", "prefer")),
        ({"kind.national": "avoid", "surface.gravel": "prefer"}, False, "avoid", ("kind.national", "avoid")),
        ({"kind.national": "slight_prefer", "surface.gravel": "prefer"}, False, "slight_prefer",
         ("kind.national", "slight_prefer")),
        # 同じ段の行がいくつも当たれば、先の行が決めた行になる。
        ({"kind.national": "avoid", "surface.gravel": "avoid"}, False, "avoid", ("kind.national", "avoid")),
    ],
)
def test_the_largest_multiplier_of_the_rows_of_a_road_decides_how_its_segments_are_searched(levels, excluded, scaled_by, deciding):
    """「通らない」を選んでも国道を通る・「通る」を選んでも国道を避けると、選んだ避け方が探索に効かない。"""
    matrix = build_search_materials(
        edge(facts={class_material_id("kind"): "national", class_material_id("surface"): "gravel"}), {}, (),
        EMPTY_ROAD_CLASSES)

    masks = compute_search_exclusion(matrix, {**levels, "kind.local": "exclude", "other.national": "exclude"}, MULTIPLIERS)

    assert (masks.excluded.tolist(), masks.cost_scale.tolist()) == ([excluded], [MULTIPLIERS[scaled_by]])
    # 区間の小窓が、ルートの脇の線の理由として出す行。
    assert masks.deciding_at(np.array([0])) == [deciding]


@pytest.mark.parametrize(("tags", "excluded"), [
    ({"highway": "motorway"}, True),
    ({"highway": "trunk", "motorroad": "yes"}, True),
    ({"highway": "trunk"}, False),
    ({"highway": "secondary", "bicycle": "no"}, True),
    ({"highway": "residential", "access": "private"}, True),
    ({"highway": "service", "vehicle": "no"}, True),
    ({"highway": "residential", "access": "no", "bicycle": "designated"}, False),
    ({"highway": "residential", "vehicle": "private", "bicycle": "dismount"}, True),
    ({"highway": "residential", "access": "destination"}, False),
], ids=["高速道路", "自動車専用道路", "標識の無い国道", "自転車通行禁止", "私道", "車両通行止め", "自転車を許す通行止め",
        "押して通る私道", "目的地へ行くときだけ通れる道"])
def test_only_the_roads_cyclists_may_not_ride_are_always_excluded(tags, excluded):
    """自動車専用道路・通行止め・私道を通るルートを作ると走れず、標識の無い国道や自転車を許す道まで外すと遠回りになる。"""
    matrix = build_search_materials(edge(facts=tags), {}, (), EMPTY_ROAD_CLASSES)

    assert compute_search_exclusion(matrix, {}, MULTIPLIERS).excluded.tolist() == [excluded]


@pytest.mark.parametrize(("closure", "one_way", "excluded", "scaled_by"), [
    ("avoid", "slight_avoid", False, "avoid"),
    ("pass", "exclude", True, "pass"),
    ("pass", "pass", False, "pass"),
])
def test_each_regulation_row_takes_effect_on_a_segment_under_two_regulations(closure, one_way, excluded, scaled_by):
    """通行止めの道を一方通行の逆向きに通る区間のように2つの規制が当たる区間にも、どちらの規制の行の段も効く（効かないと、
    「通らない」にした規制の道を通り、「通る」にした規制の道を通れない）。"""
    rows = {row.class_key: row.key for row in avoidance_rows(EMPTY_ROAD_CLASSES)}
    facts = {kind.value: CategoricalColumn.encode([BICYCLE_PROHIBITED])
             for kind in (RegulationKind.TRAFFIC_CLOSURE, RegulationKind.ONE_WAY)}
    materials = edge()
    materials.columns.update(class_columns(EMPTY_ROAD_CLASSES, ColumnsOrEmpty(facts, 1, EMPTY_ROAD_CLASSES), 1))
    matrix = build_search_materials(materials, {}, (), EMPTY_ROAD_CLASSES)
    levels = resolve_road_avoidance({rows["closure"]: closure, rows["one_way"]: one_way}, EMPTY_ROAD_CLASSES)

    masks = compute_search_exclusion(matrix, levels, MULTIPLIERS)

    assert (masks.excluded.tolist(), masks.cost_scale.tolist()) == ([excluded], [MULTIPLIERS[scaled_by]])

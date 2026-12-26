"""`domain/material_catalog.py`——材料の宣言と、宣言の判定。

入口は次のとおり。
- `MaterialSpec`: dtypeと噛み合わない宣言を断る・表示用の名前
- `check_material_catalog`: 材料を2通りに配る・押した道の窓の行の順が決まらないカタログを断る

カタログの中身は架空の材料（`num_a` 等）へ差し替えて与える。本番のカタログは、読み込みの時点で`check_material_catalog`を通る。

ここで見ないもの:
- 材料の値を求めるSQLが返す値 → `test_material_values.py`
- 材料を数値と分類の行列へ分けること → `test_road_graph_repository_contracts.py`
- 欠損率をDBで数えること・測らない材料の理由 → `test_material_coverage.py`・`test_material_catalog_routes.py`
- 一次属性の行に配る色 → `test_display_palette.py`
- 一次属性の表示の宣言の検証 → `test_registry.py`・`test_primary_attributes.py`
- 停止要因の点を地図でまとめるSQL（`stop_poi_map_group_sql`）→ タイルを焼くテスト（`test_road_graph_repository_contracts.py`）
- 材料の欠損割合を配るAPI → `test_material_catalog_routes.py`
"""

from contextlib import nullcontext

import pytest
from pydantic import ValidationError

from app.domain import material_catalog
from app.domain.material_catalog import MaterialDType, MaterialSpec, RoadFact
from app.domain.material_coverage_spec import CoverageExcluded, WayMaterialCoverageSpec
from app.domain.primary_attributes import PRIMARY_ATTRIBUTES

ATTR_A = PRIMARY_ATTRIBUTES[0]


def material(material_id: str, dtype: MaterialDType = "numeric", **fields) -> MaterialSpec:
    """中身がテストの主題でない材料を1つ作る。

    既定は型を満たすためだけの値（表示名はid・タイルに載せない・DBの道の列を読む・網羅の集計から外す）。
    DBに値を持たない材料（`source`が`db`でない）は値の式を持たない。見たい性質は呼び出し側が引数で書く。
    """
    db = fields.get("source", "db") == "db"
    return MaterialSpec(**{
        "material_id": material_id,
        "label": material_id,
        "description": "架空の材料",
        "dtype": dtype,
        "tile_property": None,
        "value_sql": f"w.{material_id}" if db else None,
        "coverage": CoverageExcluded(reason="架空", missing_semantics="definite"),
        **fields,
    })


WAY_UNKNOWN = WayMaterialCoverageSpec(missing_condition="w.x IS NULL", source="x", missing_semantics="unknown")
EXCLUDED = CoverageExcluded(reason="都度引く", missing_semantics="unknown")


def spec(material_id: str, dtype="numeric", coverage=WAY_UNKNOWN, **fields) -> MaterialSpec:
    """欠損の見方が不明な材料（網羅の集計の対象）。"""
    return material(material_id, dtype, coverage=coverage, **fields)


@pytest.mark.parametrize(
    "fields",
    [
        {"value_labels": {"a": "あ"}},  # 対訳は分類の値にだけ付く
        {"value_sql": None},  # DBが値を求めない静的材料は、全区間で値が欠ける
        {"source": "road_class", "value_sql": "w.x", "coverage": EXCLUDED},  # DBの列にも載り、区分の値と2つの出どころを持つ
        {"source": "road_class", "value_sql": None},  # DBに無い値の欠損率を数える
        # 地図の表示の軸は材料を一次属性の宣言そのもので照らすので、同じ`attr_id`の写しは表に無いものとして断る。
        {"primary_attribute": ATTR_A.model_copy()},
        {"dtype": "boolean", "not_applicable_values": frozenset({"no"})},  # 当てはまらない値は分類の値にだけ付く
        {"tile_property": "t", "road_fact": RoadFact(order=0)},  # 窓は数値を呼び名にも「あり」にもできない
        {"dtype": "boolean", "road_fact": RoadFact(order=0)},  # 窓は押した道の答えのタイルの名前の値を読む
    ],
)
def test_a_declaration_that_does_not_fit_its_dtype_or_source_is_refused(fields):
    with pytest.raises(ValidationError):
        spec("x", **fields)


@pytest.mark.parametrize(
    ("catalog_", "refused"),
    [
        pytest.param({"num_a": spec("num_b")}, True, id="鍵と材料のidが食い違う"),
        pytest.param(
            {"num_a": spec("num_a", tile_property="t"), "num_b": spec("num_b", tile_property="t")},
            True,
            id="同じタイルの列に2つの材料",
        ),
        pytest.param(
            {"bool_a": spec("bool_a", "boolean", tile_property="t", road_fact=RoadFact(order=0)),
             "bool_b": spec("bool_b", "boolean", tile_property="u", road_fact=RoadFact(order=0))},
            True,
            id="押した道の窓の行の順が同じ2つの材料",
        ),
        pytest.param(
            {"num_a": spec("num_a", tile_property="t"), "num_b": spec("num_b", tile_property="u")},
            False,
            id="材料ごとに1つの列",
        ),
    ],
)
def test_a_catalog_handing_out_a_material_two_ways_is_refused(catalog_, refused):
    with pytest.raises(ValueError) if refused else nullcontext():
        material_catalog.check_material_catalog(catalog_)

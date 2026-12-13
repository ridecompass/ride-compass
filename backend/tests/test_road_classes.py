"""区分に道を振り分ける式（`domain/road_classes.py: class_columns`）と、地図の線の層の値（`layer_columns`）と、
コードの宣言に無い名指しと、車道に付く区分の条件が道のタグのほかを読むこと（`undeclared_references`）を見る。

区分の型は表の行の写しで、表の制約が守る形はここで見ない（構造仕様15）。配る形は`test_road_class_catalog.py`、表との往復と
書く側で断ること（の受け渡し）は`test_road_class_admin_routes.py`が持つ。振り分けの事実の材料のidは性質だけを表す架空の名前を使い、
宣言に無い名指しは宣言の実在が関心なので本物の宣言から選ぶ。
"""

import numpy as np
import pytest

from app.domain.attributes import CategoricalColumn
from app.domain.tuning import BASE_CRR_ID
from app.domain.map_display import MAP_LAYER_CATEGORIES
from app.domain.material_catalog import MATERIAL_CATALOG
from app.domain.material_sql import reads_way_only
from app.domain.road_conditions import Condition, ConditionTerm
from app.domain.road_classes import (
    NO_DATA_VALUE,
    RoadClassDefinitions,
    class_columns,
    class_material_id,
    layer_columns,
    undeclared_references,
)
from app.domain.search_materials import ColumnsOrEmpty
from tests.road_class_fixture import classification, fact_is, map_layer, road_classes

# 区間は順に: 分類の値なし・a・b、真偽の真・偽・値なしを、同じ並びで持つ。
COLUMNS = {"cat_a": CategoricalColumn.encode([None, "a", "b"]), "bool_a": np.array([1.0, 0.0, np.nan])}
N = 3


def _term(values: list[str], negated: bool = False, matches_absent: bool = False) -> ConditionTerm:
    return ConditionTerm(fact_values=values, negated=negated, matches_absent=matches_absent)


def _classes(**conditions_by_class: list[Condition]) -> list[str | None]:
    """区分の鍵→条件の分け方1つで、区間ごとに入る区分の鍵。"""
    definitions = road_classes({"k": classification(conditions_by_class)})
    column = class_columns(definitions, ColumnsOrEmpty(COLUMNS, N, definitions), N)[class_material_id("k")]
    return [column.value_at(i) for i in range(N)]


@pytest.mark.parametrize(
    ("fact_key", "term", "expected"),
    [
        # 分類の事実: 値の一覧に当たる道だけ。値なしは事実なし。
        ("cat_a", _term(["a"]), [None, "c", None]),
        ("cat_a", _term(["a"], negated=True), [None, None, "c"]),
        ("cat_a", _term(["a"], matches_absent=True), ["c", "c", None]),
        # 値の一覧が空なら、事実があるか無いかだけを問う。
        ("cat_a", _term([], negated=True), [None, "c", "c"]),
        # 真偽の事実: 真だけが'true'の事実あり。偽と値なしは事実なし。
        ("bool_a", _term(["true"]), ["c", None, None]),
    ],
)
def test_term_meaning(fact_key: str, term: ConditionTerm, expected: list[str | None]) -> None:
    assert _classes(c=[{fact_key: term}]) == expected


def test_a_fact_without_a_column_is_not_read_as_absent() -> None:
    """列の無い事実を「どの道にも無い」と読むと、事実を問う区分が黙って空になり（事実が無いことを問う区分は全部の道に当たり）、
    地図の色と道路タブの効き目が理由を見せずに変わる。"""
    with pytest.raises(KeyError):
        _classes(c=[{"unknown": _term(["a"], matches_absent=True)}])


def test_terms_and_conditions_combine() -> None:
    """条件の中の項は全部当たる道、区分は条件のどれかに当たる道。"""
    both = {"cat_a": _term(["a"]), "bool_a": _term(["true"], negated=True, matches_absent=True)}
    # 3行目は項の片方（真偽）にだけ当たる。項を OR で結ぶと区分に入る。
    assert _classes(c=[both, {"cat_a": _term([], matches_absent=True)}]) == ["c", "c", None]


def test_overlapping_classes_are_all_kept() -> None:
    """2つの区分に当たる道は、当たった区分を全部持つ（どちらか一方へ寄せると、もう一方の区分の避け方・重さが効かない）。"""
    assert _classes(ab=[{"cat_a": _term(["a", "b"])}], b=[{"cat_a": _term(["b"])}]) == [None, "ab", "ab;b"]


@pytest.mark.parametrize(
    ("term", "hit"),
    [
        (_term(["b"]), True),
        (_term(["b"], negated=True), False),
        (_term(["c"], negated=True), True),
    ],
)
def test_a_fact_with_several_values_matches_on_any_of_them(term: ConditionTerm, hit: bool) -> None:
    """タグに値を並べた道（`surface=a;b`）は、並んだ値のどれかが一覧にあれば当たり、否定はどれも無いときだけ当たる。"""
    definitions = road_classes({"k": classification({"c": [{"cat_a": term}]})})
    columns = {"cat_a": CategoricalColumn.encode(["a; b"])}
    column = class_columns(definitions, ColumnsOrEmpty(columns, 1, definitions), 1)[class_material_id("k")]
    assert (column.value_at(0) == "c") == hit


def test_layer_values_split_roads_outside_classes_by_the_no_data_fact() -> None:
    """区分の外の道は、層の`no_data_fact_key`の事実が無ければデータなし、あれば値なし（該当なし）。地図の線とルートの帯が読む。"""
    definitions = road_classes(
        {"k": classification({"is_a": [{"cat_a": _term(["a"])}]})},
        map_layers={"k": map_layer().model_copy(update={"no_data_fact_key": "cat_a"})},
    )
    classes = class_columns(definitions, ColumnsOrEmpty(COLUMNS, N, definitions), N)
    (column,) = layer_columns(definitions, {**COLUMNS, **classes}).values()
    assert [column.value_at(i) for i in range(N)] == [NO_DATA_VALUE, "is_a", None]


DECLARED_FACT = next(iter(MATERIAL_CATALOG))
UNKNOWN = "no_such_name"
#: 道のタグから読む事実と、そうでない事実（派生の段の値を読む・値式を持たない）。
WAY_TAG_FACT = next(m for m, spec in MATERIAL_CATALOG.items() if spec.value_sql is not None and reads_way_only(spec.value_sql))
DERIVED_FACT = next(m for m, spec in MATERIAL_CATALOG.items() if spec.value_sql is not None and not reads_way_only(spec.value_sql))
NO_SQL_FACT = next(m for m, spec in MATERIAL_CATALOG.items() if spec.value_sql is None)


def _naming(*, fact: str = DECLARED_FACT, group: str = MAP_LAYER_CATEGORIES[0].key, tone: str | None = "dark",
            no_data_fact: str | None = DECLARED_FACT, tuning_id: str = BASE_CRR_ID, attached: bool = False) -> RoadClassDefinitions:
    """コードの宣言を名指す欄を全部持つ全体。既定はどれも宣言にある名。`attached`なら区分を車道に付く区分にする。"""
    return road_classes(
        {"k": classification({"c": [fact_is(fact, "a")]})},
        map_layers={"k": map_layer().model_copy(update={"group_key": group, "tone": tone, "no_data_fact_key": no_data_fact})},
        rolling_resistance_classification="k",
        rolling_resistance_classes={"k": {"c": tuning_id}},
        attached_classes={"k": ["c"]} if attached else {},
    )


@pytest.mark.parametrize(
    ("definitions", "undeclared"),
    [
        (_naming(), None),
        # 任意の欄は、書いていなければ名指していない。
        (_naming(tone=None, no_data_fact=None), None),
        (_naming(fact=UNKNOWN), UNKNOWN),
        (_naming(group=UNKNOWN), UNKNOWN),
        (_naming(tone=UNKNOWN), UNKNOWN),
        (_naming(no_data_fact=UNKNOWN), UNKNOWN),
        (_naming(tuning_id="speed.crr_pavd"), "speed.crr_pavd"),
        # 車道に付く区分を持つ分け方の条件は、道のタグから読む事実だけを読む。
        (_naming(fact=WAY_TAG_FACT, attached=True), None),
        (_naming(fact=DERIVED_FACT, attached=True), DERIVED_FACT),
        (_naming(fact=NO_SQL_FACT, attached=True), NO_SQL_FACT),
    ],
)
def test_names_missing_from_the_code_declarations(definitions: RoadClassDefinitions, undeclared: str | None) -> None:
    """宣言に無い名を指す欄を、その名で1件ずつ挙げる（書く側が断る文になる）。"""
    problems = undeclared_references(definitions)
    assert [undeclared in problem for problem in problems] == ([] if undeclared is None else [True])

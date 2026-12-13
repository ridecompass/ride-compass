"""`domain/road_avoidance.py: resolve_road_avoidance`——要求の避け方を、今の区分の行へ揃える規則と、
`road_avoidance_masks`——区間が2つ以上の区分に当たったときに効く段。

ここで見ないもの:
- 段の結果がいつも除く道と合わさって探索から除く区間になること → `test_hard_filters.py`
- 選べる行の並びと、道路タブへ配る形 → `test_road_class_catalog.py`
- 割り増しが区間の費用に掛かること → `test_leg_costs.py`
"""

import pytest

from app.domain.attributes import CategoricalColumn
from app.domain.road_avoidance import avoidance_rows, resolve_road_avoidance, road_avoidance_masks
from app.domain.road_classes import EMPTY_ROAD_CLASSES, AvoidanceClassification, AvoidanceOverride
from tests.road_class_fixture import classification, map_layer, road_classes

DEFINITIONS = road_classes(
    {
        "kind": classification({"a": [], "b": [], "fixed": []}),
        "draft": classification({"a": []}).model_copy(update={"is_published": False}),
    },
    map_layers={"kind": map_layer(0), "draft": map_layer(1)},
    avoidance_classifications={
        "kind": AvoidanceClassification(overrides={
            "b": AvoidanceOverride(default_level="avoid", selectable=True),
            "fixed": AvoidanceOverride(default_level=None, selectable=False),
        }),
        "draft": AvoidanceClassification(overrides={}),
    },
)


@pytest.mark.parametrize(
    ("requested", "expected"),
    [
        ({}, {"kind.a": "pass", "kind.b": "avoid"}),
        ({"kind.a": "exclude", "kind.b": "pass"}, {"kind.a": "exclude", "kind.b": "pass"}),
        ({"kind.fixed": "exclude", "draft.a": "exclude", "gone.a": "exclude"}, {"kind.a": "pass", "kind.b": "avoid"}),
    ],
    ids=["省いた行は既定", "今の行の段", "選べない・公開していない・知らない行は読まない"],
)
def test_requested_levels_are_aligned_to_the_current_rows(requested, expected):
    """選んだ段を落とすと、避けたはずの道を通る。選べない行を読むと、画面に出ない段が探索に効く。管理DBの分け方の行だけを比べる
    （コードが持つ行は、管理DBに依らずいつも並ぶ）。"""
    code_rows = {row.key for row in avoidance_rows(EMPTY_ROAD_CLASSES)}
    resolved = resolve_road_avoidance(requested, DEFINITIONS)
    assert {key: level for key, level in resolved.items() if key not in code_rows} == expected


MULTIPLIERS = {"pass": 1.0, "slight_prefer": 0.9, "prefer": 0.8, "slight_avoid": 1.2, "avoid": 1.5, "exclude": float("inf")}


@pytest.mark.parametrize(
    ("levels", "scale"),
    [
        ({"kind.a": "avoid", "kind.b": "prefer"}, 1.5),
        ({"kind.a": "pass", "kind.b": "prefer"}, 0.8),
        ({"kind.a": "slight_prefer", "kind.b": "prefer"}, 0.9),
    ],
    ids=["大きい倍率", "通るは打ち消さない", "好むの間も大きい倍率"],
)
def test_a_segment_in_two_classes_takes_the_largest_multiplier_of_their_rows(levels, scale):
    """1つの分け方の2つの区分に当たる区間は、分け方をまたいで当たる区間と同じく、当たった行の倍率のうち一番大きいものになる
    （「通る」は何も選んでいない扱いで、ほかの行の段を打ち消さない）。一方の区分だけで決めると、もう一方の避け方が効かない。"""
    masks = road_avoidance_masks({"class:kind": CategoricalColumn.encode(["a;b"])}, levels, MULTIPLIERS, 1)
    assert masks.cost_scale.tolist() == [scale]

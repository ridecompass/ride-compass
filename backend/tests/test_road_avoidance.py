"""`domain/road_avoidance.py: resolve_road_avoidance`——要求の避け方を、今の区分の行へ揃える規則と、
`road_avoidance_masks`——区間が2つ以上の行に当たったときに効く段。

ここで見ないもの:
- 段の結果がいつも除く道と合わさって探索から除く区間になること → `test_hard_filters.py`
- 選べる行の並びと、道路タブへ配る形 → `test_road_class_catalog.py`
- 割り増しが区間の費用に掛かること → `test_leg_costs.py`
"""

import numpy as np
import pytest

from app.domain.attributes import CategoricalColumn
from app.domain.road_avoidance import (
    AvoidanceLevel,
    avoidance_rows,
    level_multipliers,
    resolve_road_avoidance,
    road_avoidance_masks,
)
from app.domain.road_classes import EMPTY_ROAD_CLASSES, AvoidanceClassification, AvoidanceOverride
from app.domain.tuning import Tuning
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


def multipliers(avoid: float, prefer: float) -> dict[AvoidanceLevel, float]:
    return level_multipliers(Tuning({"avoidance.avoid_cost_multiplier": avoid, "avoidance.prefer_cost_multiplier": prefer}))


# 今の較正値（避ける×2.0・好む×0.8）と、好むと避けるが「通る」から同じだけ離れる較正値（10進では逆数の組で、「少し」の段の
# 倍率の対数は浮動小数では好む側がわずかに大きい）。
CALIBRATED = multipliers(2.0, 0.8)
SYMMETRIC = multipliers(1.024, 0.9765625)


@pytest.mark.parametrize(
    ("levels", "multiplier_of", "scale", "excluded", "deciding"),
    [
        ({"kind.a": "slight_prefer", "kind.b": "prefer"}, CALIBRATED, CALIBRATED["prefer"], False, "kind.b"),
        ({"kind.a": "pass", "kind.b": "prefer"}, CALIBRATED, CALIBRATED["prefer"], False, "kind.b"),
        ({"kind.a": "prefer", "kind.b": "slight_avoid"}, CALIBRATED, CALIBRATED["slight_avoid"], False, "kind.b"),
        ({"kind.a": "slight_avoid", "kind.b": "avoid"}, CALIBRATED, CALIBRATED["avoid"], False, "kind.b"),
        ({"kind.a": "prefer", "kind.b": "exclude"}, CALIBRATED, 1.0, True, "kind.b"),
        ({"kind.a": "prefer", "kind.b": "avoid"}, SYMMETRIC, SYMMETRIC["avoid"], False, "kind.b"),
        ({"kind.a": "slight_prefer", "kind.b": "slight_avoid"}, SYMMETRIC, SYMMETRIC["slight_avoid"], False, "kind.b"),
        ({"kind.a": "avoid", "kind.b": "avoid"}, CALIBRATED, CALIBRATED["avoid"], False, "kind.a"),
    ],
    ids=["少し好むと好むは好む", "通るは打ち消さない", "好むより大きく変える少し避ける", "少し避けるとなるべく避けるはなるべく避ける",
         "通らないは何より強い", "同じだけ変える反対側は避ける側", "少しの段でも同じだけ変える反対側は避ける側", "同じ段は先の行"],
)
def test_a_segment_in_two_rows_takes_the_level_that_changes_the_travel_time_most(levels, multiplier_of, scale, excluded, deciding):
    """1つの区間が2つ以上の行に当たれば（分け方をまたいでも、1つの分け方の2つの区分でも）、「通る」から所要時間を一番大きく変える
    段（倍率の対数の絶対値）が効く。弱い段が勝つと、同じ道に当たるもう一方の行の好み・避けが効かない。"""
    masks = road_avoidance_masks({"class:kind": CategoricalColumn.encode(["a;b"])}, levels, multiplier_of, 1)
    assert (masks.cost_scale.tolist(), masks.excluded.tolist()) == ([scale], [excluded])
    assert masks.deciding_at(np.array([0])) == [(deciding, levels[deciding])]

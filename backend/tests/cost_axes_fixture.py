"""テストが費用の軸の定義（`domain/cost_axes.py`）を置くための足場。

本番は起動で表の定義を読み、無ければ起動しない。テストは`conftest.py`がテストごとに`cost_axes()`（体力の4軸だけ）を置き、
道のストレスの軸の要るテストは`cost_axes_declared`で差し替える。

路面の抵抗の軸（`ROLLING_AXIS`）の色の物差しは、転がり抵抗の分け方の区分の鍵で書く。物差しを検査に通す・段を求めるテストは、
`rolling_road_classes`で分け方を置き、その軸の見せ方を`rolling_scale`で書く。
"""

from collections.abc import Iterator, Mapping
from contextlib import contextmanager

from app.domain.cost_axes import EFFORT_AXES, EFFORT_ITEM_RULES, CostAxisDefinitions, current_cost_axes, replace_cost_axes
from app.domain.road_classes import RoadClassDefinitions
from app.domain.tuning import BASE_CRR_ID

#: 数で書く軸の色の物差し。
SCALE = {"green": 0.0, "red": 1.0}
PRESENTATION = {"label": "軸", "description": "", "icon_id": "i", "scale": SCALE}
#: 路面の抵抗の軸（事実を数で言わず、物差しの端を区分の鍵で書く体力の軸）。
ROLLING_AXIS = next(axis_id for axis_id, item in EFFORT_AXES.items() if EFFORT_ITEM_RULES[item].number is None)
#: 避けたい材料の道を重く見る道のストレスの軸のid。
BAD_AXIS = "bad"
#: 路面の推定の区分の砂利を1kmあたり重さ1と数える、道のストレスの軸の数え方。
GRAVEL_BURDEN = {"kind": "categorical", "material": "class:surface_estimate", "per_km": {"paved": 0.0, "gravel": 1.0}}


def linear_burden(material: str, per_km: float) -> dict:
    """材料`material`の値1の道を1kmあたり`per_km`の重さと数える、道のストレスの軸の数え方。"""
    return {"kind": "linear", "material": material, "points": [[0.0, 0.0], [1.0, per_km]]}


def cost_axes(bad_material: str | None = None, bad_per_km: float = 1.0, rolling_class: str | None = None,
              burden: Mapping[str, dict] | None = None) -> CostAxisDefinitions:
    """体力の4軸と、`bad_material`を渡せば、その材料の値1の道を1kmあたり`bad_per_km`の重さと数える道のストレスの軸`BAD_AXIS`。
    `rolling_class`を渡せば、路面の抵抗の軸の物差しをその区分で書く（`rolling_scale`）。`burden`は道のストレスの軸のidごとの
    数え方で、区分で数える軸の物差しは、重さを書いた最初と最後の区分を端にする（管理APIの検査は区分の鍵の端を求める）。"""
    effort = {axis_id: PRESENTATION for axis_id in EFFORT_AXES}
    if rolling_class is not None:
        effort[ROLLING_AXIS] = {**PRESENTATION, "scale": rolling_scale(rolling_class)}
    rules = dict(burden or {})
    if bad_material is not None:
        rules[BAD_AXIS] = linear_burden(bad_material, bad_per_km)
    return CostAxisDefinitions.model_validate({
        "effort": effort,
        "burden": {axis_id: {**PRESENTATION, "burden": rule, **_class_scale(rule)} for axis_id, rule in rules.items()},
        "total_lens": PRESENTATION,
    })


def _class_scale(rule: dict) -> dict:
    if rule["kind"] != "categorical":
        return {}
    classes = list(rule["per_km"])
    return {"scale": {"green": classes[0], "red": classes[-1]}}


def rolling_road_classes(definitions: RoadClassDefinitions, classification_key: str, class_key: str) -> RoadClassDefinitions:
    """`definitions`の分け方`classification_key`を転がり抵抗の分け方にし、区分`class_key`だけを基準の転がり抵抗に結んだ全体。"""
    return definitions.model_copy(update={"rolling_resistance_classification": classification_key,
                                          "rolling_resistance_classes": {classification_key: {class_key: BASE_CRR_ID}}})


def rolling_scale(class_key: str) -> dict:
    """`rolling_road_classes`の区分`class_key`を両端に置いた、路面の抵抗の軸の色の物差し。"""
    return {"green": class_key, "red": class_key}


@contextmanager
def cost_axes_declared(definitions: CostAxisDefinitions) -> Iterator[None]:
    """`definitions`をプロセス内の費用の軸の定義に置き、抜けるときに前の定義へ戻す。"""
    previous = current_cost_axes()
    replace_cost_axes(definitions)
    try:
        yield
    finally:
        replace_cost_axes(previous)

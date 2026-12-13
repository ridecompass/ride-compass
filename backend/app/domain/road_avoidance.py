"""道の区分ごとの避け方（好む・少し好む・通る・少し避ける・なるべく避ける・通らない）。

選べる行は、除外の設定（`domain/road_classes.py: RoadClassDefinitions.avoidance_classifications`）が指す公開した分け方の区分で、選べないとした区分を除く。鍵は`<分け方>.<区分>`で、行は分け方ごとの見出しにまとまる。区間が行に当たるかは、その分け方の区分の列から決める。
法の決まりの通行禁止（交通規制の種類に当たるものも）は段を選べず、いつも探索から除く（`domain/hard_filters.py`）。
"""

import math
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal, NamedTuple, cast, get_args

import numpy as np

from app.domain.attributes import CategoricalColumn
from app.domain.road_classes import (
    AvoidanceOverride,
    RoadClass,
    RoadClassDefinitions,
    by_sort_order,
    class_material_id,
    published_map_layers,
)
from app.domain.tuning import Tuning

#: 避け方の段。1つの区間が複数の行に当たれば、強い段（`level_strengths`）を取る。「通る」は何も指定していない扱いで、ほかの行の段を
#: 打ち消さない。
AvoidanceLevel = Literal["pass", "slight_prefer", "prefer", "slight_avoid", "avoid", "exclude"]
AVOIDANCE_LEVELS: tuple[AvoidanceLevel, ...] = get_args(AvoidanceLevel)
#: 段の画面の名前。
AVOIDANCE_LEVEL_NAMES: dict[AvoidanceLevel, str] = {
    "pass": "通る",
    "slight_prefer": "少し好む",
    "prefer": "好む",
    "slight_avoid": "少し避ける",
    "avoid": "なるべく避ける",
    "exclude": "通らない",
}


def level_multipliers(tuning: Tuning) -> dict[AvoidanceLevel, float]:
    """段→その段の区間の所要時間に掛けて探索の費用にする倍率（代償には掛けない。`domain/ledger_costs.py`の費用の式）。
    「なるべく避ける」と「好む」はそれぞれの較正値（標準の人の好みの定義）で、「好む」は避ける側の逆数にしない——避けるのと
    好むのとで、道を選び替える強さが同じである理由は無い。「少し」の段はそれぞれの平方根（倍率の対数で「通る」との真ん中）。
    「通らない」は探索から除くので無限大。"""
    avoid = tuning.checked("avoidance.avoid_cost_multiplier", lambda v: v >= 1, "1以上")
    prefer = tuning.checked("avoidance.prefer_cost_multiplier", lambda v: 0 < v <= 1, "0より大きく1以下")
    return {
        "pass": 1.0,
        "slight_prefer": math.sqrt(prefer),
        "prefer": prefer,
        "slight_avoid": math.sqrt(avoid),
        "avoid": avoid,
        "exclude": math.inf,
    }


def level_strengths(multipliers: Mapping[AvoidanceLevel, float]) -> dict[AvoidanceLevel, int]:
    """段→強さの順位（大きいほど強い）。強さは「通る」から所要時間を変える大きさ（倍率の対数の絶対値。「通らない」は何より強い）で、
    好む側と避ける側で同じなら避ける側を強くする。同じ強さの段は同じ順位。較正値は10進で入るので、対数は丸めて比べる（10進で
    逆数の組が、浮動小数の誤差で分かれない）。"""
    def strength(level: AvoidanceLevel) -> tuple[float, bool]:
        multiplier = multipliers[level]
        return round(abs(math.log(multiplier)), 9), multiplier > 1

    order = sorted({strength(level) for level in multipliers})
    return {level: order.index(strength(level)) for level in multipliers}


#: `level_multipliers`の倍率が何に掛かるかを、利用者に言う名詞句。掛かる先を変えたら、ここも変える。
AVOIDANCE_MULTIPLIER_WORDING = "所要時間に掛けて費用にする倍率"


class AvoidanceRow(NamedTuple):
    """避け方を選べる行1つ。"""

    #: 見出しにする分け方。
    classification_key: str
    class_key: str
    road_class: RoadClass
    override: AvoidanceOverride | None

    @property
    def key(self) -> str:
        """`<分け方>.<区分>`。"""
        return f"{self.classification_key}.{self.class_key}"

    @property
    def default_level(self) -> AvoidanceLevel:
        return cast(AvoidanceLevel, (self.override and self.override.default_level) or "pass")


def avoidance_rows(definitions: RoadClassDefinitions) -> list[AvoidanceRow]:
    """避け方を選べる行。並びは分け方の地図の線の層の並び（`domain/road_classes.py: published_map_layers`）、その中は区分の順。"""
    rows: list[AvoidanceRow] = []
    for key, _ in published_map_layers(definitions):
        avoidance = definitions.avoidance_classifications.get(key)
        if avoidance is None:
            continue
        for class_key, road_class in by_sort_order(definitions.classifications[key].classes):
            override = avoidance.overrides.get(class_key)
            if override is None or override.selectable:
                rows.append(AvoidanceRow(key, class_key, road_class, override))
    return rows


def resolve_road_avoidance(
    requested: Mapping[str, AvoidanceLevel], definitions: RoadClassDefinitions
) -> dict[str, AvoidanceLevel]:
    """要求の段を、今の行の鍵へ揃える。要求に無い行は既定の段を取り、今の行でない鍵は読まない（区分を直す前に読み込んだ画面の要求も
    断らない）。"""
    return {row.key: requested.get(row.key, row.default_level) for row in avoidance_rows(definitions)}


@dataclass(frozen=True)
class RoadAvoidanceMasks:
    """区間ごとの、避け方の段の結果（切り出した区間の順）。"""

    #: 「通らない」の行に当たる区間。
    excluded: np.ndarray
    #: 区間の費用に掛ける倍率（当たる行の段のうち一番強い段の倍率。どの行にも当たらない区間と、通らない区間は1）。
    cost_scale: np.ndarray
    #: 区間ごとの、倍率を決めた行（`deciding_keys`の位置。どの行にも当たらない区間は-1）。同じ強さの行がいくつも当たれば先の行。
    deciding_row: np.ndarray
    #: `deciding_row`が指す行の鍵（`段の行の鍵`）と、その行の段。
    deciding_keys: tuple[str, ...]
    deciding_levels: tuple[AvoidanceLevel, ...]

    def deciding_at(self, rows: np.ndarray) -> list[tuple[str, AvoidanceLevel] | None]:
        """区間`rows`ごとの、倍率を決めた行の鍵と段（どの行にも当たらなければNone）。"""
        return [None if code < 0 else (self.deciding_keys[code], self.deciding_levels[code])
                for code in self.deciding_row[np.asarray(rows, dtype=np.int64)].tolist()]


def road_avoidance_masks(
    classes: Mapping[str, CategoricalColumn],
    levels: Mapping[str, AvoidanceLevel],
    multipliers: Mapping[AvoidanceLevel, float],
    n: int,
) -> RoadAvoidanceMasks:
    """区分の列（`domain/road_classes.py: class_material_id`の鍵）と、行→段と、段→倍率（`level_multipliers`）から、区間ごとに
    当たる行の段のうち一番強いもの（`level_strengths`）の倍率を求める。区間が分け方の2つ以上の区分に当たれば、当たった区分の行の
    どれにも当たる。列の無い分け方の行と、どの区間も当たらない区分の行は、どの区間にも当たらない。"""
    strengths = level_strengths(multipliers)
    strongest = np.full(n, -1, dtype=np.int32)
    scale = np.ones(n)
    deciding = np.full(n, -1, dtype=np.int32)
    keys: list[str] = []
    deciding_levels: list[AvoidanceLevel] = []
    for key, level in levels.items():
        if level == "pass":
            continue
        classification_key, _, class_key = key.partition(".")
        column = classes.get(class_material_id(classification_key))
        if column is None:
            continue
        hit = column.matches({class_key})
        # 当たる行の段が今までの一番より強い区間だけ、この行が決める。
        wins = hit & (strongest < strengths[level])
        strongest[wins] = strengths[level]
        scale[wins] = multipliers[level]
        deciding[wins] = len(keys)
        keys.append(key)
        deciding_levels.append(level)
    excluded = np.isinf(scale)
    return RoadAvoidanceMasks(excluded=excluded, cost_scale=np.where(excluded, 1.0, scale),
                              deciding_row=deciding, deciding_keys=tuple(keys), deciding_levels=tuple(deciding_levels))

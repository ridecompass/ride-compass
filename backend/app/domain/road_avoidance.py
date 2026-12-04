"""道の区分ごとの避け方（好む・少し好む・通る・少し避ける・なるべく避ける・通らない）。

選べる行は、コードが持つ徐行の区分（`domain/road_classes.py: SLOW_ZONES`）と交通規制の種類に当たる決まり
（`domain/legal_rules.py: REGULATION_RULES`。段は「通る」から「通らない」の避ける側だけ）と、除外の設定
（`domain/road_classes.py: RoadClassDefinitions.avoidance_classifications`）が指す公開した分け方の区分で、選べないとした区分を除く。鍵は`<分け方>.<区分>`で、行は分け方ごとの見出しにまとまる。区間が行に当たるかは、その分け方の区分の列から決める。
曲がる所の決まりの行は区分の列を持たず、曲がりに当たる（`domain/timed_regulations.py: RegulationJudgement.turn_scale`）。
"""

import math
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal, NamedTuple, cast, get_args

import numpy as np

from app.domain.attributes import CategoricalColumn
from app.domain.legal_rules import REGULATION_RULES, SLOW_ZONE_KEY
from app.domain.road_classes import (
    AvoidanceOverride,
    RoadClass,
    RoadClassDefinitions,
    by_sort_order,
    class_material_id,
    published_map_layers,
    regulation_class,
    regulation_zone_key,
    SLOW_ZONE_AVOIDANCE,
    SLOW_ZONES,
)
from app.domain.traffic_regulation import REGULATION_LEVELS, REGULATION_SPECS
from app.domain.tuning import Tuning

#: 避け方の段。1つの区間が複数の行に当たれば、倍率の大きい段を取る。「通る」は何も指定していない扱いで、ほかの行の段を
#: 打ち消さない。
AvoidanceLevel = Literal["pass", "slight_prefer", "prefer", "slight_avoid", "avoid", "exclude"]
AVOIDANCE_LEVELS: tuple[AvoidanceLevel, ...] = get_args(AvoidanceLevel)
#: 段の画面の名前。段の名前（倍率）だけでは好む・避けるの向きが読めないので、凡例が倍率に添える。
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


#: `level_multipliers`の倍率が何に掛かるかを、利用者に言う名詞句。掛かる先を変えたら、ここも変える。
AVOIDANCE_MULTIPLIER_WORDING = "所要時間に掛けて費用にする倍率"


class AvoidanceRow(NamedTuple):
    """避け方を選べる行1つ。"""

    #: 見出しにする分け方。
    classification_key: str
    class_key: str
    road_class: RoadClass
    override: AvoidanceOverride | None
    #: 選べる段。
    levels: tuple[AvoidanceLevel, ...] = AVOIDANCE_LEVELS

    @property
    def key(self) -> str:
        """`<分け方>.<区分>`。"""
        return f"{self.classification_key}.{self.class_key}"

    @property
    def default_level(self) -> AvoidanceLevel:
        return cast(AvoidanceLevel, (self.override and self.override.default_level) or "pass")


def avoidance_rows(definitions: RoadClassDefinitions) -> list[AvoidanceRow]:
    """避け方を選べる行。コードが持つ徐行の区分（`domain/road_classes.py: SLOW_ZONES`）と交通規制の種類に当たる決まりの区分が先で、
    管理DBの分け方が続く。並びは分け方の地図の線の層の並び（`domain/road_classes.py: published_map_layers`）、その中は区分の順。
    交通規制の行の既定の段は、規制の種類の宣言（`domain/traffic_regulation.py: RegulationSpec.default_level`）が持つ。"""
    rows = [AvoidanceRow(SLOW_ZONE_KEY, class_key, road_class, SLOW_ZONE_AVOIDANCE.overrides.get(class_key))
            for class_key, road_class in by_sort_order(SLOW_ZONES.classes)]
    for name, rule in REGULATION_RULES.items():
        key = regulation_zone_key(name)
        default = REGULATION_SPECS[rule.regulation].default_level if rule.regulation is not None else None
        rows.append(AvoidanceRow(key, name, regulation_class(name),
                                 AvoidanceOverride(default_level=default, selectable=True), REGULATION_LEVELS))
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
    """要求の段を、今の行の鍵へ揃える。要求に無い行と、行の選べる段でない段は既定の段を取り、今の行でない鍵は読まない（区分を直す前に
    読み込んだ画面の要求も断らない）。"""
    result: dict[str, AvoidanceLevel] = {}
    for row in avoidance_rows(definitions):
        level = requested.get(row.key, row.default_level)
        result[row.key] = level if level in row.levels else row.default_level
    return result


@dataclass(frozen=True)
class RoadAvoidanceMasks:
    """区間ごとの、避け方の段の結果（切り出した区間の順）。"""

    #: 「通らない」の行に当たる区間。
    excluded: np.ndarray
    #: 区間の費用に掛ける倍率（当たる行の段の倍率のうち一番大きいもの。どの行にも当たらない区間と、通らない区間は1）。
    cost_scale: np.ndarray
    #: 区間ごとの、倍率を決めた行（`deciding_keys`の位置。どの行にも当たらない区間は-1）。同じ倍率の行がいくつも当たれば先の行。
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
    当たる行の倍率のうち一番大きいものを求める。列の無い分け方の行と、列の語彙に無い区分の行は、どの区間にも当たらない。"""
    largest = np.full(n, np.nan)
    deciding = np.full(n, -1, dtype=np.int32)
    keys: list[str] = []
    deciding_levels: list[AvoidanceLevel] = []
    for key, level in levels.items():
        if level == "pass":
            continue
        classification_key, _, class_key = key.partition(".")
        column = classes.get(class_material_id(classification_key))
        if column is None or class_key not in column.vocab:
            continue
        hit = column.codes == column.vocab.index(class_key)
        # 当たる行の倍率が今までの一番より大きい区間だけ、この行が決める（まだ当たっていない区間の NaN との比べは偽）。
        wins = hit & ~(largest >= multipliers[level])
        largest[wins] = multipliers[level]
        deciding[wins] = len(keys)
        keys.append(key)
        deciding_levels.append(level)
    excluded = np.isinf(largest)
    return RoadAvoidanceMasks(excluded=excluded, cost_scale=np.where(np.isnan(largest) | excluded, 1.0, largest),
                              deciding_row=deciding, deciding_keys=tuple(keys), deciding_levels=tuple(deciding_levels))

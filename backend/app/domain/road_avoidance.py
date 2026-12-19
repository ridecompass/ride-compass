"""道の区分ごとの避け方（好む・少し好む・通る・少し避ける・なるべく避ける・通らない）。

選べる行は、除外の設定（`domain/road_classes.py: RoadClassDefinitions.avoidance_classifications`）が指す公開した分け方の区分で、選べないとした区分を除く。鍵は`<分け方>.<区分>`で、行は分け方ごとの見出しにまとまる。区間が行に当たるかは、その分け方の区分の列から決める。
法の決まりの通行禁止（交通規制の種類に当たるものも）は段を選べず、いつも探索から除く（`domain/hard_filters.py`）。
"""

import bisect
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
    class_material_id,
    published_map_layers,
)
from app.domain.tuning import Tuning

#: 避け方の段。1つの区間が複数の行に当たったときの組み方は`road_avoidance_masks`。「通る」は何も指定していない扱いで、ほかの行の段を
#: 打ち消さない。
AvoidanceLevel = Literal["pass", "slight_prefer", "prefer", "slight_avoid", "avoid", "exclude"]
AVOIDANCE_LEVELS: tuple[AvoidanceLevel, ...] = get_args(AvoidanceLevel)
#: 段→段の数（避ける側が正）。分け方をまたいで当たる行の段は、この数を足して両端で止めた段にする（`road_avoidance_masks`）。
#: 「少し」の段は倍率の対数で「通る」との真ん中（`level_multipliers`）なので、数は半分。「通らない」は足さずに必ず効くので数を持たない。
AVOIDANCE_LEVEL_STEPS: dict[AvoidanceLevel, int] = {"prefer": -2, "slight_prefer": -1, "pass": 0, "slight_avoid": 1, "avoid": 2}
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
    「通らない」は探索から除くので無限大。段の数（`AVOIDANCE_LEVEL_STEPS`）の端の段がそれぞれの較正値で、間の段は対数で等分する。"""
    avoid = tuning.checked("avoidance.avoid_cost_multiplier", lambda v: v >= 1, "1以上")
    prefer = tuning.checked("avoidance.prefer_cost_multiplier", lambda v: 0 < v <= 1, "0より大きく1以下")
    lowest, highest = min(AVOIDANCE_LEVEL_STEPS.values()), max(AVOIDANCE_LEVEL_STEPS.values())
    return {
        **{level: avoid ** (step / highest) if step > 0 else prefer ** (step / lowest)
           for level, step in AVOIDANCE_LEVEL_STEPS.items()},
        "exclude": math.inf,
    }


#: 倍率の対数の絶対値を同じ強さと見る差の幅。10進で逆数の組の較正値が浮動小数で分かれる差（倍率の数ulpで、1に近い倍率でも
#: 対数の差の絶対の大きさは変わらないので、相対でなく絶対で取る）より広く、較正値として意味のある差より狭い。
SAME_STRENGTH_TOLERANCE = 1e-9


def level_strengths(multipliers: Mapping[AvoidanceLevel, float]) -> dict[AvoidanceLevel, int]:
    """段→強さの順位（大きいほど強い）。段の強さを決めるのはここだけ。強さは「通る」から所要時間を変える大きさ（倍率の対数の
    絶対値。「通らない」は何より強い）で、好む側と避ける側で同じなら避ける側を強くする。同じ強さの段は同じ順位。大きさの差が
    `SAME_STRENGTH_TOLERANCE`に収まる段は同じ強さと見る（10進で逆数の組が、浮動小数の誤差で分かれない。決まった桁へ丸めると、
    丸めの境を挟む組が分かれる）。"""
    def magnitude(level: AvoidanceLevel) -> float:
        return abs(math.log(multipliers[level]))

    # 同じ強さの組の、一番小さい大きさ（小さい順）。
    groups: list[float] = []
    for value in sorted(map(magnitude, multipliers)):
        if not groups or not math.isclose(value, groups[-1], rel_tol=0, abs_tol=SAME_STRENGTH_TOLERANCE):
            groups.append(value)

    def strength(level: AvoidanceLevel) -> tuple[int, bool]:
        return bisect.bisect_right(groups, magnitude(level)) - 1, multipliers[level] > 1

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
        for class_key, road_class in definitions.classifications[key].ordered_classes():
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
    #: 区間の費用に掛ける倍率（当たる行の段を組んだ段の倍率。`road_avoidance_masks`。どの行にも当たらない区間と、通らない区間は1）。
    cost_scale: np.ndarray
    #: 区間ごとの、倍率を決めた行の代表（`deciding_keys`の位置。組んだ段が「通る」の区間と、どの行にも当たらない区間は-1）。
    deciding_row: np.ndarray
    #: 区間ごとの、組んだ段（`AVOIDANCE_LEVELS`の位置。`deciding_row`が-1の区間は-1）。
    deciding_level: np.ndarray
    #: `deciding_row`が指す行の鍵（`段の行の鍵`）。
    deciding_keys: tuple[str, ...]

    def deciding_at(self, rows: np.ndarray) -> list[tuple[str, AvoidanceLevel] | None]:
        """区間`rows`ごとの、倍率を決めた行の代表の鍵と、組んだ段（どの行にも当たらなければNone）。"""
        rows = np.asarray(rows, dtype=np.int64)
        return [None if code < 0 else (self.deciding_keys[code], AVOIDANCE_LEVELS[level])
                for code, level in zip(self.deciding_row[rows].tolist(), self.deciding_level[rows].tolist(), strict=True)]


def road_avoidance_masks(
    classes: Mapping[str, CategoricalColumn],
    levels: Mapping[str, AvoidanceLevel],
    multipliers: Mapping[AvoidanceLevel, float],
    n: int,
) -> RoadAvoidanceMasks:
    """区分の列（`domain/road_classes.py: class_material_id`の鍵）と、行→段と、段→倍率（`level_multipliers`）から、区間ごとに
    当たる行の段を組んだ倍率を求める。組み方は、分け方の中では当たる行の段のうち一番強いもの（`level_strengths`）を取り、分け方
    どうしはその段の数（`AVOIDANCE_LEVEL_STEPS`）を足して両端で止めた段にする——道の種類を避けても、同じ道の自転車レーンを好めば
    和らぐ。「通らない」の行に当たる区間は足さずに除く。区間が分け方の2つ以上の区分に当たれば、当たった区分の行のどれにも当たる。
    列の無い分け方の行と、どの区間も当たらない区分の行は、どの区間にも当たらない。

    倍率を決めた行の代表は、分け方ごとに取った行のうち、組んだ段と同じ向き（除く区間は「通らない」の行）で一番強い行（同じ強さなら
    先の分け方の行）。"""
    strengths = level_strengths(multipliers)
    keys: list[str] = []
    row_levels: list[AvoidanceLevel] = []
    # 分け方→区間ごとの、取った行の強さと位置（`keys`の位置。当たらない区間は-1）。
    axes: dict[str, tuple[np.ndarray, np.ndarray]] = {}
    for key, level in levels.items():
        if level == "pass":
            continue
        classification_key, _, class_key = key.partition(".")
        column = classes.get(class_material_id(classification_key))
        if column is None:
            continue
        if classification_key not in axes:
            axes[classification_key] = (np.full(n, -1, dtype=np.int32), np.full(n, -1, dtype=np.int32))
        strongest, taken = axes[classification_key]
        # 当たる行の段がその分け方の今までの一番より強い区間だけ、この行を取る。
        wins = column.matches({class_key}) & (strongest < strengths[level])
        strongest[wins] = strengths[level]
        taken[wins] = len(keys)
        keys.append(key)
        row_levels.append(level)
    # 行の位置→段の数・通らないか。末尾に足した要素は、行を取らなかった区間（位置-1）が読む。
    row_steps = np.array([AVOIDANCE_LEVEL_STEPS.get(level, 0) for level in row_levels] + [0])
    row_excludes = np.array([level == "exclude" for level in row_levels] + [False])
    excluded = np.zeros(n, dtype=bool)
    total = np.zeros(n, dtype=np.int64)
    for _, taken in axes.values():
        excluded |= row_excludes[taken]
        total += row_steps[taken]
    lowest, highest = min(AVOIDANCE_LEVEL_STEPS.values()), max(AVOIDANCE_LEVEL_STEPS.values())
    combined = np.clip(total, lowest, highest)
    # 段の数の小さい順の段（両端の間の数に段が無ければ、ここで落ちる）。
    level_of_step = {step: level for level, step in AVOIDANCE_LEVEL_STEPS.items()}
    combined_levels = [level_of_step[step] for step in range(lowest, highest + 1)]
    scale = np.where(excluded, 1.0, np.array([multipliers[level] for level in combined_levels])[combined - lowest])
    combined_level = np.where(excluded, AVOIDANCE_LEVELS.index("exclude"),
                              np.array([AVOIDANCE_LEVELS.index(level) for level in combined_levels])[combined - lowest])
    deciding = np.full(n, -1, dtype=np.int32)
    best = np.full(n, -1, dtype=np.int32)
    for strongest, taken in axes.values():
        same_way = np.where(excluded, row_excludes[taken], (np.sign(row_steps[taken]) == np.sign(combined)) & (combined != 0))
        wins = (taken >= 0) & same_way & (strongest > best)
        best[wins] = strongest[wins]
        deciding[wins] = taken[wins]
    return RoadAvoidanceMasks(excluded=excluded, cost_scale=scale, deciding_row=deciding,
                              deciding_level=np.where(deciding < 0, -1, combined_level).astype(np.int8), deciding_keys=tuple(keys))

"""道の区分の全体を、画面の設定で配る形（解決した見せ方）へ組む。

配るのは公開した分け方だけで、管理用の欄（公開か・条件）は配らない
（条件は管理の経路でだけ見せ、区分の説明は意味の文だけにする）。色・層の説明のうち区分から組む部分は
ここで決め、受け取る側は組み直さない。区分の並びは`domain/road_classes.py: RoadClassification.ordered_classes`で、振り分けには使わない。
"""

from itertools import groupby

from app.domain.display_palette import (
    SEMANTIC_COLORS,
    SEMANTIC_COLORS_ON_DARK,
    nominal_colors,
    ordered_colors,
)
from app.domain.hard_filters import ALWAYS_EXCLUDED_RULES, HARD_FILTER_PROPERTY
from app.domain.road_avoidance import (
    AVOIDANCE_LEVEL_NAMES,
    AVOIDANCE_LEVEL_STEPS,
    AVOIDANCE_LEVELS,
    AvoidanceLevel,
    avoidance_rows,
    level_multipliers,
    level_strengths,
)
from app.domain.tuning import Tuning
from app.domain.map_display import BICYCLE_RESTRICTION_LABEL, BICYCLE_RESTRICTION_LAYER_ID
from app.domain.road_classes import (
    RoadClassDefinitions,
    published_map_layers,
)
from app.domain.strict_model import StrictModel


class RoadClassView(StrictModel):
    key: str
    label: str
    #: 狭い所に出す短い名前。Noneは`label`をそのまま出す。
    short_label: str | None
    description: str
    color: str
    #: 暗い地図の上に塗る色。
    color_on_dark: str
    #: 凡例で区分を束ねる小見出しの名前（無い区分はNone）。同じ小見出しの区分は続けて並ぶ。
    group: str | None
    #: 区間の小窓で言わない区分か（`domain/road_classes.py: RoadClassDefinitions.assumed_classes`）。
    assumed: bool


class RoadMapLayerView(StrictModel):
    """地図の道の線の層1つ。`id`は描く分け方。層に共通の宣言（情報源・既定の表示）は`domain/map_display.py: AXIS_LAYER_SPECS`の`road`。"""

    id: str
    label: str
    category: str
    icon: str
    description: list[str]
    panel_hint: str
    hide_missing_rows: bool
    #: 区分の外の道を「データなし」（`domain/road_classes.py: NO_DATA_VALUE`）と「該当なし」に分けるか。
    has_no_data: bool
    classes: list[RoadClassView]


class AvoidanceLevelView(StrictModel):
    key: AvoidanceLevel
    #: 段の画面の名前（好む・避ける等）。
    name: str
    #: この段の行に当たる道を地図に塗る色と、暗い地図の上に塗る色。無い段は何も指定していない扱い。
    color: str | None
    color_on_dark: str | None
    #: 段の強さの順位（大きいほど強い。`domain/road_avoidance.py: level_strengths`）。区間が1つの分け方の2つ以上の行に当たれば、
    #: 一番強い段を取る。倍率の数は配らない。
    strength: int
    #: 段の数（`domain/road_avoidance.py: AVOIDANCE_LEVEL_STEPS`）。分け方ごとに取った段の数を足し、配った段の数の両端で止めた段が
    #: 区間に効く。無い段（通らない）は足さずに必ず効く。
    step: int | None


class AvoidanceSectionView(StrictModel):
    """道路タブの見出し1つ。鍵・名前は地図の層の id・名前と揃う（管理DBの分け方の見出しは地図の線の層（`RoadMapLayerView`）、
    法の決まりの行の見出しは層`domain/map_display.py: BICYCLE_RESTRICTION_LAYER_ID`）。"""

    key: str
    label: str
    #: 狭い所に出す短い名前（分け方の略名）。Noneは`label`をそのまま出す。
    short_label: str | None


class AvoidanceRowView(StrictModel):
    """道路タブの1行。`key`は要求の段の鍵（`domain/road_avoidance.py: AvoidanceRow.key`）。`section`・`class_key`は、行に当たる道を
    路面タイルから引く鍵（プロパティ名とその値）で、管理DBの分け方の行では見出し（分け方）の鍵と区分の鍵（地図の線の層の値）、
    法の決まりの行では決まりを載せるプロパティと決まりの名前。"""

    key: str
    section: str
    class_key: str
    #: 行をまとめる見出し（`AvoidanceSectionView`の鍵）。
    heading: str
    #: 見出しの中で行を束ねる小見出しの名前（無い行はNone）。同じ小見出しの行は続けて並ぶ。
    group: str | None
    label: str
    #: 狭い所に出す短い名前（区分の略名）。Noneは`label`をそのまま出す。
    short_label: str | None
    description: str
    default: AvoidanceLevel
    #: 選べない行（0次ハードフィルタ。いつも`default`の段で、要求の段を読まない）か。
    selectable: bool


class RoadAvoidanceView(StrictModel):
    #: 並びは倍率の小さい順。1つの道がいくつもの行に当たったときの組み方は`AvoidanceLevelView`の`strength`と`step`。
    levels: list[AvoidanceLevelView]
    #: 行の見出し。並びは行の並び（法の決まりの行が先で、管理DBの分け方は地図の線の層の並び）。行の無い見出しは出さない。
    sections: list[AvoidanceSectionView]
    #: 法の決まりの行（選べない0次ハードフィルタの行）が先で、管理DBの分け方の行が続く。
    rows: list[AvoidanceRowView]


class RoadClassCatalog(StrictModel):
    map_layers: list[RoadMapLayerView]
    avoidance: RoadAvoidanceView


def road_class_catalog(definitions: RoadClassDefinitions, tuning: Tuning) -> RoadClassCatalog:
    layers = []
    for key, layer in published_map_layers(definitions):
        classification = definitions.classifications[key]
        classes = classification.ordered_classes()
        assumed = definitions.assumed_classes.get(key, [])
        if layer.palette == "ordered":
            sizes = [len(list(rows)) for _, rows in groupby(classes, key=lambda item: classification.group_label(item[1]))]
            colors, colors_on_dark = ordered_colors(sizes), ordered_colors(sizes, on_dark=True)
        else:
            colors = nominal_colors(layer.hue_slot, len(classes), layer.tone)
            colors_on_dark = nominal_colors(layer.hue_slot, len(classes), layer.tone, on_dark=True)
        layers.append(
            RoadMapLayerView(
                id=key,
                label=classification.label,
                category=layer.group_key,
                icon=layer.icon_key,
                description=[layer.summary],
                panel_hint=layer.panel_hint,
                hide_missing_rows=layer.hides_unclassified,
                has_no_data=layer.no_data_fact_key is not None,
                classes=[
                    RoadClassView(
                        key=class_key,
                        label=road_class.label,
                        short_label=road_class.short_label,
                        description=road_class.description,
                        color=color,
                        color_on_dark=color_on_dark,
                        group=classification.group_label(road_class),
                        assumed=class_key in assumed,
                    )
                    for (class_key, road_class), color, color_on_dark in zip(classes, colors, colors_on_dark, strict=True)
                ],
            )
        )
    avoidance = avoidance_rows(definitions)
    multipliers = level_multipliers(tuning)
    strengths = level_strengths(multipliers)
    # 0次ハードフィルタの行（向きの通行禁止も、いつも探索から除く）。
    fixed = [
        AvoidanceRowView(
            key=f"{HARD_FILTER_PROPERTY}.{name}",
            section=HARD_FILTER_PROPERTY,
            class_key=name,
            heading=BICYCLE_RESTRICTION_LAYER_ID,
            group=None,
            label=spec.label,
            short_label=None,
            description=spec.description,
            default="exclude",
            selectable=False,
        )
        for name, spec in ALWAYS_EXCLUDED_RULES.items()
    ]
    rows = fixed + [
        AvoidanceRowView(
            key=row.key,
            section=row.classification_key,
            class_key=row.class_key,
            heading=row.classification_key,
            group=definitions.classifications[row.classification_key].group_label(row.road_class),
            label=row.road_class.label,
            short_label=row.road_class.short_label,
            description=row.road_class.description,
            default=row.default_level,
            selectable=True,
        )
        for row in avoidance
    ]
    return RoadClassCatalog(
        map_layers=layers,
        avoidance=RoadAvoidanceView(
            levels=[
                AvoidanceLevelView(
                    key=level,
                    name=AVOIDANCE_LEVEL_NAMES[level],
                    # 色の役割は`road_avoidance_<段>`。役割の無い段（通る）は色を持たない。
                    color=SEMANTIC_COLORS.get(f"road_avoidance_{level}"),
                    color_on_dark=SEMANTIC_COLORS_ON_DARK.get(f"road_avoidance_{level}"),
                    strength=strengths[level],
                    step=AVOIDANCE_LEVEL_STEPS.get(level),
                )
                for level in sorted(AVOIDANCE_LEVELS, key=multipliers.__getitem__)
            ],
            sections=[
                AvoidanceSectionView(key=BICYCLE_RESTRICTION_LAYER_ID, label=BICYCLE_RESTRICTION_LABEL, short_label=None),
                *(
                    AvoidanceSectionView(
                        key=key,
                        label=definitions.classifications[key].label,
                        short_label=definitions.classifications[key].short_label,
                    )
                    for key in dict.fromkeys(row.classification_key for row in avoidance)
                ),
            ],
            rows=rows,
        ),
    )

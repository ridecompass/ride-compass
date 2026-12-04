"""道の区分の全体を、画面の設定で配る形（解決した見せ方）へ組む。

配るのは公開した分け方だけで、管理用の欄（公開か・条件）は配らない
（条件は管理の経路でだけ見せ、区分の説明は意味の文だけにする）。色・層の説明のうち区分から組む部分は
ここで決め、受け取る側は組み直さない。並びは`sort_order`の順で、振り分けには使わない。
"""


from app.domain.display_palette import (
    SEMANTIC_COLORS,
    SEMANTIC_COLORS_ON_DARK,
    nominal_colors,
    ordered_colors,
    ordered_ends_phrase,
)
from app.domain.cost_preference import multiplier_label
from app.domain.hard_filters import HARD_FILTER_PROPERTY
from app.domain.legal_rules import PROHIBITED_RULES, SLOW_ZONE_KEY
from app.domain.road_avoidance import (
    AVOIDANCE_LEVEL_NAMES,
    AVOIDANCE_LEVELS,
    AvoidanceLevel,
    AvoidanceRow,
    avoidance_rows,
    level_multipliers,
)
from app.domain.tuning import Tuning
from app.domain.map_display import LEGAL_RESTRICTION_LABEL, LEGAL_RESTRICTION_LAYER_ID
from app.domain.road_classes import (
    REGULATION_ZONE_KEYS,
    RoadClassDefinitions,
    by_sort_order,
    published_map_layers,
)
from app.domain.strict_model import StrictModel


class RoadClassView(StrictModel):
    key: str
    label: str
    description: str
    color: str
    #: 暗い地図の上に塗る色。
    color_on_dark: str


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
    #: 掛ける倍率そのもの（`domain/cost_preference.py: multiplier_label`）。
    label: str
    #: 段の向きの名前（好む・避ける等）。
    name: str
    #: この段の行に当たる道を地図に塗る色と、暗い地図の上に塗る色。無い段は何も指定していない扱いで、塗らない。
    color: str | None
    color_on_dark: str | None


class AvoidanceSectionView(StrictModel):
    """道路タブの見出し1つ。鍵・名前は地図の層の id・名前と揃う（管理DBの分け方の見出しは地図の線の層（`RoadMapLayerView`）、
    法の決まりの行の見出しは層`domain/map_display.py: LEGAL_RESTRICTION_LAYER_ID`）。"""

    key: str
    label: str


class AvoidanceRowView(StrictModel):
    """道路タブの1行。`key`は要求の段の鍵（`domain/road_avoidance.py: AvoidanceRow.key`）。`section`・`class_key`は、行に当たる道を
    路面タイルから引く鍵（プロパティ名とその値）で、管理DBの分け方の行では見出し（分け方）の鍵と区分の鍵（地図の線の層の値）、
    法の決まりの行では決まりを載せるプロパティと決まりの名前。"""

    key: str
    section: str
    class_key: str
    #: 行をまとめる見出し（`AvoidanceSectionView`の鍵）。
    heading: str
    label: str
    description: str
    default: AvoidanceLevel
    #: 選べる段（並びは`RoadAvoidanceView.levels`の並び）。
    levels: list[AvoidanceLevel]
    #: 選べない行（0次ハードフィルタ。いつも`default`の段で、要求の段を読まない）か。
    selectable: bool


class RoadAvoidanceView(StrictModel):
    #: 並びは倍率の小さい順。1つの道がいくつもの行に当たれば、後ろの段が効く。
    levels: list[AvoidanceLevelView]
    #: 行の見出し。並びは行の並び（法の決まりの行が先で、管理DBの分け方は地図の線の層の並び）。行の無い見出しは出さない。
    sections: list[AvoidanceSectionView]
    #: 法の決まりの行（選べない0次ハードフィルタの行、徐行の行、交通規制の行）が先で、管理DBの分け方の行が続く。
    rows: list[AvoidanceRowView]


class RoadClassCatalog(StrictModel):
    map_layers: list[RoadMapLayerView]
    avoidance: RoadAvoidanceView


def road_class_catalog(definitions: RoadClassDefinitions, tuning: Tuning) -> RoadClassCatalog:
    layers = []
    for key, layer in published_map_layers(definitions):
        classification = definitions.classifications[key]
        classes = by_sort_order(classification.classes)
        labels = [road_class.label for _, road_class in classes]
        if layer.palette == "ordered":
            colors, colors_on_dark = ordered_colors(len(classes)), ordered_colors(len(classes), on_dark=True)
            part = ordered_ends_phrase(labels[0], labels[-1]) if labels else ""
        else:
            colors = nominal_colors(layer.hue_slot, len(classes), layer.tone)
            colors_on_dark = nominal_colors(layer.hue_slot, len(classes), layer.tone, on_dark=True)
            # 区分が1つだけなら、見分けるものが無く、名前は要約の言い直しになるので並べない。
            part = "・".join(labels) if len(labels) > 1 else ""
        layers.append(
            RoadMapLayerView(
                id=key,
                label=classification.label,
                category=layer.group_key,
                icon=layer.icon_key,
                description=[f"{layer.summary}[{part}]" if part else layer.summary],
                panel_hint=layer.panel_hint,
                hide_missing_rows=layer.hides_unclassified,
                has_no_data=layer.no_data_fact_key is not None,
                classes=[
                    RoadClassView(
                        key=class_key,
                        label=road_class.label,
                        description=road_class.description,
                        color=color,
                        color_on_dark=color_on_dark,
                    )
                    for (class_key, road_class), color, color_on_dark in zip(classes, colors, colors_on_dark, strict=True)
                ],
            )
        )
    avoidance = avoidance_rows(definitions)

    def heading(classification_key: str) -> str:
        """行の見出し。徐行と交通規制の区分は法の決まりなので、0次ハードフィルタの行と同じ見出しに入る。"""
        legal = classification_key == SLOW_ZONE_KEY or classification_key in REGULATION_ZONE_KEYS
        return LEGAL_RESTRICTION_LAYER_ID if legal else classification_key

    def section(row: AvoidanceRow) -> str:
        """路面タイルで行に当たる道を引くプロパティ。路面タイルは道の当たる通行禁止の名前を`HARD_FILTER_PROPERTY`に焼く。"""
        return HARD_FILTER_PROPERTY if row.classification_key in REGULATION_ZONE_KEYS else row.classification_key

    multipliers = level_multipliers(tuning)
    # 0次ハードフィルタの行。
    fixed = [
        AvoidanceRowView(
            key=f"{HARD_FILTER_PROPERTY}.{name}",
            section=HARD_FILTER_PROPERTY,
            class_key=name,
            heading=LEGAL_RESTRICTION_LAYER_ID,
            label=spec.label,
            description=spec.description,
            default="exclude",
            levels=["exclude"],
            selectable=False,
        )
        for name, spec in PROHIBITED_RULES.items()
        if spec.regulation is None
    ]
    rows = fixed + [
        AvoidanceRowView(
            key=row.key,
            section=section(row),
            class_key=row.class_key,
            heading=heading(row.classification_key),
            label=row.road_class.label,
            description=row.road_class.description,
            default=row.default_level,
            levels=sorted(row.levels, key=multipliers.__getitem__),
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
                    label=multiplier_label(multipliers[level]),
                    name=AVOIDANCE_LEVEL_NAMES[level],
                    # 色の役割は`road_avoidance_<段>`。役割の無い段（通る）は塗らない。
                    color=SEMANTIC_COLORS.get(f"road_avoidance_{level}"),
                    color_on_dark=SEMANTIC_COLORS_ON_DARK.get(f"road_avoidance_{level}"),
                )
                for level in sorted(AVOIDANCE_LEVELS, key=multipliers.__getitem__)
            ],
            sections=[
                AvoidanceSectionView(key=LEGAL_RESTRICTION_LAYER_ID, label=LEGAL_RESTRICTION_LABEL),
                *(AvoidanceSectionView(key=key, label=definitions.classifications[key].label)
                  for key in dict.fromkeys(heading(row.classification_key) for row in avoidance)
                  if key != LEGAL_RESTRICTION_LAYER_ID),
            ],
            rows=rows,
        ),
    )

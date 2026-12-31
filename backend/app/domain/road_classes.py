"""道の区分の全体（区分・地図の線の層・転がり抵抗・押して歩く区分・車道に付く区分・引いた地図で描かない区分・区間の小窓で言わない区分・難所の区分・除外の設定）と、区分に道を振り分ける式。

正本は管理DBの表（`infrastructure/road_class_models.py`）で、コードは写しも既定も持たない——表が空なら区分は0件。
型は表の行を写すだけで、表の制約が守る形（鍵の綴り・参照先の実在・並びの重なり）をもう一度確かめない。制約で表せない
データの良し悪し（条件の重なり・条件の値の綴り）も判定せず、振り分けの式がどんなデータにも1つの答えを出す。
コードの宣言を名指す値は、書く側と起動時の読み込みが宣言に照らす（`undeclared_references`）。
"""

from collections.abc import Mapping
from typing import Annotated, Literal, cast

import numpy as np
from pydantic import Field

from app.domain.attributes import CategoricalColumn, MaterialColumn, combined_value
from app.domain.display_palette import NOMINAL_TONES
from app.domain.loaded_at_startup import LoadedAtStartup
from app.domain.map_display import MAP_LAYER_CATEGORIES
from app.domain.material_catalog import MATERIAL_CATALOG, MaterialSpec, RoadClassMaterial
from app.domain.material_coverage_spec import CoverageExcluded
from app.domain.material_sql import reads_way_only
from app.domain.strict_model import StrictModel
from app.domain.road_conditions import Condition, conditions_match, fact_present
from app.domain.tuning import TUNING_PARAMETERS_BY_ID

#: 区分の列の材料のidの接頭辞。
CLASS_MATERIAL_PREFIX = "class:"
#: 地図の線の層の値で「データなし」（区分の外で、層の`no_data_fact_key`の事実も無い道）。区分の鍵の綴り（表の制約）と重ならない。
NO_DATA_VALUE = "-"


class RoadClass(StrictModel):
    label: str
    #: 狭い所に出す短い名前。Noneは名前をそのまま出す。欄を省いた書き込みを断るよう既定を持たない（全体の入れ替えで、省くと消える）。
    short_label: Annotated[str, Field(min_length=1)] | None
    description: str
    #: 分け方の中で一意の数で、小見出しの中の並び（`RoadClassification.ordered_classes`）に使う。振り分けには使わない。
    sort_order: int
    #: 入る小見出し（`RoadClassification.groups`の鍵）。Noneは小見出しの無い区分で、小見出しのある区分より先に並ぶ。
    group_key: str | None
    #: 区分は、条件のどれかに当たる道。
    conditions: list[Condition]


class RoadClassGroup(StrictModel):
    """分け方の中で区分を束ねる小見出し1つ。凡例と道路タブが同じ小見出しで区分を並べる。"""

    label: str
    sort_order: int


class RoadClassification(StrictModel):
    label: str
    #: 狭い所に出す短い名前（`RoadClass.short_label`と同じ扱い）。
    short_label: Annotated[str, Field(min_length=1)] | None
    description: str
    is_published: bool
    classes: dict[str, RoadClass]
    groups: dict[str, RoadClassGroup]

    def ordered_classes(self) -> list[tuple[str, RoadClass]]:
        """区分を、凡例・道路タブ・帯で共通の並び（小見出しの並び、その中は区分の`sort_order`）で。色もこの順で決まる。"""

        def position(item: tuple[str, RoadClass]) -> tuple[int, int, int]:
            group = self._group_of(item[1])
            return (0, 0, item[1].sort_order) if group is None else (1, group.sort_order, item[1].sort_order)

        return sorted(self.classes.items(), key=position)

    def group_label(self, road_class: RoadClass) -> str | None:
        """区分の小見出しの名前（小見出しの無い区分はNone）。"""
        group = self._group_of(road_class)
        return None if group is None else group.label

    def _group_of(self, road_class: RoadClass) -> RoadClassGroup | None:
        # 無い小見出しを指す区分は表の外部キーが断る。断る前（入れ替えの途中）にも読むので、ここでは小見出しの無い区分と同じに扱う。
        return None if road_class.group_key is None else self.groups.get(road_class.group_key)


class _RoadMapLayerFields(StrictModel):
    group_key: str
    sort_order: int
    icon_key: str
    summary: str
    panel_hint: str
    tone: str | None
    no_data_fact_key: str | None
    hides_unclassified: bool


class OrderedRoadMapLayer(_RoadMapLayerFields):
    """区分を、小見出しごとの色相の濃淡で順に塗る層。"""

    palette: Literal["ordered"]
    hue_slot: None


class NominalRoadMapLayer(_RoadMapLayerFields):
    """区分を色相で分ける層。`hue_slot`は色相の起点。"""

    palette: Literal["nominal"]
    hue_slot: int


#: 地図の線の層1つ。鍵は描く分け方。
RoadMapLayer = Annotated[OrderedRoadMapLayer | NominalRoadMapLayer, Field(discriminator="palette")]


class AvoidanceOverride(StrictModel):
    """既定（「通る」で選べる）と違う区分1つ。`default_level`のNoneは「通る」。"""

    default_level: str | None
    selectable: bool


class AvoidanceClassification(StrictModel):
    """道路タブに出す分け方1つ。鍵は分け方で、地図の線の層でもある（凡例と道路タブの見出しを揃える）。"""

    overrides: dict[str, AvoidanceOverride]


class RoadClassDefinitions(StrictModel):
    """道の区分の全体。管理APIはこの形で1回に読み、1回に書く。"""

    classifications: dict[str, RoadClassification]
    map_layers: dict[str, RoadMapLayer]
    #: 走行モデルが転がり抵抗に読む分け方。
    rolling_resistance_classification: str | None
    #: 分け方 → 区分 → 転がり抵抗の較正値のid。空の分け方は表の行にならず読み戻せないので、型が断る。
    rolling_resistance_classes: dict[str, Annotated[dict[str, str], Field(min_length=1)]]
    #: 分け方 → 押して歩く区分の鍵。どれかの分け方で押して歩く区分に当たる道は、走らずに較正値「押して歩く速度」で歩く
    #: （`class_rows`）。空の分け方は表の行にならず読み戻せないので、型が断る。
    walking_classes: dict[str, Annotated[list[str], Field(min_length=1)]]
    #: 分け方 → 担いで運ぶ区分の鍵。どれかの分け方で担いで運ぶ区分に当たる道は、押して歩く区分に当たるかに依らず、走らずに
    #: 較正値「担いで運ぶ速度」で進む（`class_rows`）。空の分け方は表の行にならず読み戻せないので、型が断る。
    carrying_classes: dict[str, Annotated[list[str], Field(min_length=1)]]
    #: 分け方 → 車道に付く区分の鍵。どれかの分け方で車道に付く区分に当たる道（車道の一部を別の線で描いた歩道・横断歩道等）は、
    #: 道路網に入れない（`batch/derive_topology.py`）。道ごとに派生の作り直しで決まるので、条件は道のタグから読む事実だけを
    #: 読む（`undeclared_references`）。空の分け方は表の行にならず読み戻せないので、型が断る。
    attached_classes: dict[str, Annotated[list[str], Field(min_length=1)]]
    #: 分け方 → 引いた地図で描かない区分の鍵。どれかの分け方で当たる道（路地・札の無い遊歩道・階段等の細い道）は、
    #: `domain/region.py: ROAD_SURFACE_ALL_WAYS_MIN_ZOOM`より引いた地図の道の線・レンズ・押した道の小窓に出さない
    #: （`domain/drawn_roads.py: drawn_rows`）。ルートの生成は読まない。空の分け方は表の行にならず読み戻せないので、型が断る。
    detail_classes: dict[str, Annotated[list[str], Field(min_length=1)]]
    #: 分け方 → 区間の小窓で言わない区分の鍵。言わなくても利用者が前提にしている区分（舗装した路面等）で、出しても区間の様子を
    #: 何も伝えない。画面の設定の区分の項（`domain/road_class_catalog.py: RoadClassView.assumed`）で配るだけで、振り分けにも
    #: ルートの生成にも効かない。空の分け方は表の行にならず読み戻せないので、型が断る。
    assumed_classes: dict[str, Annotated[list[str], Field(min_length=1)]]
    #: ルートの難所（`domain/hard_spots.py`）だけが読む区分。分け方 → 区分の鍵で、順に、転びやすい路面・幹線・トンネル（幹線にも
    #: 当たるトンネルが難所）。どれも公開した分け方のものだけが効く。空の分け方は表の行にならず読み戻せないので、型が断る。
    slippery_classes: dict[str, Annotated[list[str], Field(min_length=1)]]
    arterial_classes: dict[str, Annotated[list[str], Field(min_length=1)]]
    tunnel_classes: dict[str, Annotated[list[str], Field(min_length=1)]]
    avoidance_classifications: dict[str, AvoidanceClassification]

    def rolling_resistance_tuning_ids(self) -> dict[str, str]:
        """走行モデルが転がり抵抗に読む分け方の、区分 → 転がり抵抗の較正値のid（分け方を指していなければ空）。"""
        return self.rolling_resistance_classes.get(self.rolling_resistance_classification or "", {})


EMPTY_ROAD_CLASSES = RoadClassDefinitions(
    classifications={},
    map_layers={},
    rolling_resistance_classification=None,
    rolling_resistance_classes={},
    walking_classes={},
    carrying_classes={},
    attached_classes={},
    detail_classes={},
    assumed_classes={},
    slippery_classes={},
    arterial_classes={},
    tunnel_classes={},
    avoidance_classifications={},
)

def _condition_facts(classification: RoadClassification) -> dict[str, None]:
    """分け方の区分の条件が読む事実の材料のid（現れた順）。"""
    return dict.fromkeys(fact for road_class in classification.classes.values()
                         for condition in road_class.conditions for fact in condition)


def fact_keys(definitions: RoadClassDefinitions) -> list[str]:
    """区分の条件と地図の線の層の「データなし」が読む事実の材料のid（区分の列と層の値を作るのに要る列）。"""
    keys = {fact for classification in definitions.classifications.values() for fact in _condition_facts(classification)}
    keys |= {layer.no_data_fact_key for layer in definitions.map_layers.values() if layer.no_data_fact_key is not None}
    return sorted(keys)


def attached_fact_keys(definitions: RoadClassDefinitions) -> list[str]:
    """車道に付く区分を持つ分け方の条件が読む事実の材料のid（`selected_rows`で車道に付く区分を当てるのに要る列）。"""
    return sorted({fact for key in definitions.attached_classes for fact in _condition_facts(definitions.classifications[key])})


def undeclared_references(definitions: RoadClassDefinitions) -> list[str]:
    """コードの宣言を名指す値のうち、宣言に無いもの（運用者が読む文）。空なら全部が宣言にある。書く側（管理APIの入れ替え）は
    これで断り、起動時の読み込みはこれで止まるので、読む側は宣言に無い値を受け取らない。"""
    problems = [
        f"区分「{class_key}」（分け方 {key}）の条件の事実 {fact_key} は材料にありません"
        for key, classification in definitions.classifications.items()
        for class_key, road_class in classification.classes.items()
        for fact_key in dict.fromkeys(fact for condition in road_class.conditions for fact in condition)
        if fact_key not in MATERIAL_CATALOG
    ]
    problems += [
        f"車道に付く区分を持つ分け方 {key} の条件の事実 {fact_key} は道のタグから読む事実ではありません"
        for key, classification in definitions.classifications.items() if key in definitions.attached_classes
        for fact_key in _condition_facts(classification)
        if (spec := MATERIAL_CATALOG.get(fact_key)) is not None and (spec.value_sql is None or not reads_way_only(spec.value_sql))
    ]
    groups = {category.key for category in MAP_LAYER_CATEGORIES}
    for key, layer in definitions.map_layers.items():
        if layer.group_key not in groups:
            problems.append(f"地図の線の層 {key} のまとめ先 {layer.group_key} は地図の種別にありません")
        if layer.tone not in NOMINAL_TONES:
            problems.append(f"地図の線の層 {key} の色の段 {layer.tone} はありません")
        if layer.no_data_fact_key is not None and layer.no_data_fact_key not in MATERIAL_CATALOG:
            problems.append(f"地図の線の層 {key} のデータなしの事実 {layer.no_data_fact_key} は材料にありません")
    problems += [
        f"転がり抵抗の区分 {key}.{class_key} の較正値 {tuning_id} は較正値の宣言にありません"
        for key, classes in definitions.rolling_resistance_classes.items()
        for class_key, tuning_id in classes.items()
        if tuning_id not in TUNING_PARAMETERS_BY_ID
    ]
    return problems


#: プロセス内の道の区分。起動で読み込む（`services/road_class_service.py: refresh_road_classes`）。読むのは入口（services・batch・道具）だけ。
_loaded = LoadedAtStartup[RoadClassDefinitions]("道の区分")
current_road_classes = _loaded.current
replace_road_classes = _loaded.replace


def published_map_layers(definitions: RoadClassDefinitions) -> list[tuple[str, RoadMapLayer]]:
    """公開した分け方の地図の線の層を、画面が出す並び（群は`domain/map_display.py: MAP_LAYER_CATEGORIES`の順、その中は層の
    `sort_order`の順）で。凡例と道路タブの見出しが同じ並びに従う。知らない群の層は最後に置く。"""
    groups = [category.key for category in MAP_LAYER_CATEGORIES]

    def position(item: tuple[str, RoadMapLayer]) -> tuple[int, int]:
        group = item[1].group_key
        return (groups.index(group) if group in groups else len(groups), item[1].sort_order)

    published = (item for item in definitions.map_layers.items() if definitions.classifications[item[0]].is_published)
    return sorted(published, key=position)


def class_labels(classification: RoadClassification | None) -> dict[str, str]:
    """分け方の区分の鍵 → 区分の名前（分け方が無ければ空）。"""
    return {} if classification is None else {key: road_class.label for key, road_class in classification.classes.items()}


def class_material_id(classification_key: str) -> str:
    """分け方の区分の列の材料のid。区分の列は材料の列と同じ経路で運び、軸からも材料として選べる（`material_spec`）。"""
    return f"{CLASS_MATERIAL_PREFIX}{classification_key}"


def class_columns(
    definitions: RoadClassDefinitions, columns: Mapping[str, MaterialColumn], n: int
) -> dict[str, CategoricalColumn]:
    """分け方ごとの区分の列（鍵は`class_material_id`、値は区分の鍵）。どの区分にも当たらない道は値なしで、2つ以上の区分に
    当たる道は当たった区分の組（`domain/attributes.py: combined_value`）。"""
    return {class_material_id(key): _class_column(classification, columns, n)
            for key, classification in definitions.classifications.items()}


def _class_column(classification: RoadClassification, columns: Mapping[str, MaterialColumn], n: int) -> CategoricalColumn:
    keys = list(classification.classes)
    # 区間ごとに、当たった区分をビットに立てた数（区分 i が i 番目のビット）。組の種類は区分の数よりずっと少なく、組ごとに番号を振る。
    bits = np.zeros(n, dtype=np.int64)
    for i, road_class in enumerate(classification.classes.values()):
        bits |= conditions_match(road_class.conditions, columns, n).astype(np.int64) << i
    combos, codes = np.unique(bits, return_inverse=True)
    vocab = [combined_value(key for i, key in enumerate(keys) if int(combo) >> i & 1) for combo in combos]
    code_of = {value: code for code, value in enumerate(dict.fromkeys([None, *vocab]))}
    return CategoricalColumn(np.array([code_of[value] for value in vocab], dtype=np.int16)[codes.reshape(-1)],
                             tuple(code_of))


def selected_rows(definitions: RoadClassDefinitions, selection: Mapping[str, list[str]], facts: Mapping[str, MaterialColumn],
                  n: int) -> np.ndarray:
    """道ごとに、選んだ区分（分け方 → 区分の鍵の並び）のどれかに当たるか（`class_rows`）。区分の列は選んだ分け方の分だけ作る。
    `facts`は選んだ分け方の条件が読む事実の列を持つ。"""
    classes = {class_material_id(key): _class_column(definitions.classifications[key], facts, n) for key in selection}
    return class_rows(classes, selection, n)


def class_rows(columns: Mapping[str, MaterialColumn], selection: Mapping[str, list[str]], n: int) -> np.ndarray:
    """道ごとに、選んだ区分（分け方 → 区分の鍵の並び）のどれかに当たるか。どれかの分け方で当たれば当たる。`columns`は選んだ
    分け方の区分の列（`class_columns`）を持つ。"""
    rows = np.zeros(n, dtype=np.bool_)
    for key, class_keys in selection.items():
        column = cast(CategoricalColumn, columns[class_material_id(key)])
        rows |= column.matches(class_keys)
    return rows


def layer_columns(
    definitions: RoadClassDefinitions, columns: Mapping[str, MaterialColumn]
) -> dict[str, CategoricalColumn]:
    """公開した分け方の地図の線の層ごとの値（鍵は分け方）。地図の線とルートの区間の帯が読む。値は区分の鍵で、区分の外は値なし、
    区分の外で層の`no_data_fact_key`の事実も無い道は`NO_DATA_VALUE`。`columns`は事実と区分の列（`class_columns`）を持つ。"""
    result: dict[str, CategoricalColumn] = {}
    for key, layer in definitions.map_layers.items():
        if not definitions.classifications[key].is_published:
            continue
        column = cast(CategoricalColumn, columns[class_material_id(key)])
        if layer.no_data_fact_key is not None:
            missing = (column.codes == 0) & ~fact_present(columns[layer.no_data_fact_key])
            column = CategoricalColumn(
                np.where(missing, len(column.vocab), column.codes).astype(np.int16), (*column.vocab, NO_DATA_VALUE)
            )
        result[key] = column
    return result


def _class_material_spec(key: str, classification: RoadClassification) -> RoadClassMaterial:
    return RoadClassMaterial(
        material_id=class_material_id(key),
        label=classification.label,
        description=classification.description or classification.label,
        coverage=CoverageExcluded(reason="道の区分から都度作る値で、DBに静的な値を持たない", missing_semantics="unknown"),
        value_labels=class_labels(classification),
    )


def material_spec(material_id: str, definitions: RoadClassDefinitions) -> MaterialSpec | None:
    """材料idの宣言。`domain/material_catalog.py: MATERIAL_CATALOG`の材料と、道の区分から作る材料（`class:<分け方>`、区分
    `definitions`の分け方ごとに1つ）を引く。無い材料idにはNoneを返す。"""
    spec = MATERIAL_CATALOG.get(material_id)
    if spec is not None:
        return spec
    if not material_id.startswith(CLASS_MATERIAL_PREFIX):
        return None
    key = material_id.removeprefix(CLASS_MATERIAL_PREFIX)
    classification = definitions.classifications.get(key)
    return _class_material_spec(key, classification) if classification is not None else None


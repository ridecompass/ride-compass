"""道の材料（material）の正式カタログ。

費用の軸の道のストレスの軸（`domain/cost_axes.py: BurdenAxis`の`burden.material`）・走行モデル・地図が参照する材料idの単一ソース（詳細は
docs/modules/backend/evaluation-scoring.md「材料カタログ」参照）。

**材料の「登録」と「費用の軸での利用」は独立している**: 今の費用の軸が使わない生データ
（highway・surface・smoothness等）も、「費用や地図描画に使えそうな生データ」として本カタログへ
網羅的に登録する。登録済みでも道のストレスの軸が名指さなければ費用には使われない。

本カタログの材料はGUIから追加・編集・削除できず（コード変更＋デプロイが前提）、ビルド時の生成物
（`scripts/export_openapi.py`が書き出す`material-catalog.json`）へ書き出す。道の区分から作る材料（`class:<分け方>`）は
本カタログの外で、管理DBの区分から実行時に作る（`domain/road_classes.py: material_spec`）。
"""

from collections import Counter
from typing import Literal

from pydantic import ConfigDict, Field, field_validator, model_validator

from app.domain.landcover import (
    LANDCOVER_CLASSES,
    LandcoverClass,
    landcover_key,
)
from app.domain.divided_carriageway import DIVIDED_ROAD_NOTE, oneway_material_sql
from app.domain.registry import PrimaryAttributeSpec
from app.domain.tuning import (
    LANDCOVER_RING_INNER_ID,
    LANDCOVER_RING_OUTER_ID,
    TUNING_PARAMETERS_BY_ID,
)
from app.domain.traffic_regulation import (
    DIRECTED_REGULATION_KINDS,
    EDGE_REGULATION_KINDS,
    REGULATION_SPECS,
    RegulationSpec,
)
from app.domain.primary_attributes import (
    PRIMARY_ATTRIBUTES,
    ATTR_CYCLEWAY,
    ATTR_ELEVATION,
    ATTR_HIGHWAY,
    ATTR_INTERSECTION,
    ATTR_LANDCOVER,
    ATTR_LANES,
    ATTR_LIT,
    ATTR_MAXSPEED,
    ATTR_MOTOR_VEHICLE_ACCESS,
    ATTR_ONEWAY,
    ATTR_STOP_POI,
    ATTR_SURFACE,
    ATTR_TRACKTYPE,
    ATTR_TUNNEL,
)

from app.domain.material_sql import (
    BICYCLE_NORMALIZED_SQL,
    BRIDGE_STRUCTURE_VALUES,
    CYCLEWAY_HIGHWAY,
    CYCLEWAY_LANE_VALUES,
    CYCLEWAY_SHARED_VALUES,
    CYCLEWAY_TRACK_VALUES,
    SHARED_PEDESTRIAN_PATH_NOTE,
    SHARED_PEDESTRIAN_PATH_SQL,
    TUNNEL_STRUCTURE_VALUES,
    LANES_COUNT_CASE_SQL,
    MAXSPEED_KMH_CASE_SQL,
    SMOOTHNESS_NORMALIZED_SQL,
    SURFACE_NORMALIZED_SQL,
    TRACKTYPE_NORMALIZED_SQL,
    cycleway_has_value_sql,
    landcover_value_sql,
    poi_count_value_sql,
    BRIDGE_NORMALIZED_SQL,
    CYCLEWAY_TAG_NAMES,
    HIGHWAY_SQL,
    IS_BRIDGE_SQL,
    IS_TUNNEL_SQL,
    LIT_NORMALIZED_SQL,
    MOTOR_VEHICLE_NORMALIZED_SQL,
    TUNNEL_NORMALIZED_SQL,
    tag_is_value_sql,
    normalized_tag_sql,
    tag_absent_is_false_sql,
    tag_note,
)
from app.domain.traffic import (
    BARRIER_VALUES,
    INTERSECTION_DEGREE_THRESHOLD,
    POI_COUNT_KINDS,
    poi_density_material_id,
)
from app.domain.strict_model import StrictModel
from app.domain.material_coverage_spec import (
    CoverageExcluded,
    EdgeMaterialCoverageSpec,
    MaterialCoverage,
    MissingSemantics,
    NetworkMaterialCoverageSpec,
    WayMaterialCoverageSpec,
)
from app.domain.material_value_labels import (
    ACCESS_VALUE_LABELS,
    BICYCLE_ROUTE_NETWORK_VALUE_LABELS,
    CLASS_BICYCLE_VALUE_LABELS,
    CYCLEWAY_VALUE_LABELS,
    FOOTWAY_VALUE_LABELS,
    HIGHWAY_VALUE_LABELS,
    MOTORROAD_VALUE_LABELS,
    RAMP_BICYCLE_VALUE_LABELS,
    RAMP_STROLLER_VALUE_LABELS,
    RAMP_VALUE_LABELS,
    SEGREGATED_VALUE_LABELS,
    SERVICE_VALUE_LABELS,
    SMOOTHNESS_VALUE_LABELS,
    SURFACE_VALUE_LABELS,
    TRACKTYPE_VALUE_LABELS,
)


def _landcover_coverage(key: str) -> EdgeMaterialCoverageSpec:
    """土地被覆1クラスの欠損判定。クラスごとに書き写すと、増えたときここだけ取り残される。

    **値を読む列そのものを数える**（`landcover_value_sql`が読む`em.lc_*`）。
    別の表を数えると、値が空でも「揃っている」と報告しうる。列がNULLなら値が無い
    （NULLの意味は`docs/modules/backend/static-road-attributes.md`「値が無ければNULL」）。
    """
    return EdgeMaterialCoverageSpec(
        present_condition=f"{landcover_value_sql(key)} IS NOT NULL",
        source=f"edge_landcover.lc_{key}（derive_landcoverの計算済み値）の有無",
        missing_semantics="unknown",
    )


def _tag_coverage(value_sql: str, source: str, missing_semantics: MissingSemantics) -> WayMaterialCoverageSpec:
    """OSM wayの1つのタグから読む材料の欠損判定。値の式がNULLなら欠損に数える。"""
    return WayMaterialCoverageSpec(
        missing_condition=f"{value_sql} IS NULL",
        source=f"OSM wayのタグ {source}",
        missing_semantics=missing_semantics,
    )


_CYCLEWAY_TAGS_COVERAGE = WayMaterialCoverageSpec(
    missing_condition=" AND ".join(f"tags->>'{tag}' IS NULL" for tag in CYCLEWAY_TAG_NAMES),
    source=f"OSM wayのタグ {' / '.join(CYCLEWAY_TAG_NAMES)}（いずれも無い場合に欠損）",
    missing_semantics="definite",
)
#: 街灯・自動車の通行止めを判定するタグと値。判定の式と説明の文が同じ組を引く。
_LIT_YES = ("lit", "yes")
_MOTOR_VEHICLE_NO = ("motor_vehicle", "no")
#: 生データの道は親の表のCHECK（`infrastructure/source_models.py: source_features_way_has_kind`）でhighwayを必ず持つ。
_HIGHWAY_ALWAYS_PRESENT = "生データの道はDBの制約でhighwayタグを必ず持ち、欠損が無い"
_EDGE_COUNTS_COVERAGE = EdgeMaterialCoverageSpec(
    present_condition="em.intersection_count IS NOT NULL",
    source="区間の数の表（edge_counts）に行があるか",
    missing_semantics="unknown",
)
_MAXSPEED_COVERAGE = _tag_coverage(f"({MAXSPEED_KMH_CASE_SQL})", "maxspeed（数値として解釈できない値も欠損に含む）", "unknown")


MaterialDType = Literal["numeric", "boolean", "categorical"]

#: 材料の値の出どころ。`db`はDBの値式（`MaterialSpec.value_sql`）で求める。`road_class`は道の区分から都度作る
#: （`domain/road_classes.py: class_columns`）。`profile`は道路網の配列を作るときに区間の断面から求める
#: （`domain/road_network_build.py`）。`regulation`は区間に当たった交通規制の組から、時刻を決めて求める
#: （`domain/traffic_regulation.py`。配列の列の値は時刻で変わらない組だけで決めた値）。
_MaterialSource = Literal["db", "road_class", "profile", "regulation"]


class MaterialSpec(StrictModel):
    model_config = ConfigDict(frozen=True, arbitrary_types_allowed=True)

    material_id: str
    label: str
    # 材料が何の値かの説明。費用の軸の定義を書く人が材料を選ぶときに読む。
    description: str = Field(min_length=1)
    dtype: MaterialDType
    # 値の単位（凡例・数値表示用の表記、無次元・真偽値・カテゴリ値は空文字）。材料の生値を表示するときの単位の唯一の正。
    unit: str = ""
    # MVTタイルへ既に焼き込み済みのプロパティ名。Noneは「タイル非依存」（GSI標高の都度取得、
    # 気象の動的取得、レシピ合成値等）。
    # 押した道の小窓は、この名前で道路網の配列の値を出す（`domain/feature_materials.py: FeatureMaterials.tile_properties`）。
    tile_property: str | None
    # この材料の由来となる一次属性。`domain/primary_attributes.py: PRIMARY_ATTRIBUTES`の要素そのものを、表の中で付けた名前で指す
    # （表の外の宣言は`_check_primary_attribute_is_declared`が断る）。
    # 材料id（例: highway_is_cycleway・maxspeed_kmh・intersection_count_per_km）と一次属性id
    # （例: cycleway・maxspeed・intersection）は名前が異なる別の名前空間のため、対応が
    # 自明でない材料には明示的にここへ書く。Noneは「対応する一次属性が無い」（一次属性未登録の
    # bridge/smoothness等）。
    primary_attribute: PrimaryAttributeSpec | None = None
    # 値の出どころ（`_MaterialSource`）。値式・欠損率の測り方との揃いは`_check_fields_match_the_source`が見る。
    source: _MaterialSource = "db"
    # この材料の値をDBから求めるSQL式。読み出し側がFROM句で固定の別名（`material_sql.py`の
    # モジュールの説明の表）を用意し、この式をそのまま並べる。出どころが`db`の材料だけが持つ。
    # **材料の値の求め方をここ以外へ書かない**
    # （設計原則 構造仕様8。別の辞書へ分けると、材料を増やしたとき片方が取り残される）。
    value_sql: str | None = None
    # 値式の値（区間の量）を、区間の長さ1kmあたりにして持つか。割り算は道路網の配列を作るときに材料を読んだ直後の1か所
    # （`infrastructure/road_network_assembly.py: build`が`domain/road_network_build.py: per_km`で割る）だけが持ち、SQLへ写さない。
    per_km: bool = False
    # 欠損率の測り方（`/admin`の材料タブ）。`CoverageExcluded`を含む3択で、**どれかを必ず
    # 持つ**——「どちらの一覧にも載っていない材料」を型として作れなくする。中身は
    # `value_sql`から導けない（「値がいくつか」と「元データがあるか」は別の問い。
    # 例: `lit`の値は欠損をfalseへ畳むが、欠損率はタグの有無を数える）。
    coverage: MaterialCoverage
    # 材料の値（OSMタグ生値）ごとの日本語ラベル対訳表（タグ値→ラベル）。
    # highway/surface/smoothnessのようなオープンエンドな多値材料だけが持つ（他は空dict）。
    # 値ごとの表示ラベルの単一ソース。
    value_labels: dict[str, str] = {}

    def full_label(self) -> str:
        """材料名を「論理名 - 物理名」形式の表示用ラベルにする（例: "道路種別 - highway"）。"""
        return f"{self.label} - {self.material_id}"

    @field_validator("primary_attribute")
    @classmethod
    def _check_primary_attribute_is_declared(cls, attr: PrimaryAttributeSpec | None) -> PrimaryAttributeSpec | None:
        """表の要素そのものだけを受ける。地図の表示の軸は材料を宣言そのもので照らし（`display_axis_missing_semantics`）、
        地図の表示は`attr_id`で地図の層を引くので、表の外の宣言（同じ`attr_id`の写しも）を指す材料は、どちらかの連動を黙って外す。"""
        if attr is not None and not any(attr is declared for declared in PRIMARY_ATTRIBUTES):
            raise ValueError(f"{attr.attr_id}: 材料の一次属性は`primary_attributes.py: PRIMARY_ATTRIBUTES`の要素そのものを指す")
        return attr

    @model_validator(mode="after")
    def _check_fields_match_the_dtype(self) -> "MaterialSpec":
        """dtypeと噛み合わない宣言を登録時に落とす。通すと、その材料を選んだ画面だけが
        黙って何も出さない（対訳の効かない値）。"""
        if self.value_labels and self.dtype != "categorical":
            raise ValueError(f"{self.material_id}: value_labelsはcategorical材料の値にだけ付く")
        if self.tile_property is not None and self.source == "road_class":
            # タイルの名前で出す値は、道路網の配列の列から読む。道の区分から作る材料は配列に列が無い。
            raise ValueError(f"{self.material_id}: 道の区分から作る材料はタイルの名前を持たない")
        return self

    @model_validator(mode="after")
    def _check_fields_match_the_source(self) -> "MaterialSpec":
        """出どころと噛み合わない宣言を登録時に落とす。値式を持つのにDB以外とした材料は値式が行列へ載って
        都度の値と二重になり、値式を持たないのにDBとした材料は行列に列が無く、どの軸でも黙って欠損になる。"""
        if (self.source == "db") != (self.value_sql is not None):
            raise ValueError(f"{self.material_id}: 値式（value_sql）は出どころがdbの材料だけが持つ")
        if self.per_km and not (self.source == "db" and self.dtype == "numeric"):
            raise ValueError(f"{self.material_id}: 1kmあたりにする（per_km）のは、値式を持つ数値の材料だけ")
        if self.source == "road_class" and not isinstance(self.coverage, CoverageExcluded):
            # 欠損率はDBの元データを数えるので、道の区分から作る材料には数える相手が無い（断面から求める材料は、断面の表を数える）。
            raise ValueError(f"{self.material_id}: 道の区分から作る材料は欠損率を測らない（CoverageExcluded）")
        return self


#: cyclewayの各タグが道のどちら側を指すか（材料の説明に添える）。タグを足して書き漏らすとimport時に落ちる。
_CYCLEWAY_SIDE_NOTES: dict[str, str] = {
    "cycleway": "",
    "cycleway:left": "のうち、道の形の向きの左側のもの",
    "cycleway:right": "のうち、道の形の向きの右側のもの",
    "cycleway:both": "のうち、両側のもの",
}


def _tag_fact_material(
    tag: str,
    label: str,
    meaning: str,
    value_labels: dict[str, str],
    primary_attribute: PrimaryAttributeSpec,
    missing_semantics: MissingSemantics,
) -> MaterialSpec:
    """道の区分を決める事実として、タグの値を区分へ束ねずに持つ材料。タイルにも道路網にも載せ、
    束ね方を変えてもタイルと道路網を作り直さずに済むようにする。"""
    value_sql = normalized_tag_sql(tag)
    material_id = tag.replace(":", "_")
    return MaterialSpec(
        material_id=material_id,
        label=label,
        description=f"{meaning}OSMのタグ({tag})の値を、区分へ束ねずに持ちます。",
        dtype="categorical",
        tile_property=material_id,
        primary_attribute=primary_attribute,
        value_labels=value_labels,
        value_sql=value_sql,
        coverage=_tag_coverage(value_sql, tag, missing_semantics),
    )


#: 帯の幅は作り直しで変わるので、説明は値ではなく較正値の名前で帯を指す。
_RING_OUTER_LABEL = TUNING_PARAMETERS_BY_ID[LANDCOVER_RING_OUTER_ID].label
_RING_INNER_LABEL = TUNING_PARAMETERS_BY_ID[LANDCOVER_RING_INNER_ID].label


def _landcover_description(cls: LandcoverClass) -> str:
    """表示名だけでは何を含むか読み取れないので、地図の凡例と同じ分類の説明を添える。"""
    return (
        "衛星画像の土地被覆データ（Esri×Impact Observatory）から算出した、道路の周りの帯（幅は較正値の"
        f"「{_RING_OUTER_LABEL}」「{_RING_INNER_LABEL}」）の中の{cls.label}の割合(%)。{cls.label}は、{cls.description}"
    )


def _regulation_description(spec: RegulationSpec) -> str:
    """交通規制の種類の材料の説明。値は OSM のタグから作った規制（`domain/osm_regulations.py`）で決まる。"""
    return (f"OSM のタグから作った{spec.label}の規制（普通自転車も対象のものだけ）が当たった区間の、その時刻に規制が効いているか。"
            "時間・曜日・期間を限る規制は、効いている時刻だけ値を持ちます。規制は道の全区間に当てます。"
            + ("走れる向きの逆の向きに通るときだけ値を持ちます。" if spec.directed else ""))


#: 向きを持つ規制の種類の材料のid。値は区間の向きごとに違い、区間（地図のフィーチャー・書き出しの行）の1つの値にならない。
DIRECTED_REGULATION_MATERIALS = frozenset(kind.value for kind in DIRECTED_REGULATION_KINDS)


#: コードが名指しで読む材料のid。カタログのキーにも同じ定数を使う——綴りを別々に書くと、
#: ずれたときに読む側が材料を見つけられず、黙って欠損として扱う。
GRADIENT_PERCENT = "gradient_percent"
ELEVATION_GAIN_PER_KM = "elevation_gain_m_per_km"
HIGHWAY = "highway"
ONEWAY = "oneway"


#: 区間の標高の断面から求める材料の欠損（道路網の配列の値が無い区間。断面の点が足りない・急すぎて読み違いとした区間を含む）。
_PROFILE_COVERAGE = NetworkMaterialCoverageSpec(source="道路網の配列の値（区間の標高の断面から求めた値）があるか",
                                                missing_semantics="unknown")

MATERIAL_CATALOG: dict[str, MaterialSpec] = {
    GRADIENT_PERCENT: MaterialSpec(
        material_id=GRADIENT_PERCENT,
        label="勾配[符号付き]",
        description="国土地理院の標高データから算出した進行方向の勾配（%）。登り坂はプラス、下り坂はマイナスです。",
        dtype="numeric",
        unit="%",
        # 進行方向で符号が変わる（登りプラス・下りマイナス）ため、1本のWayに往復2つの値を
        # 持ちうる。方向を持たないMVTプロパティ1個には焼き込めないので、地図へは
        # レンズ（`services/lens_service.py`）が辿る向きの値で乗せる。
        tile_property=None,
        primary_attribute=ATTR_ELEVATION,
        source="profile",
        coverage=_PROFILE_COVERAGE,
    ),
    # 勾配の材料と分けて持つ理由と、逆向きの区間で下りの量になることは docs/modules/backend/elevation.md「向きと標高」。
    ELEVATION_GAIN_PER_KM: MaterialSpec(
        material_id=ELEVATION_GAIN_PER_KM,
        label="登りの量",
        description=(
            "国土地理院の標高データから求めた、進行方向に1kmあたり登る高さ（m）。道の中の細かい上り下りの登りを"
            "すべて積み、下りは数えません。橋・トンネルは両端の標高だけで数えます。標高の無い所と、公道としてありえない"
            "急な所（標高データの読み違い）は数えません。"
        ),
        dtype="numeric",
        unit="m/km",
        tile_property=None,
        primary_attribute=ATTR_ELEVATION,
        source="profile",
        coverage=_PROFILE_COVERAGE,
    ),
    # --- 土地被覆のクラス別の割合。`domain/landcover.py: LANDCOVER_CLASSES`から生成する ---
    **{
        cls.percent_field: MaterialSpec(
            material_id=cls.percent_field,
            label=f"{cls.label}被覆率",
            description=_landcover_description(cls),
            dtype="numeric",
            unit="%",
            tile_property=None,
            primary_attribute=ATTR_LANDCOVER,
            value_sql=landcover_value_sql(landcover_key(cls.percent_field)),
            coverage=_landcover_coverage(landcover_key(cls.percent_field)),
        )
        for cls in LANDCOVER_CLASSES
    },
    "intersection_count_per_km": MaterialSpec(
        material_id="intersection_count_per_km",
        label="交差点密度",
        description=f"接続する道路が{INTERSECTION_DEGREE_THRESHOLD}本以上ある交差点の1kmあたりの発生回数。",
        dtype="numeric",
        unit="回/km",
        tile_property=None,
        primary_attribute=ATTR_INTERSECTION,
        value_sql="em.intersection_count",
        per_km=True,
        coverage=_EDGE_COUNTS_COVERAGE,
    ),
    "lit": MaterialSpec(
        material_id="lit",
        label="街灯あり",
        description=f"OSMの街灯タグ({tag_note(*_LIT_YES)})に該当する区間はtrue。タグ不在はfalse（街灯なし扱い）。",
        dtype="boolean",
        tile_property=None,
        primary_attribute=ATTR_LIT,
        value_sql=tag_is_value_sql(*_LIT_YES),
        coverage=_tag_coverage(LIT_NORMALIZED_SQL, "lit（タグ不在は街灯なし扱い）", "definite"),
    ),
    "has_tunnel": MaterialSpec(
        material_id="has_tunnel",
        label="トンネル",
        description=f"OSMのトンネルタグが地中を通るもの({tag_note('tunnel', *TUNNEL_STRUCTURE_VALUES)})に該当する区間はtrue。",
        dtype="boolean",
        tile_property="tunnel",
        primary_attribute=ATTR_TUNNEL,
        value_sql=IS_TUNNEL_SQL,
        coverage=_tag_coverage(TUNNEL_NORMALIZED_SQL, "tunnel（タグ不在は非該当扱い）", "definite"),
    ),
    "bridge": MaterialSpec(
        material_id="bridge",
        label="橋・高架",
        description=f"OSMの橋・高架タグが地面から浮いたもの({tag_note('bridge', *BRIDGE_STRUCTURE_VALUES)})に該当する区間はtrue。",
        dtype="boolean",
        tile_property="bridge",
        value_sql=IS_BRIDGE_SQL,
        coverage=_tag_coverage(BRIDGE_NORMALIZED_SQL, "bridge（タグ不在は非該当扱い）", "definite"),
    ),
    "motor_vehicle_no": MaterialSpec(
        material_id="motor_vehicle_no",
        label="自動車通行不可",
        description=f"OSMのタグ({tag_note(*_MOTOR_VEHICLE_NO)})から判定した、自動車が通行できない区間かどうか。",
        dtype="boolean",
        tile_property=None,
        primary_attribute=ATTR_MOTOR_VEHICLE_ACCESS,
        value_sql=tag_is_value_sql(*_MOTOR_VEHICLE_NO),
        coverage=_tag_coverage(MOTOR_VEHICLE_NORMALIZED_SQL, "motor_vehicle（タグ不在は通行可扱い）", "definite"),
    ),
    ONEWAY: MaterialSpec(
        material_id=ONEWAY,
        label="一方通行",
        description=f"自転車が片方向にしか辿れない一方通行の区間かどうか。物理で片向きにしか走れない道（ランプ・環状交差点）と、"
                    "OSM のタグ（`oneway`等）から作った、普通自転車も対象とする一方通行の規制が片向きだけに当たる区間（時間帯のある規制は、"
                    "時刻を選んだ地図ではその時刻に効く間だけ、選ばない地図では一日中効く規制だけを数える）。"
                    f"{DIVIDED_ROAD_NOTE}の片側は一方通行に数えない。",
        dtype="boolean",
        tile_property="oneway",
        primary_attribute=ATTR_ONEWAY,
        value_sql=oneway_material_sql("wm.direction", "wm.divided"),
        coverage=CoverageExcluded(
            reason="way_directions.directionはNOT NULL列で、タグ不在は双方向(both)に解決済み（欠損の概念が無い）",
            missing_semantics="definite",
        ),
    ),
    "maxspeed_kmh": MaterialSpec(
        material_id="maxspeed_kmh",
        label="制限速度",
        description="OSMの制限速度タグ(maxspeed)から解析した制限速度（km/h）。",
        dtype="numeric",
        unit="km/h",
        tile_property=None,
        primary_attribute=ATTR_MAXSPEED,
        value_sql=MAXSPEED_KMH_CASE_SQL,
        coverage=_MAXSPEED_COVERAGE,
    ),
    # 道の区分の条件は分類と真偽の材料にだけ書けるので、制限速度を値ごとに書けるよう、同じ値を分類でも持つ。
    "maxspeed_kmh_value": MaterialSpec(
        material_id="maxspeed_kmh_value",
        label="制限速度[値ごと]",
        description="OSMの制限速度タグ(maxspeed)から解析した制限速度（km/h）を、数の大小でなく値ごとに分けて持ちます。"
                    "道の区分の条件に値（例: 60・80）を並べて書けます。",
        dtype="categorical",
        tile_property=None,
        primary_attribute=ATTR_MAXSPEED,
        value_sql=f"({MAXSPEED_KMH_CASE_SQL})::text",
        coverage=_MAXSPEED_COVERAGE,
    ),
    "lanes_count": MaterialSpec(
        material_id="lanes_count",
        label="車線数",
        description="OSMの車線数タグ(lanes)から解析した車線数。",
        dtype="numeric",
        tile_property=None,
        primary_attribute=ATTR_LANES,
        value_sql=LANES_COUNT_CASE_SQL,
        coverage=_tag_coverage(f"({LANES_COUNT_CASE_SQL})", "lanes（数値として解釈できない値も欠損に含む）", "unknown"),
    ),
    HIGHWAY: MaterialSpec(
        material_id=HIGHWAY,
        label="道路種別",
        description="OSMの道路種別タグ(highway)の生値（例: residential/primary/cycleway等）。道の区分の条件に値ごとに書けます。",
        dtype="categorical",
        # 正準の閉じた値集合はこのプロジェクトで管理していない（OSMタグの生値のため）。
        tile_property="highway",
        primary_attribute=ATTR_HIGHWAY,
        value_labels=HIGHWAY_VALUE_LABELS,
        value_sql=HIGHWAY_SQL,
        coverage=CoverageExcluded(reason=_HIGHWAY_ALWAYS_PRESENT, missing_semantics="unknown"),
    ),
    "surface": MaterialSpec(
        material_id="surface",
        label="路面種別",
        description="OSMの路面種別タグ(surface)の生値（例: asphalt/gravel等）。路面の区分より細かく、道の区分の条件に値ごとに書けます。",
        dtype="categorical",
        # タグの値そのもの（正規化: lower/btrim）。
        tile_property="surface",
        primary_attribute=ATTR_SURFACE,
        value_labels=SURFACE_VALUE_LABELS,
        value_sql=SURFACE_NORMALIZED_SQL,
        coverage=_tag_coverage(SURFACE_NORMALIZED_SQL, "surface", "unknown"),
    ),
    # 自転車の走る所の分類を、材料の側で正規化したフラグ群。読む側はタグの読み方を知らない。
    "highway_is_cycleway": MaterialSpec(
        material_id="highway_is_cycleway",
        label="道路種別が自転車専用道",
        description=f"道路種別(highway)自体が自転車専用道({tag_note('highway', CYCLEWAY_HIGHWAY)})かどうか。",
        dtype="boolean",
        tile_property=None,
        # 判定式はhighway生タグを見るが、意味的にはこの群の他の材料と同じ「自転車走行環境の
        # 分類」という1つのまとまりのため、cycleway_has_track等と同じ一次属性へ寄せる。
        primary_attribute=ATTR_CYCLEWAY,
        value_sql=f"{HIGHWAY_SQL} = '{CYCLEWAY_HIGHWAY}'",
        coverage=CoverageExcluded(reason=_HIGHWAY_ALWAYS_PRESENT, missing_semantics="definite"),
    ),
    "cycleway_has_track": MaterialSpec(
        material_id="cycleway_has_track",
        label="自転車道(track)を併設",
        description=f"車道と分離された自転車道({tag_note('cycleway', *CYCLEWAY_TRACK_VALUES)})を併設しているかどうか。",
        dtype="boolean",
        tile_property=None,
        primary_attribute=ATTR_CYCLEWAY,
        value_sql=cycleway_has_value_sql(*CYCLEWAY_TRACK_VALUES),
        coverage=_CYCLEWAY_TAGS_COVERAGE,
    ),
    "cycleway_has_lane": MaterialSpec(
        material_id="cycleway_has_lane",
        label="自転車レーン(lane)を併設",
        description=f"車道上に線で区切られた自転車レーン({tag_note('cycleway', *CYCLEWAY_LANE_VALUES)})を併設しているかどうか。",
        dtype="boolean",
        tile_property=None,
        primary_attribute=ATTR_CYCLEWAY,
        value_sql=cycleway_has_value_sql(*CYCLEWAY_LANE_VALUES),
        coverage=_CYCLEWAY_TAGS_COVERAGE,
    ),
    "cycleway_has_shared": MaterialSpec(
        material_id="cycleway_has_shared",
        label="バス共用等の自転車レーンを併設",
        description=(
            "バス専用レーン共用など、簡易な自転車レーン"
            f"({tag_note('cycleway', *CYCLEWAY_SHARED_VALUES)})を併設しているかどうか。"
        ),
        dtype="boolean",
        tile_property=None,
        primary_attribute=ATTR_CYCLEWAY,
        value_sql=cycleway_has_value_sql(*CYCLEWAY_SHARED_VALUES),
        coverage=_CYCLEWAY_TAGS_COVERAGE,
    ),
    "shared_pedestrian_path": MaterialSpec(
        material_id="shared_pedestrian_path",
        label="歩行者自転車共用道",
        description=(
            "車道と分離された歩行者道のうち、自転車の通行が認められている区間"
            f"（河川敷サイクリングロード等、{SHARED_PEDESTRIAN_PATH_NOTE}）かどうか。"
        ),
        dtype="boolean",
        tile_property=None,
        primary_attribute=ATTR_CYCLEWAY,
        value_sql=tag_absent_is_false_sql(SHARED_PEDESTRIAN_PATH_SQL),
        coverage=_tag_coverage(BICYCLE_NORMALIZED_SQL, f"bicycle（{SHARED_PEDESTRIAN_PATH_NOTE}で判定、タグ不在は非該当扱い）", "definite"),
    ),
    # --- 自転車ルートの関係（道が入っている関係から求めた値。`way_bicycle_routes`） ---
    "bicycle_route": MaterialSpec(
        material_id="bicycle_route",
        label="自転車ルートに入る",
        description="OSMの自転車ルートの関係（荒川サイクリングロード等の、名前の付いた自転車の道の連なり）に入っている道かどうか。",
        dtype="boolean",
        tile_property=None,
        value_sql="coalesce(wm.in_bicycle_route, false)",
        coverage=CoverageExcluded(
            reason="自転車ルートの関係に入っていない道は偽で、値が欠けることが無い",
            missing_semantics="definite",
        ),
    ),
    "mtb_route": MaterialSpec(
        material_id="mtb_route",
        label="MTBのルートに入る",
        description="OSMのMTB（マウンテンバイク）のルートの関係に入っている道かどうか。",
        dtype="boolean",
        tile_property=None,
        value_sql="coalesce(wm.in_mtb_route, false)",
        coverage=CoverageExcluded(
            reason="MTBのルートの関係に入っていない道は偽で、値が欠けることが無い",
            missing_semantics="definite",
        ),
    ),
    "bicycle_route_network": MaterialSpec(
        material_id="bicycle_route_network",
        label="自転車ルートの種類",
        description="道が入っている自転車・MTBのルートと、それを束ねる親のルートの種類（OSMの関係のタグnetwork）。2つ以上の種類に入る道は全部の種類を持ちます。",
        dtype="categorical",
        tile_property=None,
        value_labels=BICYCLE_ROUTE_NETWORK_VALUE_LABELS,
        value_sql="wm.route_network",
        coverage=CoverageExcluded(
            reason="値が無いのは、自転車ルートの関係に入っていないか、入っている関係と束ねる親のどれも種類（network）のタグを持たないこと",
            missing_semantics="definite",
        ),
    ),
    # --- 道の区分を決める事実（タグの値を束ねずに持つ）。道の区分の条件はこれらを読む ---
    **{
        kind.value: MaterialSpec(
            material_id=kind.value,
            label=spec.label,
            description=_regulation_description(spec),
            dtype="categorical",
            tile_property=None,
            value_labels=spec.values,
            source="regulation",
            coverage=CoverageExcluded(
                reason="規制が当たった区間だけが値を持ち、値が無いのは規制が無いこと（データの欠けではない）",
                missing_semantics="definite",
            ),
        )
        for kind, spec in REGULATION_SPECS.items() if kind in EDGE_REGULATION_KINDS
    },
    "bicycle": _tag_fact_material(
        "bicycle", "自転車の通行", "自転車が通ってよいか（禁止・指定・許可等）。",
        ACCESS_VALUE_LABELS, ATTR_CYCLEWAY, "unknown",
    ),
    "foot": _tag_fact_material(
        "foot", "歩行者の通行", "歩行者が通ってよいか（禁止・指定・許可等）。",
        ACCESS_VALUE_LABELS, ATTR_CYCLEWAY, "unknown",
    ),
    "segregated": _tag_fact_material(
        "segregated", "歩行者との分離", "自転車と歩行者が通る道で、通る所が分けられているか。",
        SEGREGATED_VALUE_LABELS, ATTR_CYCLEWAY, "unknown",
    ),
    "motorroad": _tag_fact_material(
        "motorroad", "自動車専用道路", "高速道路でない道が、自動車専用の標識を持つか。",
        MOTORROAD_VALUE_LABELS, ATTR_HIGHWAY, "definite",
    ),
    "footway": _tag_fact_material(
        "footway", "歩道の種類", "歩道（highway=footway）の種類（車道沿いの歩道・横断歩道等）。",
        FOOTWAY_VALUE_LABELS, ATTR_HIGHWAY, "definite",
    ),
    "service": _tag_fact_material(
        "service", "施設内通路の種類", "施設内通路（highway=service）の種類（路地・駐車場の通路・私道の出入り等）。",
        SERVICE_VALUE_LABELS, ATTR_HIGHWAY, "definite",
    ),
    "ramp": _tag_fact_material(
        "ramp", "階段の斜面", "階段（highway=steps）に、自転車・ベビーカー・車椅子等を担がずに通せる斜面があるか。",
        RAMP_VALUE_LABELS, ATTR_HIGHWAY, "definite",
    ),
    "ramp_bicycle": _tag_fact_material(
        "ramp:bicycle", "階段の自転車の溝", "階段（highway=steps）に、自転車を担がずに押して上り下りできる溝があるか。",
        RAMP_BICYCLE_VALUE_LABELS, ATTR_HIGHWAY, "definite",
    ),
    "ramp_stroller": _tag_fact_material(
        "ramp:stroller", "階段のベビーカーの溝", "階段（highway=steps）に、ベビーカーや自転車を押して上がれる溝があるか。",
        RAMP_STROLLER_VALUE_LABELS, ATTR_HIGHWAY, "definite",
    ),
    "class_bicycle": _tag_fact_material(
        "class:bicycle", "自転車での走りやすさの評価",
        "地図を描いた人が付けた、ふつうの自転車乗りにとってその道を選びたいかの主観の評価（-3〜3。大きいほど選びたい）。",
        CLASS_BICYCLE_VALUE_LABELS, ATTR_CYCLEWAY, "unknown",
    ),
    "barrier": MaterialSpec(
        material_id="barrier",
        label="道の上の柵・車止め等",
        description="区間の上（途中と両端）の点に置かれた柵・車止め・門・段等の種類（OSMの点のタグbarrierの値）。"
                    "止まる回数に数えないもの（縁石・料金所等）も含み、2つ以上の種類がある区間は全部の種類を持ちます。"
                    "道の分かれ目の点は含みません。",
        dtype="categorical",
        tile_property=None,
        primary_attribute=ATTR_STOP_POI,
        value_labels={value: spec.label for value, spec in BARRIER_VALUES.items()},
        value_sql="em.barrier",
        coverage=_EDGE_COUNTS_COVERAGE,
    ),
    **{
        tag.replace(":", "_"): _tag_fact_material(
            tag, f"自転車の通り道[{tag}]",
            f"道に沿う自転車の通り道（レーン・分離した自転車道・共用の帯等）{_CYCLEWAY_SIDE_NOTES[tag]}。",
            CYCLEWAY_VALUE_LABELS, ATTR_CYCLEWAY, "definite",
        )
        for tag in CYCLEWAY_TAG_NAMES
    },
    "smoothness": MaterialSpec(
        material_id="smoothness",
        label="路面の状態",
        description=(
            f"OSMの路面状態タグ(smoothness)の生値（{next(iter(SMOOTHNESS_VALUE_LABELS))}〜"
            f"{next(reversed(SMOOTHNESS_VALUE_LABELS))}）。同じ路面種別(surface)でも実際の荒れ具合を区別したい場合に使います。"
        ),
        dtype="categorical",
        # 値の表は良い順に並べる（説明の範囲が表の最初と最後から組まれる）。surfaceが路面「種別」なのに
        # 対し、smoothnessは実際の走行感（同じasphaltでも荒れ具合が違う等）。
        tile_property="smoothness",
        value_labels=SMOOTHNESS_VALUE_LABELS,
        value_sql=SMOOTHNESS_NORMALIZED_SQL,
        coverage=_tag_coverage(SMOOTHNESS_NORMALIZED_SQL, "smoothness", "unknown"),
    ),
    "tracktype": MaterialSpec(
        material_id="tracktype",
        label="農道・林道の荒れ具合",
        description=(
            "OSMの農道・林道の路面等級タグ(tracktype)の値"
            f"（{next(iter(TRACKTYPE_VALUE_LABELS))}={next(iter(TRACKTYPE_VALUE_LABELS.values()))}〜"
            f"{next(reversed(TRACKTYPE_VALUE_LABELS))}={next(reversed(TRACKTYPE_VALUE_LABELS.values()))}）。"
            "路面種別(surface)とは別のタグです。"
        ),
        dtype="categorical",
        tile_property="tracktype",
        primary_attribute=ATTR_TRACKTYPE,
        value_labels=TRACKTYPE_VALUE_LABELS,
        value_sql=TRACKTYPE_NORMALIZED_SQL,
        coverage=_tag_coverage(TRACKTYPE_NORMALIZED_SQL, "tracktype", "unknown"),
    ),
    # --- 停止要因POIの種別別密度。`domain/traffic.py: POI_COUNT_KINDS`から生成する ---
    **{
        poi_density_material_id(kind): MaterialSpec(
            material_id=poi_density_material_id(kind),
            label=f"{label}の密度",
            description=f"進行する道路上にある{label}の、1kmあたりの数。",
            dtype="numeric",
            unit="回/km",
            tile_property=None,
            value_sql=poi_count_value_sql(kind),
            per_km=True,
            # 行があれば載っていないキーは0件と確定できる（欠損は行そのものの不在だけ）。
            coverage=_EDGE_COUNTS_COVERAGE,
            primary_attribute=ATTR_STOP_POI,
        )
        for kind, label in POI_COUNT_KINDS.items()
    },
}


def check_material_catalog(catalog: dict[str, MaterialSpec]) -> None:
    """カタログが材料を1つの名前・1つのタイルの列で配ることを確かめ、外れれば`ValueError`。

    読む側は鍵で引き、引いた材料の`material_id`を書き出すので、食い違うと別の名前で配られる。同じタイルの列に
    2つの材料が焼かれると、地図はどちらか一方の値で塗る。"""
    misfiled = sorted(key for key, material in catalog.items() if key != material.material_id)
    if misfiled:
        raise ValueError(f"鍵と材料のidが食い違う: {misfiled}")
    properties = Counter(material.tile_property for material in catalog.values() if material.tile_property)
    shared = sorted(prop for prop, n in properties.items() if n > 1)
    if shared:
        raise ValueError(f"2つ以上の材料が同じタイルの列に焼かれる: {shared}")


check_material_catalog(MATERIAL_CATALOG)


def material_array_columns() -> tuple[tuple[str, ...], tuple[str, ...]]:
    """行列ごとの材料idと、その並び（数値・分類）。真偽の材料は数値の行列へ1.0/0.0で載り、
    欠損（道の生データが無い区間等）はNaNで持つ——真偽の行列に載せると欠損を持てず、
    「不明」が「非該当」に化ける。

    行列の列がどう並ぶかの唯一の定義。組み立てる側と読む側が別々に並べると、
    材料を1つ足したときに列の意味が静かにずれる。
    """
    ids = sorted(material_id for material_id, spec in MATERIAL_CATALOG.items() if spec.source != "road_class")
    return (
        tuple(m for m in ids if MATERIAL_CATALOG[m].dtype != "categorical"),
        tuple(m for m in ids if MATERIAL_CATALOG[m].dtype == "categorical"),
    )


def material_value_sql() -> dict[str, str]:
    """材料id→値を求めるSQL式。カタログから導く（別の辞書を持たない）。"""
    return {
        material_id: spec.value_sql
        for material_id, spec in MATERIAL_CATALOG.items()
        if spec.value_sql is not None
    }


def material_coverage_specs() -> dict[str, WayMaterialCoverageSpec | EdgeMaterialCoverageSpec | NetworkMaterialCoverageSpec]:
    """欠損率を測る材料id→測り方。カタログから導く（別の辞書を持たない）。"""
    return {
        material_id: spec.coverage
        for material_id, spec in MATERIAL_CATALOG.items()
        if not isinstance(spec.coverage, CoverageExcluded)
    }


def material_coverage_exclusions() -> dict[str, str]:
    """欠損率を測らない材料id→その理由。"""
    return {
        material_id: spec.coverage.reason
        for material_id, spec in MATERIAL_CATALOG.items()
        if isinstance(spec.coverage, CoverageExcluded)
    }


def display_axis_missing_semantics(attr: PrimaryAttributeSpec, tile_property: str) -> MissingSemantics | None:
    """一次属性の表示の軸（タイルのプロパティ`tile_property`）の値が欠けたときの意味。その値をタイルへ載せる材料の
    宣言から引く——`unknown`なら値の無い道がタイルに現れうる（地図は「不明」として破線で出す）、`definite`なら
    タグの不在も確定した値として載る。載せる材料が無ければNone。"""
    return next(
        (
            spec.coverage.missing_semantics
            for spec in MATERIAL_CATALOG.values()
            if spec.primary_attribute is attr and spec.tile_property == tile_property
        ),
        None,
    )


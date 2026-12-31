"""静的道路属性の派生分類。

すべて純関数・unknown安全（タグが無い/未知の値は`None`または`"unknown"`を返し、
根拠のない推測はしない）。OSMタグからこれらの分類を導く規則の正本はここ1箇所。

分類のほかに、**所要時間モデルのパラメータ**も持つ（`StopEvent`・`stop_event`: 止まる出来事の割合と待ち、
`HIGHWAY_RANK`: 交差点で優先関係を判定するための階級順）。道のストレスの軸とは別の関心事
——道のストレスは「その道を走るときのつらさ」、こちらは「そこを通るのにかかる時間」を表す。
"""

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal, get_args

import numpy as np

from app.domain.geo import ground_m_sql
from app.domain.stop_events import (
    STOP_EVENT_KIND_OF,
    STOP_EVENT_KINDS,
    EventGroup,
    EventName,
    StopCountKind,
    event_seconds_parameter_id,
    event_share_parameter_id,
)
from app.domain.tuning import Tuning

#: 交差点（分かれ道）とみなす、ノードに集まる道の本数（`road_nodes.branch_count`）の下限。
INTERSECTION_DEGREE_THRESHOLD = 3

_StopPoiKind = Literal[
    "traffic_signals",
    "crossing",
    "stop",
    "give_way",
    "level_crossing",
    "railway_crossing",
    "barrier",
    "traffic_calming",
]

_HIGHWAY_STOP_KINDS: dict[str, _StopPoiKind] = {
    kind: kind for kind in ("traffic_signals", "crossing", "stop", "give_way")
}

# 踏切。`level_crossing`は車道が線路を渡る踏切、`crossing`は歩道・自転車道が渡る踏切で、
# 自転車にとってはどちらも同じ「線路を渡るため止まる/徐行する点」。路面電車側
# （tram_*）も同じ扱いにする。kindを分けたまま持つのは、後から集計を分けたくなったときに
# 生タグを読み直さずに済ませるため（集計キーへの写像は`COUNT_KIND_OF`が持つ）。
_RAILWAY_STOP_KINDS: dict[str, _StopPoiKind] = {
    "level_crossing": "level_crossing",
    "tram_level_crossing": "level_crossing",
    "crossing": "railway_crossing",
    "tram_crossing": "railway_crossing",
}

#: 柵・車止め・門・段等の点のタグ。
BARRIER_TAG = "barrier"
#: 柵等の点の種別（`node_kinds.kind`）。
BARRIER_KIND: _StopPoiKind = "barrier"


@dataclass(frozen=True)
class BarrierValue:
    """`barrier`の値1つの性質。"""

    #: 画面の名前。
    label: str
    #: 自転車が止まる・降りる・すり抜けで大きく減速する出来事（停止要因）に数えるか。
    stops: bool


#: `barrier`の値ごとの性質。区間の上の柵等の種類の材料が名前を読む。名前は OSM wiki の Key:barrier（https://wiki.openstreetmap.org/wiki/Key:barrier ）の値ごとの定義による。
#: 止まる出来事に数えるかは、値の網羅ではなく「進行を物理的に妨げる点か」で選ぶ。数えないもの: 縁石の段（lowered・flush が過半で、
#: 停止要因として識別力が無い）・料金所（自動車専用道路の上で、取込の道には乗らない）・塀や柵の切れ目（通れる）・道に沿う構造物
#: （柵・壁・ガードレール・防護柵。渡る点ではない）。国境の検問・崩れた土砂・地面の突起は、数えるかを決めていない（数えない）。
BARRIER_VALUES: dict[str, BarrierValue] = {
    "block": BarrierValue("車止めのブロック", True),
    "bollard": BarrierValue("車止めの杭", True),
    "border_control": BarrierValue("国境の検問", False),
    "bump_gate": BarrierValue("車で押し開ける門", True),
    "chain": BarrierValue("鎖", True),
    "cycle_barrier": BarrierValue("自転車止めの柵", True),
    "debris": BarrierValue("崩れた土砂等", False),
    "entrance": BarrierValue("塀・柵の切れ目", False),
    "fence": BarrierValue("柵", False),
    "gate": BarrierValue("門・ゲート", True),
    "guard_rail": BarrierValue("ガードレール", False),
    "hampshire_gate": BarrierValue("外せる針金の柵の門", True),
    "height_restrictor": BarrierValue("高さ制限の枠", True),
    "jersey_barrier": BarrierValue("コンクリートの防護柵", False),
    "kerb": BarrierValue("縁石の段", False),
    "kissing_gate": BarrierValue("人だけが通れる囲いの門", True),
    "lift_gate": BarrierValue("遮断機", True),
    "log": BarrierValue("丸太", True),
    "motorcycle_barrier": BarrierValue("オートバイ止めの柵", True),
    "planter": BarrierValue("植木鉢", True),
    "rope": BarrierValue("ロープ", True),
    "sliding_gate": BarrierValue("引き戸の門", True),
    "spikes": BarrierValue("入るのを止める地面の突起", False),
    "stile": BarrierValue("踏み越し段", True),
    "swing_gate": BarrierValue("開き戸の門", True),
    "toll_booth": BarrierValue("料金所", False),
    "turnstile": BarrierValue("回転式の改札", True),
    "wall": BarrierValue("壁", False),
    "wicket_gate": BarrierValue("人だけが通る小門", True),
    "yes": BarrierValue("柵・車止め等（種類不明）", True),
}
_BARRIER_STOP_VALUES = frozenset(value for value, spec in BARRIER_VALUES.items() if spec.stops)

# 減速構造（`traffic_calming=*`）。停止ではなく減速のため車止めとは別kindで持つが、
# 集計キーは同じ（`COUNT_KIND_OF`）。`island`（中央島）・`no`は
# 進行を妨げないため外す。
_TRAFFIC_CALMING_VALUES: frozenset[str] = frozenset(
    {
        "hump",
        "bump",
        "table",
        "cushion",
        "chicane",
        "choker",
        "mini_bumps",
        "rumble_strip",
        "yes",
    }
)

# 停止要因POIのkind正準集合（SQL側のkindフィルタ用）。補給POI（_SupplyPoiKind）も同じ
# `node_kinds.kind`に入っているため、kindを絞らないCOUNTは停止密度へ自販機・
# トイレを誤算入する。停止要因を数える・まとめるSQLは必ずこの集合でフィルタする。
#
# **型の宣言から導く。** 集合を別に並べると、型に無いkindを集合へ入れられてしまい、
# その分だけ停止密度が静かに増える（引き当ての表と突き合わせる検査が要らなくなる）。
STOP_POI_KINDS: frozenset[str] = frozenset(get_args(_StopPoiKind))


# 停止要因の集計キー（`edge_counts`の件数列`poi_<キー>`）と、
# その日本語ラベル。止まる出来事の宣言（`domain/stop_events.py: STOP_EVENT_KINDS`）の停止要因から導き、材料
# （`domain/material_catalog.py`の`poi_*_per_km`）はこの一覧から生成する。
#
# `_StopPoiKind`（取込時の分類）と1対1ではない。分ける基準は「止まる割合と待ちを違えたいか」
# だけで、次のように畳む:
# - 信号は`highway=traffic_signals`と`highway=crossing`＋`crossing=traffic_signals`の
#   両方の書かれ方があり、どちらも同じ「止まる信号」のため`signal`へまとめる
#   （分けずにまとめないと、押しボタン式・歩車分離の信号が横断歩道に紛れる）
# - `crossing`のうち信号を伴わないものだけが`crossing`（ほぼ停止要因にならない）
# - `give_way`は`stop`へ畳む（実データ上ほぼ存在せず、一時停止と重みを分ける意味が無い）
# - 踏切は車道用（`level_crossing`）と歩道・自転車道用（`railway_crossing`）を`level_crossing`へ
#   まとめる（自転車にとってはどちらも同じ「線路を渡る点」）
# - 車止め（`barrier`）と減速構造（`traffic_calming`）は`barrier`へまとめる（どちらも
#   「構造物のせいで止まる・大きく減速する」点で、重みを分ける根拠がまだ無い）
POI_COUNT_KINDS: dict[EventName, str] = {kind.name: kind.label for kind in STOP_EVENT_KINDS if kind.group == "stop"}


def _count_kind(kind: _StopPoiKind) -> StopCountKind:
    # 種別を足して畳み先を書き漏らすと、mypy が戻り値の無い道として落とす。
    match kind:
        case "traffic_signals":
            return "signal"
        case "crossing":
            return "crossing"
        case "stop" | "give_way":
            return "stop"
        case "level_crossing" | "railway_crossing":
            return "level_crossing"
        case "barrier" | "traffic_calming":
            return "barrier"


#: 取込時の種別 → 数える種別（`POI_COUNT_KINDS`のキー）。畳み方は上の説明のとおり。
#: 数える側・地図へ出す側とも、この表と信号の読み替えは`count_kind_sql`・`stop_kind_sql`
#: からだけ読む。
COUNT_KIND_OF: dict[_StopPoiKind, StopCountKind] = {kind: _count_kind(kind) for kind in get_args(_StopPoiKind)}

def stop_parameter_subjects() -> dict[str, tuple[str, ...]]:
    """停止要因の較正値（割合・待ち）のid → 数える種別の名前。管理画面が較正値の名前へ添える。"""
    return {
        parameter_id: (label,)
        for kind, label in POI_COUNT_KINDS.items()
        for parameter_id in (event_share_parameter_id("stop", kind), event_seconds_parameter_id("stop", kind))
    }


@dataclass(frozen=True)
class StopEvent:
    """止まる出来事1種類（停止要因・曲がる所）。止まる割合と、止まった（減速した）ときに失う時間（秒）と、1回通るときの
    漕ぎ出しを止まる出来事の回数に換えた期待値。割合と待ちは種類ごとの較正値で、所要時間と漕ぎ出しの体力に同じ割合を
    使う——時間だけ割合を掛けて体力は毎回数えると、同じ出来事を時間と体力で別の回数として数える。"""

    share: float
    wait_seconds: float
    kickoffs: float

    @property
    def expected_seconds(self) -> float:
        """1回通るときに失う時間の期待値（割合 × 待ち）。"""
        return self.share * self.wait_seconds


#: 何も起きない出来事（曲がる所の直進）。
NO_EVENT = StopEvent(share=0.0, wait_seconds=0.0, kickoffs=0.0)


def stop_event(group: EventGroup, name: EventName, tuning: Tuning) -> StopEvent:
    """止まる出来事（種類は`domain/stop_events.py: STOP_EVENT_KINDS`）を、較正値`tuning`から組む（走ってみて決める値のため、
    管理画面から変えられる）。減速だけの出来事は巡航速度の`stop.slowed_speed_ratio`倍から戻すので、漕ぎ出しは止まってからの
    （1 − その倍率²）倍。"""
    kind = STOP_EVENT_KIND_OF[(group, name)]
    share = tuning.checked(event_share_parameter_id(group, name), lambda v: 0 <= v <= 1, "0以上1以下")
    slowed = tuning.checked("stop.slowed_speed_ratio", lambda v: -1 <= v <= 1, "-1以上1以下")
    wait_seconds = tuning.checked(event_seconds_parameter_id(group, name), lambda v: v >= 0, "0以上")
    return StopEvent(share=share, wait_seconds=wait_seconds,
                     kickoffs=share * ((1.0 - slowed * slowed) if kind.slowing else 1.0))


def poi_count_column(kind: str) -> str:
    """停止要因の種別`kind`の件数を持つ列（`edge_counts`）の名前。"""
    return f"poi_{kind}"


def poi_density_material_id(kind: str) -> str:
    """停止要因の種別`kind`の密度（回/km）の材料id。タイルの列名も同じ名前で焼く。"""
    return f"{poi_count_column(kind)}_per_km"


def stop_count_material_ids() -> tuple[str, ...]:
    """停止の待ちを所要時間へ足すのに要る材料id（`POI_COUNT_KINDS`と1対1）。"""
    return tuple(poi_density_material_id(kind) for kind in POI_COUNT_KINDS)


#: 道路網の上の1つの場所（停止要因のまとまり・交差点）を、そこに端を持つ区間1本が持つ割合。
#: 場所へ入る区間と出る区間が半分ずつ持つので、経路がどう通っても合計1回になる。
PLACE_SHARE_PER_END = 0.5


def place_count_sql(inside_ends: str) -> str:
    """場所の内側に端を`inside_ends`本持つ区間が、その場所を数える回数のSQL式。

    0本なら場所を通り抜けるので1、1本なら入るか出るかなので`PLACE_SHARE_PER_END`、2本なら場所の中なので0。
    """
    return f"CASE {inside_ends} WHEN 0 THEN 1.0 WHEN 1 THEN {PLACE_SHARE_PER_END} ELSE 0 END"


def stop_kind_bit(kind: EventName) -> int:
    """数える種別`kind`（`POI_COUNT_KINDS`のキー）の、頂点が中にある場所の種別の組（`domain/road_network.py: RoadNetwork.node_stop_kinds`）の
    ビット。"""
    return 1 << list(POI_COUNT_KINDS).index(kind)


def stop_kind_bit_sql(kind: str) -> str:
    """数える種別の列`kind`を、その種別の`stop_kind_bit`へ写すSQL式。"""
    return f"CASE {kind} {' '.join(f"WHEN '{k}' THEN {stop_kind_bit(k)}" for k in POI_COUNT_KINDS)} END"


def places_passed(halves_by_kind: Mapping[EventName, np.ndarray], start_kinds: int) -> dict[EventName, np.ndarray]:
    """経路の順の区間ごとの、数える種別 → 区間が端に持つ場所の半分（`PLACE_SHARE_PER_END`）の数（値の無い区間はNaN）から、
    種別 → 区間ごとに通る場所の数。値の無い区間は0か所。

    区間の端の場所は前後の区間が半分ずつ持つので、経路の始めからの累計を切り上げて差を取り、先に通る区間の1か所にする。出発点が
    中にある種別（`start_kinds`。`stop_kind_bit`の組）は、出発点の場所の半分に対になる区間が無いので数えない（残すと、その場所を
    1か所と数え、後の境目の場所がどれも次の区間へずれる）。その半分は、0でない最初の区間が持つ（両端が場所の中の区間は0を持つ）。
    そこまでに値の無い区間があれば、半分がどこにあるか分からないので引かない（引くと、次の場所が1つ先の区間へずれうる）。"""
    counts = {}
    for kind, halves in halves_by_kind.items():
        halves = np.array(halves, dtype=np.float64)
        if start_kinds & stop_kind_bit(kind):
            first = np.flatnonzero(halves != 0)[:1]
            if first.size and not np.isnan(halves[first[0]]):
                halves[first[0]] -= 1.0
        passed = np.ceil(np.cumsum(np.nan_to_num(halves)) * PLACE_SHARE_PER_END)
        counts[kind] = np.diff(passed, prepend=0.0).astype(np.int64)
    return counts


def stop_cluster_sql(geom: str, eps_m: str, partition: str) -> str:
    """停止要因の点`geom`を`partition`ごとに地面の m で`eps_m`以内に連なるまとまりへ分ける窓の式。

    `minpoints := 1`なので、隣どうしが`eps_m`以内なら鎖のようにどこまでもつなぎ、まとまりの差し渡しは`eps_m`で頭打ちに
    ならない。1つの交差点の点は流入路ごとに置かれ、広い交差点ほど差し渡しが道の幅とともに延びるので、差し渡しで切ると広い交差点を
    いくつもの停止に割る。別の場所を分けるのは、点どうしの隙間が`eps_m`を越えることだけ。"""
    return f"ST_ClusterDBSCAN({ground_m_sql(geom)}, eps := {eps_m}, minpoints := 1) OVER (PARTITION BY {partition})"



#: 範囲の境目で`stop_cluster_sql`のまとまりが切れないよう範囲の外へ読む幅の、まとめる距離に対する倍率（まとめる距離ずつ
#: この数だけ先まで連なる点を読む）。まとまりは鎖のようにどこまでも延びうるので、それより先まで連なるまとまりは境目で割れうる。
STOP_CLUSTER_REACH_STEPS = 2

# コンビニは OpenStreetMap からは取らない——補給の点のコンビニは Overture の地点（`domain/stop_place.py`の群
# 「コンビニ」）から出し、1つの種類を2つの出どころから出さない。
_SupplyPoiKind = Literal["vending_drinks", "vending_unknown", "toilets", "drinking_water", "bicycle_parking"]

#: `node_kinds.kind`の語彙。タグの規則と自販機の式が付けうる種別で、表の検査制約もここから作る。
NODE_KINDS: frozenset[str] = STOP_POI_KINDS | frozenset(get_args(_SupplyPoiKind))

_AMENITY_SUPPLY_KINDS: dict[str, _SupplyPoiKind] = {
    "toilets": "toilets",
    "drinking_water": "drinking_water",
    "bicycle_parking": "bicycle_parking",
}

# 自販機のうち「口に入るものが買える」と言い切れる`vending`の値。OSM wikiで使用実績のある値の
# うち飲食物を売る機械だけを挙げる。複数の値は`;`で連結されるため、分割した要素のどれかが
# ここにあれば飲料自販機として扱う。
_SUPPLY_VENDING_VALUES: frozenset[str] = frozenset(
    {
        "drinks", "beverages", "coffee", "water", "milk", "food", "sweets",
        "ice_cream", "chewing_gums", "bread", "fruit", "vegetables", "eggs",
    }
)


# 交差点で「自分が走ってきた道より上位の道と交わるか」を判定するための階級順（大きいほど
# 上位）。**優先関係の判定だけに使う**——値そのものに意味は無く、比較結果だけが使われる。
# 道のストレスの軸が持つ区分の重さ（DBの費用の軸の定義）とは別の関心事で、
# あちらは「その道を走るときの圧迫感」、こちらは「その道を横断・合流するときの待ち」。
HIGHWAY_RANK: dict[str, int] = {
    "motorway": 6, "motorway_link": 6,
    "trunk": 5, "trunk_link": 5,
    "primary": 4, "primary_link": 4,
    "secondary": 3, "secondary_link": 3,
    "tertiary": 2, "tertiary_link": 2,
    "unclassified": 1, "residential": 1, "living_street": 1, "service": 1,
}


#: 大きな交差点（通過交通のある道が集まる交差点）とみなす最低の階級。生活道路・サービス道路（階級1）は通過交通が少なく、
#: 通過交通のある道はこの表では tertiary 以上。
MAJOR_CROSSING_MIN_RANK = HIGHWAY_RANK["tertiary"]


def highway_rank(highway: str) -> int:
    """OSMのhighwayタグ生値を階級順へ写す。自転車道・歩道・未知の値は0（最下位）。"""
    return HIGHWAY_RANK.get(highway, 0)


#: 自転車の通行を許す`bicycle`の値。
BICYCLE_ALLOWED_VALUES = frozenset({"yes", "designated", "permissive"})
#: 道路網（区間・ルート・地図の道の線）に入れる道は、`highway`を持つ道のうち、道でないものを除いた全部。どの道を道路網に
#: 入れるかはこの決まり（`is_route_network_way`・`route_network_way_sql`）だけが決める。自転車が走れない道（高速道路・歩道等）も
#: 入れ、走れるかはここでは決めない。橋・トンネル・`layer`は見ない（歩道橋・地下道も道として入れる）。
#: 道でないものの`highway`の値（工事中・計画中・廃道、建物の中の通路・エレベーター、サーキット、乗り場・休憩所の面）。
NOT_ROAD_HIGHWAYS = frozenset({
    "construction", "proposed", "planned", "abandoned", "disused", "razed", "demolished",
    "corridor", "elevator", "raceway", "platform", "services", "rest_area", "bus_stop"})
#: `no`以外の値を持てば道でないとみなすタグ（小文字にし前後の空白を除いて比べる。除くのは SQL の`btrim`と同じく空白だけ）。`area`は面で描いた広場（外周は道ではない）、
#: `indoor`は建物の中の通路。
NOT_ROAD_TAGS = ("area", "indoor")


def is_route_network_way(tags: Mapping[str, str]) -> bool:
    """タグ`tags`の道を道路網に入れるか。"""
    highway = tags.get("highway")
    return (highway is not None and highway not in NOT_ROAD_HIGHWAYS
            and all(tags.get(key, "no").strip(" ").lower() == "no" for key in NOT_ROAD_TAGS))


def normalized_text_sql(value: str) -> str:
    """OSM のタグの値の式`value`を、比べる形（前後の空白を落とした小文字）にした式。"""
    return f"lower(btrim({value}))"


def route_network_way_sql(tags: str) -> str:
    """OSMのタグのjsonbの式`tags`の道を道路網に入れるかのSQL式（`is_route_network_way`と同じ判断）。`tags`は`highway`を
    持つ道の行のタグに限る（`infrastructure/source_models.py: source_features_way_has_kind`が保証する）——持たない行ではNULLになる。"""
    return (f"({tags}->>'highway') NOT IN ({', '.join(map(sql_literal, sorted(NOT_ROAD_HIGHWAYS)))})"
            + "".join(f" AND {normalized_text_sql(f'COALESCE({tags}->>{sql_literal(key)}, {sql_literal("no")})')} = 'no'" for key in NOT_ROAD_TAGS))


# OSMのoneway値のうち「逆方向への通行不可」を意味するもの。
_ONEWAY_FORWARD_ONLY = {"yes", "true", "1"}
_ONEWAY_BACKWARD_ONLY = {"-1", "reverse"}
# 同じく「両方向通行可」を明示するもの。`oneway`が無い場合と区別が要る——無い場合は
# `junction`による暗黙の一方通行へ進むが、明示されているならそちらが優先する。
_ONEWAY_BIDIRECTIONAL = {"no", "false", "0"}
# `oneway`タグが無くても一方通行になるjunctionの値。環状交差点は構造として一方向にしか
# 通れず、OSMは個々のwayへ`oneway`を付けない慣行がある。
_ONEWAY_JUNCTION_VALUES = {"roundabout", "circular"}


# --- タグの引き当てを、SQLへ渡せる表と式で持つ -------------------------------
#
# 分類はDB側で行う。派生の入力も出力もDBにあり、タグを読むためだけに行を取り出さない。
# Pythonのif順で表していた優先順位は`priority`列が持つ（小さいほど先に当たる）。

#: 引き当ての順。**先に書いた群が先に当たる**——優先順位はこの並びから振るため、
#: 「停止要因を補給・休憩より先に当てる」は群を並べ替えない限り破れない。
_TAG_KIND_GROUPS: tuple[tuple[str, dict[str, str]], ...] = (
    ("railway", dict(_RAILWAY_STOP_KINDS)),
    ("highway", dict(_HIGHWAY_STOP_KINDS)),
    (BARRIER_TAG, {value: BARRIER_KIND for value in sorted(_BARRIER_STOP_VALUES)}),
    ("traffic_calming", {v: "traffic_calming" for v in sorted(_TRAFFIC_CALMING_VALUES)}),
    ("amenity", dict(_AMENITY_SUPPLY_KINDS)),
)

#: (タグ名, 値, 付ける種別, 優先順位)。値は前後の空白を落として小文字にしてから比べる。
TAG_KIND_RULES: tuple[tuple[str, str, str, int], ...] = tuple(
    (tag_key, value, kind, priority)
    for priority, (tag_key, values) in enumerate(_TAG_KIND_GROUPS, start=1)
    for value, kind in values.items()
)

#: 自販機だけは`vending`の値が`;`で連なるため表に落ちない。式で当てる。どの群よりも
#: 後に見る（`amenity`の表に`vending_machine`は無いので、ここが最後の引き当てになる）。
VENDING_PRIORITY = len(_TAG_KIND_GROUPS) + 1
_VENDING_MACHINE = ("amenity", "vending_machine")

#: 補給・休憩の種別が付きうるタグ（タグ名, 値）。自販機は何を売るかによらず含む。
SUPPLY_POI_TAGS: frozenset[tuple[str, str]] = frozenset(
    (tag_key, value) for tag_key, value, kind, _priority in TAG_KIND_RULES
    if kind in get_args(_SupplyPoiKind)) | {_VENDING_MACHINE}
_SUPPLY_POI_TAG_KEYS = frozenset(key for key, _value in SUPPLY_POI_TAGS)


def has_supply_poi_tag(tags: Mapping[str, str]) -> bool:
    """`tags`が補給・休憩の種別が付きうるタグを持つか。値は`rule_match_sql`と同じく、前後の
    空白を落として小文字にしてから比べる。"""
    return any((value := tags.get(key)) is not None and (key, value.strip(" ").lower()) in SUPPLY_POI_TAGS
               for key in _SUPPLY_POI_TAG_KEYS)

#: 信号の判定。**`TAG_KIND_RULES`と違い、値を正規化せずそのまま比べる**——
#: 現行の判定がそうであり、ここで揃えると付く信号の数が変わる。
TRAFFIC_SIGNAL_SQL = (
    "(tags->>'highway' = 'traffic_signals'"
    " OR (tags->>'highway' = 'crossing'"
    "     AND position('signals' in coalesce(tags->>'crossing', '')) > 0))"
)

#: 道の形の向き（始点→終点）にだけ通れる道・逆にだけ通れる道の通行方向。
DIRECTION_FORWARD = "forward"
DIRECTION_BACKWARD = "backward"
#: どの規則にも当たらない道は両方向。
DIRECTION_BOTH = "both"

_ONEWAY_DIRECTIONS: dict[str, str] = {
    **{value: DIRECTION_FORWARD for value in sorted(_ONEWAY_FORWARD_ONLY)},
    **{value: DIRECTION_BACKWARD for value in sorted(_ONEWAY_BACKWARD_ONLY)},
    **{value: DIRECTION_BOTH for value in sorted(_ONEWAY_BIDIRECTIONAL)},
}

#: 引き当ての順。自転車について狭い対象のタグを先に読む: `oneway:bicycle`（自転車に限り一方通行規制の対象外、という例外タグ）、
#: `cycleway=opposite*`（同じ例外の古い書き方。OSM は非推奨にしたが、`oneway:bicycle`の無い道に残る）、`oneway`、最後に
#: `junction`からの含意。
_DIRECTION_GROUPS: tuple[tuple[str, dict[str, str]], ...] = (
    ("oneway:bicycle", _ONEWAY_DIRECTIONS),
    ("cycleway", {value: DIRECTION_BOTH for value in ("opposite", "opposite_lane", "opposite_share_busway", "opposite_track")}),
    ("oneway", _ONEWAY_DIRECTIONS),
    ("junction", {value: DIRECTION_FORWARD for value in sorted(_ONEWAY_JUNCTION_VALUES)}),
)

#: (タグ名, 値, 通行方向, 優先順位)。
DIRECTION_RULES: tuple[tuple[str, str, str, int], ...] = tuple(
    (tag_key, value, direction, priority)
    for priority, (tag_key, values) in enumerate(_DIRECTION_GROUPS, start=1)
    for value, direction in values.items()
)
#: 通行方向を決めるタグの名前。引き当ての順（自転車について狭い対象のタグが先）。
DIRECTION_KEYS: tuple[str, ...] = tuple(tag_key for tag_key, _values in _DIRECTION_GROUPS)
#: そのうち、値が一方通行の値（`yes`・`-1`・`no`等）のタグ。引き当ての順。
ONEWAY_KEYS: tuple[str, ...] = tuple(tag_key for tag_key, values in _DIRECTION_GROUPS if values is _ONEWAY_DIRECTIONS)
_DIRECTION_OF = {(tag_key, value): direction for tag_key, value, direction, _priority in DIRECTION_RULES}


def tag_direction(tag_key: str, value: str) -> str | None:
    """タグ`tag_key`の値`value`（前後の空白を落とした小文字）が表す通行方向（`DIRECTION_RULES`）。表に無ければNone。"""
    return _DIRECTION_OF.get((tag_key, value))


#: `way_directions.direction`の語彙。表の検査制約もここから作る。
DIRECTIONS: frozenset[str] = frozenset(
    direction for _key, _value, direction, _priority in DIRECTION_RULES) | {DIRECTION_BOTH}


def sql_literal(value: str) -> str:
    """文字列をSQLの文字列リテラルにする（引用符はエスケープする）。"""
    return "'" + value.replace("'", "''") + "'"


def one_way_sql(direction: str) -> str:
    """通行方向の式`direction`の道が、片方向にだけ通れるかのSQL式。"""
    return f"{direction} <> {sql_literal(DIRECTION_BOTH)}"


def physical_direction_sql(tagged: str, highway: str, junction: str, divided: str) -> str:
    """物理の造りで決まる通行方向のSQL式。片向きにしか走れない造りの道（上下線の片側`divided`・`*_link`・環状交差点）は
    タグの通行方向`tagged`（`DIRECTION_RULES`）、ほかは両方向。`junction`はタグ`junction`の値。標識の一方通行は法規で、ここでは読まない。"""
    junctions = ", ".join(map(sql_literal, sorted(_ONEWAY_JUNCTION_VALUES)))
    return (f"(CASE WHEN {divided} OR {highway} LIKE '%\\_link'"
            f" OR {normalized_text_sql(f"coalesce({junction}, '')")} IN ({junctions}) THEN {tagged}"
            f" ELSE {sql_literal(DIRECTION_BOTH)} END)")


_TRAVEL_ALLOWED: dict[str, tuple[bool, bool]] = {
    DIRECTION_FORWARD: (True, False), DIRECTION_BACKWARD: (False, True), DIRECTION_BOTH: (True, True)}


def travel_allowed(direction: str) -> tuple[bool, bool]:
    """通行方向`direction`の道を、道の形の向き（始点→終点）に通れるか・逆に通れるか。語彙に無い値（`None`も）は
    `KeyError`——どちらかの向きに読み替えると、一方通行を逆に走るルートが出うる。"""
    return _TRAVEL_ALLOWED[direction]


#: 信号の読み替え。信号の交差点に入る（`signal_place_nodes`）これらの種別の点は、利用者から
#: 見れば信号である（信号は流入路ごと・横断歩道位置ごとの複数ノードで描かれる）。
_SIGNAL_READ_KINDS: tuple[_StopPoiKind, ...] = ("traffic_signals", "crossing")
SIGNAL_KIND: _StopPoiKind = "traffic_signals"

def stop_kind_sql(alias: str, signal_place: str) -> str:
    """`node_kinds`の別名`alias`の行の種別を、信号の読み替えを済ませて返すSQL式。`signal_place`は、その点が入る信号の
    交差点の番号の式（`signal_place_nodes.place_id`。入らなければNULL）。

    地図へ出す種別も数える種別もこの式から導く——別々に書くと、見えている点の数と
    評価の停止回数が合わなくなる。
    """
    read = ", ".join(sql_literal(kind) for kind in _SIGNAL_READ_KINDS)
    return (f"(CASE WHEN {signal_place} IS NOT NULL AND {alias}.kind IN ({read})"
            f" THEN {sql_literal(SIGNAL_KIND)} ELSE {alias}.kind END)")


def kind_map_sql[K: str](kind_sql: str, mapping: Mapping[K, str], *, otherwise: str = "NULL") -> str:
    """種別の式`kind_sql`を表`mapping`で読み替えるSQL式。表に無い種別は`otherwise`。"""
    whens = " ".join(
        f"WHEN {sql_literal(kind)} THEN {sql_literal(mapped)}" for kind, mapped in sorted(mapping.items()))
    return f"(CASE {kind_sql} {whens} ELSE {otherwise} END)"


#: 信号の数える種別。この種別の点は、信号の交差点ごとに1つの止まる場所に数える。
SIGNAL_COUNT_KIND = COUNT_KIND_OF[SIGNAL_KIND]
#: 一時停止（徐行の標識も含む）の数える種別。
STOP_COUNT_KIND = COUNT_KIND_OF["stop"]
#: 標識の点が言う、道の形のどちら向きに走る車への標識か → その向きに走るときだけの一時停止の数を持つ列（`edge_counts`）。向きを言わない
#: 標識は、どちら向きにも`poi_count_column`の列で数える。
STOP_DIRECTION_COLUMNS = {DIRECTION_FORWARD: "poi_stop_forward", DIRECTION_BACKWARD: "poi_stop_backward"}


def count_kind_sql(alias: str, signal_place: str) -> str:
    """`node_kinds`の別名`alias`の行を、数える種別（`POI_COUNT_KINDS`のキー）へ畳むSQL式。`signal_place`は`stop_kind_sql`と同じ。

    停止要因でない行（補給休憩・ただの交差点）はNULL。
    """
    return kind_map_sql(stop_kind_sql(alias, signal_place), COUNT_KIND_OF)


def _values_clause(rules: tuple[tuple[str, str, str, int], ...]) -> str:
    return ", ".join(
        f"({sql_literal(key)}, {sql_literal(value)}, {sql_literal(result)}, {priority})"
        for key, value, result, priority in rules)


def rule_match_sql(source: str, rules: tuple[tuple[str, str, str, int], ...]) -> str:
    """`source`（`id`・`tags`を返す関係の名前）の行のうち、表の規則`rules`に当たったものを (id, result, tag_key, priority) で返す断片。

    タグの値は前後の空白を落として小文字にしてから比べる。
    """
    return f"""
    SELECT s.id, r.result, r.tag_key, r.priority
    FROM {source} s JOIN (VALUES {_values_clause(rules)})
                 AS r(tag_key, tag_value, result, priority)
      ON {normalized_text_sql('s.tags->>r.tag_key')} = r.tag_value"""


def first_rule_sql(matched: str) -> str:
    """当たった規則の行`matched`（`rule_match_sql`の形の関係の名前）から、行ごとに優先順位の一番先の行を選ぶ。"""
    return f"SELECT DISTINCT ON (id) * FROM {matched} ORDER BY id, priority"


def vending_kind_sql(tags: str) -> str:
    """タグ`tags`の点が自販機なら、何を売るかで決めた種別のSQL式。自販機でない・飲食物を売ると言い切れない値だけなら NULL。

    `vending`が無い・空なら`vending_unknown`。
    """
    vending = ", ".join(sql_literal(v) for v in sorted(_SUPPLY_VENDING_VALUES))
    return f"""(CASE WHEN {normalized_text_sql(f'{tags}->>{sql_literal(_VENDING_MACHINE[0])}')} = {sql_literal(_VENDING_MACHINE[1])} THEN (
        SELECT CASE WHEN coalesce(array_length(q.vals, 1), 0) = 0 THEN 'vending_unknown'
                    WHEN q.vals && ARRAY[{vending}] THEN 'vending_drinks' END
        FROM (SELECT array_remove(array_agg(nullif({normalized_text_sql('t')}, '')), NULL) AS vals
              FROM unnest(string_to_array(coalesce({tags}->>'vending', ''), ';')) AS t) q) END)"""


def direction_or_default_sql(direction: str) -> str:
    """規則で決めた通行方向の式`direction`（どれにも当たらなければ NULL）を、当たらない道を両方向にして返すSQL式。"""
    return f"coalesce({direction}, {sql_literal(DIRECTION_BOTH)})"

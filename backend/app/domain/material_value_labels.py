"""材料の値（OSMタグ生値）ごとの日本語ラベル対訳表（`domain/material_catalog.py: MaterialSpec.value_labels`へ渡す）。

地図の表示分類（管理DBの道の区分。多対一で束ねる）とは独立した、1値1ラベルの対訳である。
橋・トンネルの値だけは、計算が構造物とみなすかも同じ行に持つ（呼び名と扱いが別の表に分かれて食い違わないように）。
各値のラベルはOSM wikiの各キー（Key:highway・Key:surface等）のタグ定義による。
"""

from typing import NamedTuple

HIGHWAY_VALUE_LABELS: dict[str, str] = {
    "motorway": "高速道路",
    "motorway_link": "高速道路の連絡路",
    "trunk": "国道",
    "trunk_link": "国道の連絡路",
    "primary": "主要地方道",
    "primary_link": "主要地方道の連絡路",
    "secondary": "一般県道",
    "secondary_link": "一般県道の連絡路",
    "tertiary": "2車線の道",
    "tertiary_link": "2車線の道の連絡路",
    "unclassified": "未区分の道路",
    "residential": "住宅街の道路",
    "living_street": "住宅街の道（歩行者優先）",
    "service": "施設内通路",
    "road": "種別不明の道路",
    "cycleway": "自転車専用道",
    "path": "小道・遊歩道",
    "footway": "歩道",
    "pedestrian": "歩行者専用道路",
    "bridleway": "乗馬道",
    "steps": "階段",
    "track": "農道・林道",
}

SURFACE_VALUE_LABELS: dict[str, str] = {
    "asphalt": "アスファルト",
    "paved": "舗装（種別不明）",
    "chipseal": "チップシール舗装",
    "concrete": "コンクリート",
    "concrete:plates": "コンクリート版",
    "concrete:lanes": "コンクリート帯（タイヤの通る所だけ舗装）",
    "paving_stones": "石畳（切石）",
    "bricks": "レンガ舗装",
    "compacted": "固めた砂利",
    "fine_gravel": "細砂利",
    "gravel": "砂利",
    "pebblestone": "小石敷き",
    "rock": "岩盤",
    "unpaved": "未舗装（種別不明）",
    "dirt": "土",
    "ground": "地面（土・砂利混合）",
    "earth": "土（地表面）",
    "mud": "泥",
    "sand": "砂",
    "grass": "芝・草地",
    "woodchips": "ウッドチップ",
    "sett": "石畳（玉石）",
    "cobblestone": "玉石舗装",
    "unhewn_cobblestone": "玉石舗装（未加工）",
}

#: 呼び名はOSMの定義（Key:tracktype）の路面の中身から付ける。並びは固い路面から柔らかい路面への順。
TRACKTYPE_VALUE_LABELS: dict[str, str] = {
    "grade1": "1 舗装・固く締まる",
    "grade2": "2 砂利（未舗装）",
    "grade3": "3 砂利と土が半々",
    "grade4": "4 土・草が主",
    "grade5": "5 土・草・砂",
}

SMOOTHNESS_VALUE_LABELS: dict[str, str] = {
    "excellent": "非常に良好（ロードバイク推奨）",
    "good": "良好",
    "intermediate": "普通",
    "bad": "悪い",
    "very_bad": "かなり悪い",
    "horrible": "劣悪",
    "very_horrible": "極めて劣悪",
    "impassable": "通行不能",
}

# 道の区分を決める事実（タグの値を束ねずに持つ材料）の対訳。値の意味はOSM wikiのKey:access・Key:cycleway・
# Key:segregated・Key:motorroad・Key:footway・Key:service・Key:ramp・Key:lit・Key:tunnel・Key:bridge・Key:sidewalk・
# Key:bicycle_roadの定義による。
LIT_VALUE_LABELS: dict[str, str] = {
    "yes": "夜に点く",
    "24/7": "一日中点く",
    "automatic": "人が来ると点く",
    "limited": "夜の一部だけ点く",
    "interval": "点滅する",
    "disused": "あるが使われていない",
    "no": "なし",
}


class StructureValue(NamedTuple):
    """橋・トンネルのタグの値1つ。"""

    label: str
    #: 道が地面・水面から浮いているか地中にあり、地表の起伏を通らないか。真の値だけが、計算の橋・トンネル
    #: （`domain/material_sql.py: IS_BRIDGE_SQL`・`domain/material_sql.py: IS_TUNNEL_SQL`）に入る。表に無い値は偽と同じ扱い——
    #: 知らない値を構造物に入れると、地図に誤った橋・トンネルが出る。
    off_surface: bool


#: 値の意味は OSM wiki の Key:tunnel の値の表による。
TUNNEL_VALUES: dict[str, StructureValue] = {
    "yes": StructureValue("トンネル", True),
    "avalanche_protector": StructureValue("雪崩・落石よけの覆い", True),
    # 建物の下・道の下を通るのは道ではなく建物・水路で、道は地表にある。
    "building_passage": StructureValue("建物の下の通り抜け", False),
    "culvert": StructureValue("道の下の水路", False),
}
#: 値の意味は OSM wiki の Key:bridge の値の表による。
BRIDGE_VALUES: dict[str, StructureValue] = {
    "yes": StructureValue("橋", True),
    "viaduct": StructureValue("高架橋", True),
    "boardwalk": StructureValue("木道", True),
    # 運河・水を運ぶ橋で、それに沿う道も橋の上を通る。
    "aqueduct": StructureValue("水路橋", True),
    "covered": StructureValue("屋根付きの橋", True),
    # 動く径間の橋。動く径間だけにこの値を付け、動かない径間は別の値で描く。
    "movable": StructureValue("可動橋", True),
    "cantilever": StructureValue("片持ちの橋", True),
    # 短い径間を架台（bent）で支えて連ねた橋。
    "trestle": StructureValue("架台の上の橋", True),
    # wiki の値の表には無いが、使われている値で、吊り橋の意味が明らか。
    "suspension_bridge": StructureValue("吊り橋", True),
    # 低い水位のときだけ水面の上を通し、増水で沈む橋で、道は水面すれすれにある。
    "low_water_crossing": StructureValue("沈下橋", False),
}
TUNNEL_VALUE_LABELS = {value: spec.label for value, spec in TUNNEL_VALUES.items()}
BRIDGE_VALUE_LABELS = {value: spec.label for value, spec in BRIDGE_VALUES.items()}
#: 側ごとのタグ（`sidewalk:left`等）も同じ表で読む（側ごとのタグは yes・no・separate を持つ）。
SIDEWALK_VALUE_LABELS: dict[str, str] = {
    "both": "両側にある",
    "left": "左側にある",
    "right": "右側にある",
    "yes": "ある",
    "separate": "別の道として描いた",
    "lane": "車道に塗った歩行者の帯",
    "no": "なし",
}
BICYCLE_ROAD_VALUE_LABELS: dict[str, str] = {"yes": "自転車のために指定した道", "no": "自転車のための指定なし"}
ACCESS_VALUE_LABELS: dict[str, str] = {
    "yes": "通ってよい",
    "no": "通行禁止",
    "designated": "通るよう指定された",
    "permissive": "所有者の許しで通ってよい",
    "dismount": "降りて押して通る",
    "use_sidepath": "隣の自転車道を通る",
    "destination": "目的地へ行くときだけ通ってよい",
    "private": "関係者だけ",
}
CYCLEWAY_VALUE_LABELS: dict[str, str] = {
    "track": "自転車道（車道と分離）",
    "lane": "自転車レーン",
    "shared_lane": "車と共用の帯",
    "share_busway": "バスと共用の帯",
    "opposite_lane": "逆向きの自転車レーン",
    "opposite": "自転車だけ逆向きに通れる",
    "separate": "別の道として描いた自転車道",
    "shoulder": "路肩",
    "no": "なし",
}
SEGREGATED_VALUE_LABELS: dict[str, str] = {"yes": "歩行者と分けて通る", "no": "歩行者と混ざって通る"}
MOTORROAD_VALUE_LABELS: dict[str, str] = {"yes": "自動車専用道路", "no": "自動車専用でない"}
FOOTWAY_VALUE_LABELS: dict[str, str] = {
    "sidewalk": "車道沿いの歩道",
    "crossing": "横断歩道",
    "traffic_island": "横断歩道の中の島",
    "lane": "車道に塗った歩行者の帯",
}
SERVICE_VALUE_LABELS: dict[str, str] = {
    "alley": "路地",
    "driveway": "私道の出入り",
    "parking_aisle": "駐車場の通路",
    "drive-through": "ドライブスルーの通路",
    "emergency_access": "緊急車両の通路",
}
RAMP_VALUE_LABELS: dict[str, str] = {"yes": "斜面あり", "no": "斜面なし", "separate": "斜面を別の道として描いた"}
RAMP_BICYCLE_VALUE_LABELS: dict[str, str] = {"yes": "自転車を押して通れる溝", "automatic": "自転車を運ぶ動く溝", "no": "自転車の溝なし"}
RAMP_STROLLER_VALUE_LABELS: dict[str, str] = {"yes": "ベビーカーを押して通れる溝", "no": "ベビーカーの溝なし"}
#: OSM wiki の Key:class:bicycle の値ごとの定義による。並びは走りよい順。
CLASS_BICYCLE_VALUE_LABELS: dict[str, str] = {
    "3": "遠回りしても通る値打ちがある",
    "2": "自転車でとても走りやすい",
    "1": "選ぶとよい",
    "0": "ほかの道と変わらない",
    "-1": "ほかの道を選ぶほうがよい",
    "-2": "目的地へ行くときだけ使う（向かない）",
    "-3": "どうしても避ける",
}

#: 自転車ルートの関係の種類（`network`。https://wiki.openstreetmap.org/wiki/Cycle_routes ）。並びは種類の広さの順（広い順）。
BICYCLE_ROUTE_NETWORK_VALUE_LABELS: dict[str, str] = {
    "icn": "国をまたぐサイクリングルート",
    "ncn": "国のサイクリングルート",
    "rcn": "広域のサイクリングルート",
    "lcn": "地元のサイクリングルート",
}

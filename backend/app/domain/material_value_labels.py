"""材料の値（OSMタグ生値）ごとの日本語ラベル対訳表（`domain/material_catalog.py: MaterialSpec.value_labels`へ渡す）。

地図の表示分類（管理DBの道の区分。多対一で束ねる）とは独立した、1値1ラベルの対訳である。
各値のラベルはOSM wikiの各キー（Key:highway・Key:surface等）のタグ定義による。
"""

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
    "living_street": "住宅街の道[歩車共存]",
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
    "paved": "舗装[種別不明]",
    "chipseal": "チップシール舗装",
    "concrete": "コンクリート",
    "concrete:plates": "コンクリート版",
    "concrete:lanes": "コンクリート帯[轍部のみ舗装]",
    "paving_stones": "石畳[切石]",
    "bricks": "レンガ舗装",
    "compacted": "締固め砂利",
    "fine_gravel": "細砂利",
    "gravel": "砂利",
    "pebblestone": "小石敷き",
    "rock": "岩盤",
    "unpaved": "未舗装[種別不明]",
    "dirt": "土",
    "ground": "地面[土・砂利混合]",
    "earth": "土[地表面]",
    "mud": "泥",
    "sand": "砂",
    "grass": "芝・草地",
    "woodchips": "ウッドチップ",
    "sett": "石畳[玉石]",
    "cobblestone": "玉石舗装",
    "unhewn_cobblestone": "玉石舗装[未加工]",
}

#: 呼び名はOSMの定義（Key:tracktype）の路面の中身から付ける。並びは固い路面から柔らかい路面への順。
TRACKTYPE_VALUE_LABELS: dict[str, str] = {
    "grade1": "1 舗装・固く締まる",
    "grade2": "2 砂利[未舗装]",
    "grade3": "3 砂利と土が半々",
    "grade4": "4 土・草が主",
    "grade5": "5 土・草・砂",
}

SMOOTHNESS_VALUE_LABELS: dict[str, str] = {
    "excellent": "非常に良好[ロードバイク推奨]",
    "good": "良好",
    "intermediate": "普通",
    "bad": "悪い",
    "very_bad": "かなり悪い",
    "horrible": "劣悪",
    "very_horrible": "極めて劣悪",
    "impassable": "通行不能",
}

# 道の区分を決める事実（タグの値を束ねずに持つ材料）の対訳。値の意味はOSM wikiのKey:access・Key:cycleway・
# Key:segregated・Key:motorroad・Key:footway・Key:service・Key:rampの定義による。
ACCESS_VALUE_LABELS: dict[str, str] = {
    "yes": "通ってよい",
    "no": "通行禁止",
    "designated": "通行を指定",
    "permissive": "所有者の許しで通ってよい",
    "dismount": "降りて押して通る",
    "use_sidepath": "並ぶ専用の道を使う",
    "destination": "目的地へ行くときだけ通ってよい",
    "private": "関係者だけ",
}
CYCLEWAY_VALUE_LABELS: dict[str, str] = {
    "track": "自転車道[車道と分離]",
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
    "-2": "目的地へ行くときだけ使う[向かない]",
    "-3": "どうしても避ける",
}
#: 道の上の点の barrier の値。OSM wiki の Key:barrier（https://wiki.openstreetmap.org/wiki/Key:barrier ）の値ごとの定義による。
#: 並びは自転車を止める強さの順（強い順）で、区間に2つ以上の種類の点があるときは一番強いものを区間の値にする（並びに無い値はその後ろで
#: 綴りの順）。強さは定義が書く自転車の通り方で決める: 道を塞ぐもの（壁・柵・防護柵・崩れた土砂・地面の突起）、人だけが通れるもの
#: （踏み越し段・改札・人だけの門。丸太は自転車を持ち上げて越える）、止まって検問・料金を受けるもの、開け閉めする門（開き戸の門は
#: 自転車が通れることが多い）、自転車が速度を落として通るもの（自転車止めの柵・オートバイ止めの柵・縁石の段）、車を止めて自転車は脇を
#: 通れるもの（鎖・ロープ・高さ制限・ブロック・植木鉢・杭）、通れる切れ目の順。種類の分からない値は最後に置く。
BARRIER_VALUE_LABELS: dict[str, str] = {
    "wall": "壁",
    "fence": "柵",
    "jersey_barrier": "コンクリートの防護柵",
    "guard_rail": "ガードレール",
    "debris": "崩れた土砂等",
    "spikes": "入るのを止める地面の突起",
    "stile": "踏み越し段",
    "turnstile": "回転式の改札",
    "kissing_gate": "人だけが通れる囲いの門",
    "wicket_gate": "人だけが通る小門",
    "log": "丸太",
    "border_control": "国境の検問",
    "toll_booth": "料金所",
    "gate": "門・ゲート",
    "hampshire_gate": "外せる針金の柵の門",
    "sliding_gate": "引き戸の門",
    "lift_gate": "遮断機",
    "bump_gate": "車で押し開ける門",
    "swing_gate": "開き戸の門",
    "cycle_barrier": "自転車止めの柵",
    "motorcycle_barrier": "オートバイ止めの柵",
    "kerb": "縁石の段",
    "chain": "鎖",
    "rope": "ロープ",
    "height_restrictor": "高さ制限の枠",
    "block": "車止めのブロック",
    "planter": "植木鉢",
    "bollard": "車止めの杭",
    "entrance": "塀・柵の切れ目",
    "yes": "柵・車止め等[種類不明]",
}

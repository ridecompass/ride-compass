"""道に規制を描く層（ルートが守る規制の層と、警察の台帳の参考の層）の描き方の宣言。

画面へは生成物（`mapDisplay.regulation`）でだけ届き、本番プロセスは読まない。規制の種類・決まり・タイルのプロパティの宣言を
読むので、それらに読まれる`domain/map_display.py`とは別のファイルに置く（同じファイルに置くと import が循環する）。
"""

from collections.abc import Collection
from typing import Any

from app.domain.hard_filters import ALWAYS_EXCLUDED_RULES, HARD_FILTER_PROPERTY
from app.domain.legal_rules import TURN_PROHIBITED_RULES
from app.domain.map_display import LEGAL_RESTRICTION_LAYER_ID, MAP_LAYERS, REGULATION_REFERENCE_LAYER_ID
from app.domain.regulation_reference import REFERENCE_KIND_PROPERTY, REFERENCE_TEXT_PROPERTY
from app.domain.road_features import HIGHWAY_PROPERTY, ONE_WAY_AGAINST, ONE_WAY_ALONG, ONE_WAY_PROPERTY
from app.domain.traffic_regulation import REGULATION_SPECS, RegulationKind, RegulationPlace
from app.domain.turn_signs import TURN_SIGN_BEARING_PROPERTY, TURN_SIGN_PROPERTY, TURN_SIGN_VALUES

#: 通れない道の縞と、一方通行の帯の模様（`domain/map_display.py: LEGAL_RESTRICTION_LAYER_ID`の層）。線の太さは背景の地図がその道を
#: 描く太さに合わせる（道路タブを地図で見ている間の段の線も同じ太さ）。縞は1周期の幅（px）、帯は山形の間隔と線の太さ（px）と帯の濃さ。
LEGAL_STRIPE_PERIOD_PX = 10
ONE_WAY_CHEVRON_SPACING_PX = 14
ONE_WAY_CHEVRON_STROKE_PX = 3.5
ONE_WAY_BAND_OPACITY = 0.5
#: 曲がる所の禁止の通れる向きの標識（ルートが守る規制の層）の一辺と、交差点から入る道の手前へ離す距離（px）。
TURN_SIGN_SIZE_PX = 18
TURN_SIGN_SETBACK_PX = 22


#: ルートが守る規制の層の凡例の、規制の種類に当たらない通行禁止の縞の行の説明。
LEGAL_STRIPE_DESCRIPTION = "自転車がいつも通れない道です。ルートは通りません。"
#: 同じ凡例の、規制の種類の行の説明。行の名前は種類の宣言が持ち、説明は種類を描く絵（縞・一方通行の帯・曲がる所の標識）ごとに持つ。
REGULATION_STRIPE_DESCRIPTION = "自転車が通れない道です。ルートは通りません（時間を決めた規制は、その時間に通る見込みのとき）。"
ONE_WAY_BAND_DESCRIPTION = "山形の向きにだけ走れます。ルートは逆向きに走りません（時間を決めた規制は、その時間に通る見込みのとき）。"
TURN_SIGN_DESCRIPTION = "交差点の手前の青い丸の矢印の向きにだけ曲がれます。ルートはほかの向きへ曲がりません（標識は地図を寄せたときに出ます）。"

#: 規制の種類を地図に描く絵。区間の規制は、向きを持つ種類は一方通行の帯（`band`）、ほかは通れない道の縞（`stripe`）。曲がる所は
#: 標識か印（`turn`）、区間の終わり（一時停止）は印（`stop`）。
REGULATION_MARKS: dict[RegulationKind, str] = {
    kind: ("turn" if spec.place is RegulationPlace.TURN else "stop" if spec.place is RegulationPlace.EDGE_END
           else "band" if spec.directed else "stripe")
    for kind, spec in REGULATION_SPECS.items()}
#: 参考の層（`domain/map_display.py: REGULATION_REFERENCE_LAYER_ID`）の縞と帯を、背景の地図が描く道の縁から離す幅と、縞と帯の太さ
#: （px。ルートが守る規制の縞・帯は道の太さで道の上に描くので、その外に出る）、曲がる所の白抜きの丸の線の太さ、一時停止の塗った丸と
#: 曲がる所の白抜きの丸の半径（px。同じ交差点の端に重なっても見分けられる大きさの差にする）。
REGULATION_REFERENCE_GAP_PX = 2
REGULATION_REFERENCE_BAND_WIDTH_PX = 6
REGULATION_REFERENCE_RING_WIDTH_PX = 2.5
REGULATION_REFERENCE_STOP_RADIUS_PX = 3.5
REGULATION_REFERENCE_TURN_RADIUS_PX = 6.5
#: 参考の層を押したときの小窓の頭に出す断り。
REGULATION_REFERENCE_NOTICE = "警察の台帳（JARTIC）の写しで、参考です。ルートと所要時間には使っていません。現地の標識に従ってください。"
#: 参考の層の凡例の、種類を描く絵（縞・帯・一時停止の印・曲がる所の印）ごとの説明。時間を決めた規制も時刻によらず描く。
REGULATION_REFERENCE_STRIPE_DESCRIPTION = "台帳で自転車が通れない道です（時間を決めた規制もいつも出します。押すと効く時間が分かります）。"
REGULATION_REFERENCE_BAND_DESCRIPTION = "台帳で、山形の向きにだけ走れる道です（時間を決めた規制もいつも出します。押すと効く時間が分かります）。"
REGULATION_REFERENCE_STOP_DESCRIPTION = "台帳で自転車も一時停止する所です（塗った丸の印。地図を寄せたときに出ます）。"
REGULATION_REFERENCE_TURN_DESCRIPTION = "台帳で、交差点へ入るこの道から曲がれる向きが決まっている所です（白抜きの丸の印。地図を寄せたときに出ます）。"

_DATA_SOURCES = {layer_id: spec.data_source for layer_id, spec in MAP_LAYERS}

#: 規制の層の描き方。どの層も同じ形で、模様の寸法と通れる向きのプロパティは層の間で共有する。
#:
#: 層ごとの宣言（並びは地図の重なりと凡例の並び）の`roadLayer`は読む道の区間の線のタイルの名前で、層の絵の出所
#: （`domain/map_display.py: MapLayerSpec.data_source`）。`kindProperty`は行（規制の種類）を引くプロパティで、種類の`values`はその値。
#: `colors`は色の名前（`domain/display_palette.py: SEMANTIC_COLORS`）、`beside`は道の脇へずらして細く描く寸法（無ければ道の上に道の
#: 太さで描く）、`turn`は曲がる所の描き方、`stop`は一時停止の丸、`tap`は押したときの小窓の文のプロパティと断り（無ければ押せない）、
#: `rest`はどの種類の値でもない縞の行（無ければ描かない）。
def regulation_display(reference_kinds: Collection[RegulationKind]) -> dict[str, Any]:
    """道に規制を描く層の描き方。`reference_kinds`は参考の層に描く規制の種類（警察の台帳から取り込む種類）。"""
    return {
        "oneWayProperty": ONE_WAY_PROPERTY,
        "oneWayAlong": ONE_WAY_ALONG,
        "oneWayAgainst": ONE_WAY_AGAINST,
        "highwayProperty": HIGHWAY_PROPERTY,
        "stripePeriodPx": LEGAL_STRIPE_PERIOD_PX,
        "chevronSpacingPx": ONE_WAY_CHEVRON_SPACING_PX,
        "chevronStrokePx": ONE_WAY_CHEVRON_STROKE_PX,
        "bandOpacity": ONE_WAY_BAND_OPACITY,
        "layers": {
            LEGAL_RESTRICTION_LAYER_ID: {
                "roadLayer": _DATA_SOURCES[LEGAL_RESTRICTION_LAYER_ID],
                "kindProperty": HARD_FILTER_PROPERTY,
                "colors": {"stripe": "legal_stripe", "stripeGap": "legal_stripe_gap", "band": "one_way_band",
                           "chevron": "one_way_chevron"},
                "beside": None,
                # 曲がる所の禁止の通れる向きの標識。値になりうる組の全部と、それぞれの通れる向き（`values`）。
                "turn": {"style": "sign", "property": TURN_SIGN_PROPERTY,
                         "bearingProperty": TURN_SIGN_BEARING_PROPERTY,
                         "values": {value: list(kinds) for value, kinds in TURN_SIGN_VALUES.items()},
                         "sizePx": TURN_SIGN_SIZE_PX, "setbackPx": TURN_SIGN_SETBACK_PX},
                "stop": None,
                "tap": None,
                # 規制の種類に当たらない通行禁止（いつも通れない道）の縞の行。名前は決まりの名前を並べる。
                "rest": {"label": "・".join(rule.label for rule in ALWAYS_EXCLUDED_RULES.values() if rule.regulation is None),
                         "description": LEGAL_STRIPE_DESCRIPTION},
                "markDescriptions": {"stripe": REGULATION_STRIPE_DESCRIPTION, "band": ONE_WAY_BAND_DESCRIPTION,
                                     "turn": TURN_SIGN_DESCRIPTION},
                # 通行禁止の決まりが読む規制の種類。`values`はその種類の規制が当たる通行禁止の名前。
                "kinds": {
                    kind.value: {"label": spec.label, "mark": REGULATION_MARKS[kind],
                                 "initiallyShown": spec.initially_shown,
                                 "values": [name for name, rule in ALWAYS_EXCLUDED_RULES.items() if rule.regulation is kind]}
                    for kind, spec in REGULATION_SPECS.items()
                    if kind in {rule.regulation for rule in (*ALWAYS_EXCLUDED_RULES.values(), *TURN_PROHIBITED_RULES.values())}},
            },
            REGULATION_REFERENCE_LAYER_ID: {
                "roadLayer": _DATA_SOURCES[REGULATION_REFERENCE_LAYER_ID],
                "kindProperty": REFERENCE_KIND_PROPERTY,
                "colors": {"stripe": "regulation_reference", "stripeGap": "legal_stripe_gap",
                           "band": "regulation_reference", "chevron": "one_way_chevron"},
                "beside": {"gapPx": REGULATION_REFERENCE_GAP_PX, "bandWidthPx": REGULATION_REFERENCE_BAND_WIDTH_PX},
                "turn": {"style": "ring", "radiusPx": REGULATION_REFERENCE_TURN_RADIUS_PX,
                         "widthPx": REGULATION_REFERENCE_RING_WIDTH_PX},
                "stop": {"radiusPx": REGULATION_REFERENCE_STOP_RADIUS_PX},
                "tap": {"textProperty": REFERENCE_TEXT_PROPERTY, "notice": REGULATION_REFERENCE_NOTICE},
                "rest": None,
                "markDescriptions": {"stripe": REGULATION_REFERENCE_STRIPE_DESCRIPTION,
                                     "band": REGULATION_REFERENCE_BAND_DESCRIPTION,
                                     "stop": REGULATION_REFERENCE_STOP_DESCRIPTION,
                                     "turn": REGULATION_REFERENCE_TURN_DESCRIPTION},
                # 種類の値はタイルが焼く種類の名前。時間を決めた規制も時刻によらず描くので、どの種類も最初から出す。
                "kinds": {kind.value: {"label": spec.label, "mark": REGULATION_MARKS[kind], "initiallyShown": True,
                                       "values": [kind.value]}
                          for kind, spec in REGULATION_SPECS.items() if kind in reference_kinds},
            },
        },
    }

"""法の決まりで、自転車の通り方が決まる道（地図の層と道路タブの見出し「自転車の通行規制」）。宣言はここだけが持つ。

決まりは次の種類に分かれる。
- 通行禁止（`PROHIBITED_RULES`）: 自転車が通ってはいけない道。地図は縞で描く。交通規制の種類に当たらない決まりは、いつも探索から
  除き、利用者は変えられない（0次ハードフィルタ。判定は`domain/hard_filters.py`）。道路タブは「通らない」に固定した行で示す。
- 向きの通行禁止（`DIRECTED_PROHIBITED_RULES`）: 区間を片方の向きに通ってはいけない道。地図は縞でなく、走れる向きを指す一方通行の
  山形で示す。
- 徐行（`SLOW_RULES`）: 自転車が徐行して通る道。地図は横棒で描く（区分の形は`domain/road_classes.py: SLOW_ZONES`）。

交通規制の種類に当たる決まり（`LegalRule.regulation`）と徐行は、警察の台帳（JARTIC）の写しを地図に参考として描くだけで、
ルートの探索と所要時間は読まない（配布を道へ写した精度が種類ごとに違い、OSMの道と食い違う所がある）。

条件は道の区分と同じ形（`domain/road_conditions.py`）。法の決まりなので管理DBには置かない——区分は管理DBで直せるが、法の決まりを
直してはいけない。"""

from typing import NamedTuple

from app.domain.material_catalog import (
    PEDESTRIAN_ROAD,
    SLOW_PLACE,
)
from app.domain.road_conditions import Condition, ConditionTerm
from app.domain.traffic_regulation import BICYCLE_EXCEPTED, BICYCLE_PROHIBITED, RegulationKind


class LegalRule(NamedTuple):
    #: 画面に出す名前と説明。決まりと同じ行に持つ——名前だけ別の表にすると、決まりを足したときに名前の無い行ができ、画面に内部名が出る。
    label: str
    description: str
    #: 該当する道（`domain/road_conditions.py: conditions_match`の条件。どれかに当たる道）。
    conditions: list[Condition]
    #: 条件が読む交通規制の種類（交通規制に依らない決まりはNone）。
    regulation: RegulationKind | None = None


def _fact_is(fact_key: str, *values: str) -> Condition:
    return {fact_key: ConditionTerm(fact_values=list(values), negated=False, matches_absent=False)}


def _regulated(kind: RegulationKind, label: str, description: str) -> LegalRule:
    """交通規制の種類`kind`の、自転車も対象の組が効く道（向きを持つ種類は、効く向きの区間の行）。"""
    return LegalRule(label, description, [_fact_is(kind.value, BICYCLE_PROHIBITED)], kind)


#: 通行禁止: 自転車が走ってはいけない道。時刻で変わる事実（交通規制の種類の材料）を読む決まりは、判定する側が渡した時刻の事実の列で
#: 決まる。
PROHIBITED_RULES: dict[str, LegalRule] = {
    "motorway": LegalRule(
        "高速道路・自動車専用道路",
        "高速道路と、自動車専用の標識のある一般道[バイパス等]。自転車は通れないので、いつも経路から外します。",
        [_fact_is("highway", "motorway", "motorway_link"), _fact_is("motorroad", "yes")],
    ),
    "no_bicycle": LegalRule(
        "自転車通行禁止",
        "自転車の通行が禁止された道。いつも経路から外します。",
        [_fact_is("bicycle", "no")],
    ),
    "pedestrian_bicycle": _regulated(
        RegulationKind.PEDESTRIAN_ROAD,
        "歩行者用道路[自転車も通行禁止の時間]",
        "時間を決めて歩行者だけが通れる道[歩行者天国等]で、自転車も通れない時間。警察の台帳[JARTIC]の写しで、参考です。ルートには使っていません。",
    ),
    "closure": _regulated(
        RegulationKind.TRAFFIC_CLOSURE,
        "通行止め[自転車も通れない時間]",
        "警察の交通規制で通行が止められた道[通行禁止・車両通行止め等]で、自転車も通れない時間。"
        "警察の台帳[JARTIC]の写しで、参考です。ルートには使っていません。",
    ),
    "railway_crossing_closure": _regulated(
        RegulationKind.RAILWAY_CROSSING_CLOSURE,
        "踏切の車両通行禁止[自転車も通れない時間]",
        "警察の交通規制で車両の通行が禁止された踏切で、自転車も通れない時間。警察の台帳[JARTIC]の写しで、参考です。ルートには使っていません。",
    ),
}

#: 向きの通行禁止: 区間を片方の向きに走ってはいけない道。その向きの区間の行に当たる（材料は向きを持つ規制の種類のもの）。
DIRECTED_PROHIBITED_RULES: dict[str, LegalRule] = {
    "one_way": _regulated(
        RegulationKind.ONE_WAY,
        "一方通行の逆向き[自転車も対象の時間]",
        "警察の交通規制の一方通行で、自転車も対象の時間に、走れる向きの逆へ通ること。"
        "警察の台帳[JARTIC]の写しで、参考です。ルートには使っていません。",
    ),
}

#: 通行禁止と向きの通行禁止のうち、交通規制の種類に当たる決まり（名前→決まり）。地図の縞・山形の凡例が、ルートに使わない参考として
#: 名指す。
EDGE_REGULATION_RULES: dict[str, LegalRule] = {
    name: rule for name, rule in {**PROHIBITED_RULES, **DIRECTED_PROHIBITED_RULES}.items() if rule.regulation is not None}

#: 徐行: 自転車が徐行して通る道。時刻で変わる事実を読む決まりは、判定する側が渡した時刻の事実の列で決まる。
SLOW_RULES: dict[str, LegalRule] = {
    "pedestrian_road": LegalRule(
        "歩行者用道路[自転車は徐行の時間]",
        "時間を決めて歩行者だけが通れる道[歩行者天国等]で、自転車は禁止から外れ、徐行して通れる時間。警察の台帳[JARTIC]の写しで、参考です。ルートには使っていません。",
        [_fact_is(PEDESTRIAN_ROAD, BICYCLE_EXCEPTED)],
    ),
    "slow_place": LegalRule(
        "徐行場所[自転車も徐行の時間]",
        "警察の交通規制で徐行しなければならない場所で、自転車も対象の時間。警察の台帳[JARTIC]の写しで、参考です。ルートには使っていません。",
        [_fact_is(SLOW_PLACE, BICYCLE_PROHIBITED)],
    ),
}

#: 徐行の決まりの、区分の列・路面タイルのプロパティの鍵。地図の線の層のid（管理DBの分け方の鍵。英小文字・数字・`_`の
#: 綴り）と重ならないよう`-`を含める。
SLOW_ZONE_KEY = "slow-zone"

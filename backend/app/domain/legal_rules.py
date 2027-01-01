"""法の決まりと、自転車では通れない点で、自転車の通り方が決まる道（地図の層と道路タブの見出し「自転車の通行規制」）。宣言はここだけが持つ。

決まりは次の種類に分かれる。どれも OSM のデータだけを読む——ルートと所要時間は、誤りを直す道がある OSM だけで決める（JARTIC の
規制は読まない）。
- 通行禁止（`PROHIBITED_RULES`）: 自転車が通ってはいけない道と、通れない門・柵がある道。地図は縞で描く。いつも探索から除き、利用者は変えられない（0次ハードフィルタ。
  判定は`domain/hard_filters.py`）。道路タブは「通らない」に固定した行で示す。
- 向きの通行禁止（`DIRECTED_PROHIBITED_RULES`）: 区間を片方の向きに通ってはいけない道。地図は縞でなく、走れる向きを指す一方通行の
  山形で示す。探索からは、通行禁止と同じくいつも除く。
- 曲がる所の通行禁止（`TURN_PROHIBITED_RULES`）: 交差点で、ほかの向きへ曲がってはいけない曲がり。探索はその曲がりを通らない。

交通規制の種類に当たる決まり（`LegalRule.regulation`）は、OSM のタグから作った規制（`domain/osm_regulations.py`）を時刻ごとに読む。
時間帯つきの規制は、その時間帯に通る見込みのときだけ効く（`domain/timed_regulations.py`）。

条件は道の区分と同じ形（`domain/road_conditions.py`）。法の決まりなので管理DBには置かない——区分は管理DBで直せるが、法の決まりを
直してはいけない。
"""

from typing import NamedTuple

from app.domain.material_catalog import CLOSING_POINT, PREMISES
from app.domain.road_conditions import TRUE_FACT_VALUE, Condition, ConditionTerm
from app.domain.traffic_regulation import BICYCLE_PROHIBITED, RegulationKind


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
    """交通規制の種類`kind`の組が効く道（向きを持つ種類は、効く向きの区間の行）。"""
    return LegalRule(label, description, [_fact_is(kind.value, BICYCLE_PROHIBITED)], kind)


#: 通行禁止: 自転車が走ってはいけない道。時刻で変わる事実（交通規制の種類の材料）を読む決まりは、判定する側が渡した時刻の事実の列で
#: 決まる。
PROHIBITED_RULES: dict[str, LegalRule] = {
    "motorway": LegalRule(
        "高速道路・自動車専用道路",
        "高速道路と、バイパスなど自動車専用の一般道。自転車は通れず、いつも外します。",
        [_fact_is("highway", "motorway", "motorway_link"), _fact_is("motorroad", "yes")],
    ),
    "closing_point": LegalRule(
        "通れない門や柵のある道",
        "道の途中に、鍵のかかった門や、道をふさぐ柵・壁や、自転車の通行止めと書かれた柵・門がある道。自転車は通れず、いつも外します。",
        [_fact_is(CLOSING_POINT, TRUE_FACT_VALUE)],
    ),
    "premises": LegalRule(
        "施設の敷地の中の道",
        "入場料の要る園や、工場・学校・ゴルフ場・霊園等の敷地の中にある、通路・歩道・山道。通り抜けられないものとして、いつも外します。"
        "敷地の中でも、国道から住宅街の道までの公道と、自転車道と、自転車で通れると書かれた道は外しません。",
        [_fact_is(PREMISES, TRUE_FACT_VALUE)],
    ),
    "closure": _regulated(
        RegulationKind.TRAFFIC_CLOSURE,
        "通行止め・自転車通行禁止・私道",
        "車両や自転車の通行止め・私道・客だけ・許可が要るなど、自転車が通れないと書かれた道。時間を決めた通行止めは、その時間に通るときだけ外します。",
    ),
}

#: 向きの通行禁止: 区間を片方の向きに走ってはいけない道。その向きの区間の行に当たる（材料は向きを持つ規制の種類のもの）。
DIRECTED_PROHIBITED_RULES: dict[str, LegalRule] = {
    "one_way": _regulated(
        RegulationKind.ONE_WAY,
        "一方通行の逆向き",
        "一方通行を逆に走ること。時間を決めたものは、その時間に通るときだけ外します。",
    ),
}

#: 曲がる所の通行禁止: 交差点へ入る区間から、ほかの区間へ曲がってはいけない曲がり。道ではなく曲がりに当たるので、該当する道は無い
#: （条件は空）。
TURN_PROHIBITED_RULES: dict[str, LegalRule] = {
    "turn_prohibition": LegalRule(
        "指定方向外進行禁止",
        "交差点で、決められた向きにだけ進める所で、ほかの向きへ曲がること。その時間に曲がる見込みなら、その曲がりを通りません。",
        [], RegulationKind.TURN_PROHIBITION,
    ),
}

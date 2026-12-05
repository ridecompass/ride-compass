"""法の決まりで、自転車の通り方が決まる道（地図の層と道路タブの見出し「自転車の通行規制」）。宣言はここだけが持つ。

決まりは次の種類に分かれる。どれも OSM のデータだけを読む——ルートと所要時間は、誤りを直す道がある OSM だけで決める（JARTIC の
規制は読まない）。
- 通行禁止（`PROHIBITED_RULES`）: 自転車が通ってはいけない道。地図は縞で描く。いつも探索から除き、利用者は変えられない（0次ハードフィルタ。
  判定は`domain/hard_filters.py`）。道路タブは「通らない」に固定した行で示す。
- 向きの通行禁止（`DIRECTED_PROHIBITED_RULES`）: 区間を片方の向きに通ってはいけない道。地図は縞でなく、走れる向きを指す一方通行の
  山形で示す。探索からは、通行禁止と同じくいつも除く。
- 曲がる所の通行禁止（`TURN_PROHIBITED_RULES`）: 交差点で、ほかの向きへ曲がってはいけない曲がり。探索はその曲がりを通らない。OSM の
  曲がりの禁止はまだ取り込んでいないので、当たる曲がりは無い。

交通規制の種類に当たる決まり（`LegalRule.regulation`）は、OSM のタグから作った規制（`domain/osm_regulations.py`）を時刻ごとに読む。
時間帯つきの規制は、その時間帯に通る見込みのときだけ効く（`domain/timed_regulations.py`）。

条件は道の区分と同じ形（`domain/road_conditions.py`）。法の決まりなので管理DBには置かない——区分は管理DBで直せるが、法の決まりを
直してはいけない。
"""

from typing import NamedTuple

from app.domain.road_conditions import Condition, ConditionTerm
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
    "closure": _regulated(
        RegulationKind.TRAFFIC_CLOSURE,
        "通行止め・私道",
        "通行が禁止された道と、関係者だけが通れる道[私道等]。自転車の通行を許す道を除き、経路から外します。時間を決めた通行止めは、"
        "その時間に通る見込みのときだけ外します。",
    ),
}

#: 向きの通行禁止: 区間を片方の向きに走ってはいけない道。その向きの区間の行に当たる（材料は向きを持つ規制の種類のもの）。
DIRECTED_PROHIBITED_RULES: dict[str, LegalRule] = {
    "one_way": _regulated(
        RegulationKind.ONE_WAY,
        "一方通行の逆向き",
        "一方通行の道を、走れる向きの逆へ通ること。自転車を除く一方通行は含みません。いつも経路から外します。時間を決めた一方通行は、"
        "その時間に通る見込みのときだけ外します。",
    ),
}

#: 曲がる所の通行禁止: 交差点へ入る区間から、ほかの区間へ曲がってはいけない曲がり。道ではなく曲がりに当たるので、該当する道は無い
#: （条件は空）。OSM の曲がりの禁止はまだ取り込んでいないので、当たる曲がりは無い。
TURN_PROHIBITED_RULES: dict[str, LegalRule] = {
    "turn_prohibition": LegalRule(
        "指定方向外進行禁止",
        "交差点で、決められた向きにだけ進める所で、ほかの向きへ曲がること。その時間に曲がる見込みなら、その曲がりを通りません。",
        [], RegulationKind.TURN_PROHIBITION,
    ),
}

"""法の決まりで、自転車の通り方が決まる道（地図の層と道路タブの見出し「自転車の通行規制」）。宣言はここだけが持つ。

決まりは3つの種類に分かれる。
- 通行禁止（`PROHIBITED_RULES`）: 自転車が通ってはいけない道。いつも探索から除き、利用者は変えられない（0次ハードフィルタ。
  判定は`domain/hard_filters.py`）。地図は縞で描き、道路タブは「通らない」に固定した行で示す。
- 向きの通行禁止（`DIRECTED_PROHIBITED_RULES`）: 区間を片方の向きに通ってはいけない道。通行禁止と同じく、その向きはいつも探索から
  除く。地図は縞でなく、走れる向きを指す一方通行の山形で示し、道路タブの行には出さない。
- 徐行（`SLOW_RULES`）: 自転車が徐行して通る道。利用者は避け方を選べ、決まりごとに既定の段を持つ（道の区分の列に、管理DBの分け方と
  同じ形で加わる。`domain/road_classes.py: SLOW_ZONES`）。

条件は道の区分と同じ形（`domain/road_conditions.py`）。法の決まりなので管理DBには置かない——区分は管理DBで直せるが、法の決まりを
直してはいけない。
"""

from typing import NamedTuple

from app.domain.material_catalog import (
    NO_ENTRY,
    ONE_WAY_REGULATION,
    PEDESTRIAN_ROAD,
    RAILWAY_CROSSING_CLOSURE,
    SLOW_PLACE,
    TRAFFIC_CLOSURE,
)
from app.domain.road_conditions import Condition, ConditionTerm
from app.domain.traffic_regulation import BICYCLE_EXCEPTED, BICYCLE_PROHIBITED


class LegalRule(NamedTuple):
    #: 画面に出す名前と説明。決まりと同じ行に持つ——名前だけ別の表にすると、決まりを足したときに名前の無い行ができ、画面に内部名が出る。
    label: str
    description: str
    #: 該当する道（`domain/road_conditions.py: conditions_match`の条件。どれかに当たる道）。
    conditions: list[Condition]


class SlowRule(NamedTuple):
    rule: LegalRule
    #: 道路タブの既定の段（`domain/road_avoidance.py: AvoidanceLevel`）。
    default_level: str


def _fact_is(fact_key: str, *values: str) -> Condition:
    return {fact_key: ConditionTerm(fact_values=list(values), negated=False, matches_absent=False)}


#: 通行禁止: 自転車が走ってはいけない道。どれもいつも除き、要求では入り切りを受けない（0次ハードフィルタ。`domain/hard_filters.py`）。
#: 時刻で変わる事実（材料`pedestrian_road`）を読む決まりは、判定する側が渡した時刻の事実の列で決まる。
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
    "pedestrian_bicycle": LegalRule(
        "歩行者用道路[自転車も通行禁止の時間]",
        "時間を決めて歩行者だけが通れる道[歩行者天国等]で、自転車も通れない時間。その時間に通る見込みなら、いつも経路から外します。",
        [_fact_is(PEDESTRIAN_ROAD, BICYCLE_PROHIBITED)],
    ),
    "closure": LegalRule(
        "通行止め[自転車も通れない時間]",
        "警察の交通規制で通行が止められた道[通行禁止・車両通行止め等]で、自転車も通れない時間。その時間に通る見込みなら、いつも経路から外します。",
        [_fact_is(TRAFFIC_CLOSURE, BICYCLE_PROHIBITED)],
    ),
    "railway_crossing_closure": LegalRule(
        "踏切の車両通行禁止[自転車も通れない時間]",
        "警察の交通規制で車両の通行が禁止された踏切で、自転車も通れない時間。その時間に通る見込みなら、いつも経路から外します。",
        [_fact_is(RAILWAY_CROSSING_CLOSURE, BICYCLE_PROHIBITED)],
    ),
}

#: 向きの通行禁止: 区間を片方の向きに走ってはいけない道。その向きの区間の行に当たる（材料は向きを持つ規制の種類のもの）。
DIRECTED_PROHIBITED_RULES: dict[str, LegalRule] = {
    "one_way": LegalRule(
        "一方通行の逆向き[自転車も対象の時間]",
        "警察の交通規制の一方通行で、自転車も対象の時間に、走れる向きの逆へ通ること。その時間に通る見込みなら、その向きはいつも"
        "経路から外します。",
        [_fact_is(ONE_WAY_REGULATION, BICYCLE_PROHIBITED)],
    ),
    "no_entry": LegalRule(
        "車両進入禁止の向き[自転車も対象の時間]",
        "警察の交通規制の車両進入禁止で、自転車も対象の時間に、標識のある側から道へ入ること。その時間に通る見込みなら、その向きは"
        "いつも経路から外します。",
        [_fact_is(NO_ENTRY, BICYCLE_PROHIBITED)],
    ),
}

#: 徐行: 自転車が徐行して通る道。時刻で変わる事実を読む決まりは、判定する側が渡した時刻の事実の列で決まる。
SLOW_RULES: dict[str, SlowRule] = {
    "pedestrian_road": SlowRule(
        LegalRule(
            "歩行者用道路[自転車は徐行の時間]",
            "時間を決めて歩行者だけが通れる道[歩行者天国等]で、自転車は禁止から外れ、徐行して通れる時間。",
            [_fact_is(PEDESTRIAN_ROAD, BICYCLE_EXCEPTED)],
        ),
        "avoid",
    ),
    "slow_place": SlowRule(
        LegalRule(
            "徐行場所[自転車も徐行の時間]",
            "警察の交通規制で徐行しなければならない場所で、自転車も対象の時間。",
            [_fact_is(SLOW_PLACE, BICYCLE_PROHIBITED)],
        ),
        "slight_avoid",
    ),
}

#: 徐行の決まりの、区分の列・道路タブの行・路面タイルのプロパティの鍵。地図の線の層のid（管理DBの分け方の鍵。英小文字・数字・`_`の
#: 綴り）と重ならないよう`-`を含める。
SLOW_ZONE_KEY = "slow-zone"

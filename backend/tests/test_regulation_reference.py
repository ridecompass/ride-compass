"""地図の参考の層（`domain/regulation_reference.py`）が、警察の台帳の規制の当たりから焼くフィーチャーと、押したときの文。

ここで見ないもの:
- 当たりと条件の組を表から読むこと → `test_derive_traffic_regulations.py`（段を流した表の上で読む）
- 規制が通る時刻に効くかの判断 → `test_traffic_regulation.py`
"""

import pytest

from app.domain.regulation_reference import (
    REFERENCE_KIND_PROPERTY,
    REFERENCE_TEXT_PROPERTY,
    ReferenceHit,
    reference_features,
    reference_text,
)
from app.domain.road_features import HIGHWAY_PROPERTY, ONE_WAY_AGAINST, ONE_WAY_ALONG, ONE_WAY_PROPERTY
from app.domain.traffic_regulation import HOLIDAY_BIT, RegulationKind, RegulationPlace, RegulationSlot, weekday_bits

CLOSURE, ONE_WAY, STOP, TURN = (RegulationKind.TRAFFIC_CLOSURE, RegulationKind.ONE_WAY, RegulationKind.STOP,
                                RegulationKind.TURN_PROHIBITION)
WEEKDAYS = weekday_bits(0, 1, 2, 3, 4)


@pytest.mark.parametrize(("slots", "text"), [
    # 組を持たない規制は、全部の車両にいつも効く。
    ((), "通行止め: いつも（自転車も対象）"),
    ((RegulationSlot(True, hours_from=7 * 60 + 30, hours_to=9 * 60, days=WEEKDAYS),), "通行止め: 月〜金 7:30〜9:00（自転車も対象）"),
    # 日をまたぐ時間・飛び飛びの曜日と休日・期間と除外。
    ((RegulationSlot(True, hours_from=22 * 60, hours_to=6 * 60, days=weekday_bits(0, 2) | HOLIDAY_BIT),),
     "通行止め: 月・水・休日 22:00〜翌6:00（自転車も対象）"),
    ((RegulationSlot(True, period_from=401, period_to=930, except_days=weekday_bits(5, 6)),),
     "通行止め: 4月1日〜9月30日（土・日を除く）（自転車も対象）"),
    # 自転車を対象にしない組は文に出さず、同じ条件の組は1つにまとめる。
    ((RegulationSlot(False, hours_from=8 * 60, hours_to=20 * 60), RegulationSlot(True, days=WEEKDAYS),
      RegulationSlot(True, days=WEEKDAYS)), "通行止め: 月〜金（自転車も対象）"),
])
def test_the_text_names_the_conditions_bicycles_are_bound_by(slots, text):
    """押したときの文は、規制の種類の名前と、普通自転車も対象の組の条件（期間・曜日・時間・除外）を読める形で並べる。"""
    assert reference_text(CLOSURE, slots) == text


def _hit(regulation_id: str, kind: RegulationKind, place: RegulationPlace, segment: int = 0,
         forward: bool | None = None, highway: str | None = None) -> ReferenceHit:
    return ReferenceHit(regulation_id, kind, place, 7, segment, forward, highway, regulation_id.encode())


def test_the_features_draw_regulations_bicycles_are_bound_by():
    """いつでも自転車を除く規制と、徐行の場所（通れなくする規制でない）は描かない。時刻で変わる組を持つ規制も時刻によらず描き、
    一方通行の線には通れる向き（規制が効く向きの逆）を、道の種別の分かる区間にはその種別を載せる。曲がる所の規制は、出る区間ごとの当たりを
    入る区間の1つにまとめる。"""
    timed = RegulationSlot(True, hours_from=8 * 60, hours_to=20 * 60)
    hits = [
        _hit("cars_only", CLOSURE, RegulationPlace.EDGE),
        _hit("timed", CLOSURE, RegulationPlace.EDGE, highway="residential"),
        _hit("slow", RegulationKind.SLOW_PLACE, RegulationPlace.EDGE, segment=2),
        _hit("one_way_east", ONE_WAY, RegulationPlace.EDGE, forward=False),
        _hit("one_way_west", ONE_WAY, RegulationPlace.EDGE, segment=1, forward=True),
        _hit("stop", STOP, RegulationPlace.EDGE_END, forward=True),
        _hit("turn", TURN, RegulationPlace.TURN, forward=True),
        _hit("turn", TURN, RegulationPlace.TURN, forward=True),
    ]

    keys, shapes, values = reference_features(hits, {"cars_only": [RegulationSlot(False)], "timed": [timed]})

    assert (keys, shapes, {key: {name: value for name, value in properties.items() if name != REFERENCE_TEXT_PROPERTY}
                           for key, properties in values.items()}) == (
        ["timed/7/0", "one_way_east/7/0", "one_way_west/7/1", "stop/7/0", "turn/7/0"],
        [b"timed", b"one_way_east", b"one_way_west", b"stop", b"turn"],
        {"timed/7/0": {REFERENCE_KIND_PROPERTY: CLOSURE.value, HIGHWAY_PROPERTY: "residential"},
         "one_way_east/7/0": {REFERENCE_KIND_PROPERTY: ONE_WAY.value, ONE_WAY_PROPERTY: ONE_WAY_ALONG},
         "one_way_west/7/1": {REFERENCE_KIND_PROPERTY: ONE_WAY.value, ONE_WAY_PROPERTY: ONE_WAY_AGAINST},
         "stop/7/0": {REFERENCE_KIND_PROPERTY: STOP.value},
         "turn/7/0": {REFERENCE_KIND_PROPERTY: TURN.value}})

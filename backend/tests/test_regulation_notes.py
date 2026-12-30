"""規制1件を道と区間の事実の「規制」に出す文（`domain/regulation_notes.py`）。

ここで見ないもの:
- 規制が通る時刻に効くかの判断 → `test_traffic_regulation.py`
- 道の並びに当たった規制を集めること → `test_road_network.py`
"""

import pytest

from app.domain.regulation_notes import regulation_note
from app.domain.traffic_regulation import HOLIDAY_BIT, RegulationKind, RegulationSlot, weekday_bits

CLOSURE = RegulationKind.TRAFFIC_CLOSURE
WEEKDAYS = weekday_bits(0, 1, 2, 3, 4)


@pytest.mark.parametrize(("slots", "when"), [
    # 組を持たない規制は、全部の車両にいつも効く。
    ((), "いつも"),
    ((RegulationSlot(True, hours_from=7 * 60 + 30, hours_to=9 * 60, days=WEEKDAYS),), "月〜金 7:30〜9:00"),
    # 日をまたぐ時間・飛び飛びの曜日と休日・期間と除外。
    ((RegulationSlot(True, hours_from=22 * 60, hours_to=6 * 60, days=weekday_bits(0, 2) | HOLIDAY_BIT),),
     "月・水・休日 22:00〜翌6:00"),
    ((RegulationSlot(True, period_from=401, period_to=930, except_days=weekday_bits(5, 6)),),
     "4月1日〜9月30日（土・日を除く）"),
    # 自転車を対象にしない組は文に出さず、同じ条件の組は1つにまとめる。
    ((RegulationSlot(False, hours_from=8 * 60, hours_to=20 * 60), RegulationSlot(True, days=WEEKDAYS),
      RegulationSlot(True, days=WEEKDAYS)), "月〜金"),
])
def test_the_note_names_the_kind_and_the_conditions_bicycles_are_bound_by(slots, when):
    """規制1件は、種類の名前と、普通自転車も対象の組の条件（期間・曜日・時間・除外）を読める形で並べた効く時で出す。"""
    assert regulation_note(CLOSURE, slots) == ("通行止め", when, "edge")


def test_a_regulation_never_binding_bicycles_has_no_note():
    """いつでも普通自転車を対象にしない規制は、道と区間の事実に出さない（地図の層も描かない）。"""
    assert regulation_note(CLOSURE, (RegulationSlot(False),)) is None

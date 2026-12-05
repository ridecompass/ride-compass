"""交通規制1件が、いつ・誰に効くかの判断（`domain/traffic_regulation.py`）。

ここで見ないもの:
- 配布のコードを条件の組の値へ読み替えること → `test_source_models.py`
- 規制を区間へ当てること → `test_derive_traffic_regulations.py`
"""

from datetime import datetime

import numpy as np
import pytest

from app.domain.time_zone import JST
from app.domain.traffic_regulation import (
    BICYCLE_EXCEPTED,
    BICYCLE_PROHIBITED,
    HOLIDAY_BIT,
    REGULATION_KINDS,
    REGULATION_VOCABS,
    RegulationKind,
    RegulationSlot,
    WEEKDAY_BITS,
    active_between,
    bicycles_together,
    regulation_codes,
    weekday_bits,
)

#: 8:00〜20:00に効く、自転車も対象の組。
DAYTIME = RegulationSlot(True, hours_from=8 * 60, hours_to=20 * 60)
SATURDAY, SUNDAY = weekday_bits(5), weekday_bits(6)
#: 平日の7:30〜8:30に効き、休日は効かない組（OSM の`Mo-Fr 07:30-08:30; Sa,Su,PH off`）。
SCHOOL_HOURS = RegulationSlot(True, hours_from=450, hours_to=510, days=weekday_bits(0, 1, 2, 3, 4),
                              except_days=SATURDAY | SUNDAY | HOLIDAY_BIT)


def at(month: int, day: int, hour: int, minute: int = 0) -> datetime:
    """2026年の日本の時刻。11月22日は日曜、23日は月曜の休日（勤労感謝の日）、24日は火曜。"""
    return datetime(2026, month, day, hour, minute, tzinfo=JST)


@pytest.mark.parametrize(("slot", "invariant"), [
    (RegulationSlot(True), True),
    (RegulationSlot(True, hours_from=0, hours_to=24 * 60), True),
    # 曜日が毎日なら、曜日で変わらない（休日の印は毎日に足しても同じ）。
    (RegulationSlot(True, days=WEEKDAY_BITS), True),
    (RegulationSlot(True, days=WEEKDAY_BITS | HOLIDAY_BIT), True),
    (DAYTIME, False),
    # 終日でも、曜日・期間の付いた組は時刻で変わる。
    (RegulationSlot(True, hours_from=0, hours_to=24 * 60, days=SUNDAY), False),
    (RegulationSlot(True, period_from=719, period_to=831), False),
])
def test_only_a_slot_without_any_time_condition_is_time_invariant(slot, invariant):
    assert slot.time_invariant is invariant


@pytest.mark.parametrize(("slot", "start", "end", "active"), [
    (DAYTIME, at(11, 24, 7), at(11, 24, 7, 59), False),
    # 時間帯の端に触れれば効く（厳しい側）。
    (DAYTIME, at(11, 24, 7, 30), at(11, 24, 8), True),
    (DAYTIME, at(11, 24, 20), at(11, 24, 21), False),
    # ルートのレグの時刻（予報の系列の時刻の形。時刻帯を持たない）はJSTの時刻として読む（マシンの時刻帯で読まない）。
    (DAYTIME, at(11, 24, 7, 59).replace(tzinfo=None), at(11, 24, 7, 59).replace(tzinfo=None), False),
    (DAYTIME, at(11, 24, 8).replace(tzinfo=None), at(11, 24, 8).replace(tzinfo=None), True),
    # 日をまたぐ時間の曜日は始まる日で決める: 日曜の22:00〜6:00は、月曜の3:00に効き、月曜の23:00には効かない。
    (RegulationSlot(True, hours_from=22 * 60, hours_to=6 * 60, days=SUNDAY), at(11, 23, 3), at(11, 23, 3), True),
    (RegulationSlot(True, hours_from=22 * 60, hours_to=6 * 60, days=SUNDAY), at(11, 23, 23), at(11, 23, 23), False),
    # 「日曜・休日」は、月曜の休日に効き、火曜には効かない。
    (RegulationSlot(True, days=SUNDAY | HOLIDAY_BIT), at(11, 23, 12), at(11, 23, 12), True),
    (RegulationSlot(True, days=SUNDAY | HOLIDAY_BIT), at(11, 24, 12), at(11, 24, 12), False),
    # 除外の曜日の休日は、平日でも除く: 月曜の休日には効かず、火曜には効く。
    (SCHOOL_HOURS, at(11, 23, 8), at(11, 23, 8), False),
    (SCHOOL_HOURS, at(11, 24, 8), at(11, 24, 8), True),
    # 期間は毎年くり返し、年をまたぐこともある。
    (RegulationSlot(True, period_from=719, period_to=831), at(8, 1, 12), at(8, 1, 12), True),
    (RegulationSlot(True, period_from=719, period_to=831), at(9, 1, 12), at(9, 1, 12), False),
    (RegulationSlot(True, period_from=1201, period_to=228), at(1, 15, 12), at(1, 15, 12), True),
    # 除外の時間だけに収まる間は効かず、はみ出せば効く。
    (RegulationSlot(True, hours_from=8 * 60, hours_to=20 * 60, except_hours_from=12 * 60, except_hours_to=13 * 60),
     at(11, 24, 12, 10), at(11, 24, 12, 50), False),
    (RegulationSlot(True, hours_from=8 * 60, hours_to=20 * 60, except_hours_from=12 * 60, except_hours_to=13 * 60),
     at(11, 24, 11, 50), at(11, 24, 12, 10), True),
])
def test_a_slot_is_active_when_it_applies_anywhere_in_the_interval(slot, start, end, active):
    assert active_between(slot, start, end) is active


def test_each_kind_decides_its_material_from_the_active_slots():
    """規制0は歩行者用道路で、自転車も対象の組と自転車は除外の組を持つ。規制1は組を持たない通行止め（いつでも全部の車両に効く）、
    規制2は自転車を除く組だけの通行止め。区間0〜2はそれぞれ規制0〜2、区間3は規制が無い。効いている組だけが値を決め、歩行者用道路は
    両方効けば自転車も禁止、通行止めは自転車を除く組では値を持たない。"""
    excepted = RegulationSlot(False, hours_from=8 * 60, hours_to=20 * 60)
    slots = np.array([DAYTIME.as_values(), excepted.as_values(), excepted.as_values()], dtype=np.int16)
    kind = np.array([REGULATION_KINDS.index(RegulationKind.PEDESTRIAN_ROAD), REGULATION_KINDS.index(RegulationKind.TRAFFIC_CLOSURE),
                     REGULATION_KINDS.index(RegulationKind.TRAFFIC_CLOSURE)])
    arrays = (np.array([0, 1, 2, 3]), np.array([1, 1, 1, 0]), np.array([0, 1, 2]), kind, np.array([2, 0, 1]), slots)

    def values(slot_active):
        codes = regulation_codes(np.arange(4), *arrays, np.array(slot_active), slotless_active=True)
        return {kind.value: [REGULATION_VOCABS[kind][code] for code in kind_codes.tolist()] for kind, kind_codes in codes.items()
                if kind in (RegulationKind.PEDESTRIAN_ROAD, RegulationKind.TRAFFIC_CLOSURE)}

    pedestrian, closure = RegulationKind.PEDESTRIAN_ROAD.value, RegulationKind.TRAFFIC_CLOSURE.value
    assert values([False, False, False]) == {pedestrian: [None] * 4, closure: [None, BICYCLE_PROHIBITED, None, None]}
    assert values([False, True, True]) == {pedestrian: [BICYCLE_EXCEPTED, None, None, None],
                                           closure: [None, BICYCLE_PROHIBITED, None, None]}
    assert values([True, True, True]) == {pedestrian: [BICYCLE_PROHIBITED, None, None, None],
                                          closure: [None, BICYCLE_PROHIBITED, None, None]}


@pytest.mark.parametrize(("first", "second", "together"), [
    ([DAYTIME], [RegulationSlot(True, hours_from=7 * 60, hours_to=9 * 60)], True),
    # 終わりの時刻ちょうどには、もう効かない。
    ([DAYTIME], [RegulationSlot(True, hours_from=20 * 60, hours_to=8 * 60)], False),
    ([DAYTIME], [RegulationSlot(False, hours_from=7 * 60, hours_to=9 * 60)], False),
    # 組を持たない規制は、いつでも全部の車両に効く。
    ([DAYTIME], [], True),
    ([RegulationSlot(True, days=SATURDAY)], [RegulationSlot(True, days=SUNDAY)], False),
    ([RegulationSlot(True, days=SATURDAY | SUNDAY | HOLIDAY_BIT)], [RegulationSlot(True, days=SUNDAY)], True),
    # 休日・期間で変わる組は1年を回す: 休日と夏の期間は海の日（7月20日）に重なり、休日と土曜は2026年には重ならない。
    ([RegulationSlot(True, days=HOLIDAY_BIT)], [RegulationSlot(True, period_from=719, period_to=831)], True),
    ([RegulationSlot(True, days=HOLIDAY_BIT)], [RegulationSlot(True, days=SATURDAY)], False),
])
def test_two_regulations_are_together_when_both_apply_to_bicycles_at_one_moment(first, second, together):
    """同じ区間の逆の向きに当たった2つの規制がどちらも効く時刻には、区間を両向きとも辿れない。"""
    assert bicycles_together(tuple(first), tuple(second)) is together

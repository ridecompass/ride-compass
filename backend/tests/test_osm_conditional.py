"""OSM の時間帯つきの値（`<タグ>:conditional`）の時間の条件を、条件の組へ解くこと（`infrastructure/osm_conditional.py`）。
例は本番の OSM にある書き方。

ここで見ないもの:
- 解いた値から規制を作る判断 → `test_osm_regulations.py`
- 条件の組が時刻に効くかの判断 → `test_traffic_regulation.py`
"""

import pytest

from app.domain.traffic_regulation import HOLIDAY_BIT, RegulationSlot, weekday_bits
from app.infrastructure.osm_conditional import time_slots

WEEKDAYS = weekday_bits(0, 1, 2, 3, 4)
WEEKEND = weekday_bits(5, 6)


@pytest.mark.parametrize(("condition", "slots"), [
    ("24/7", (RegulationSlot(True),)),
    ("Mo-Fr 07:30-08:30; Sa,Su,PH off",
     (RegulationSlot(True, hours_from=450, hours_to=510, days=WEEKDAYS, except_days=WEEKEND | HOLIDAY_BIT),)),
    # 時間の並びは時間ごとの組になる。24:00 を超える終わりは翌日の時刻。
    ("Mo-Fr 07:00-09:00,16:00-18:00", (RegulationSlot(True, hours_from=420, hours_to=540, days=WEEKDAYS),
                                       RegulationSlot(True, hours_from=960, hours_to=1080, days=WEEKDAYS))),
    ("22:00-26:00", (RegulationSlot(True, hours_from=1320, hours_to=120),)),
    # 月の範囲は、年をまたぐものも、終わりの月の末日までの期間になる。
    ("Apr-Oct 09:00-17:00; Nov-Mar 10:00-16:00",
     (RegulationSlot(True, hours_from=540, hours_to=1020, period_from=401, period_to=1031),
      RegulationSlot(True, hours_from=600, hours_to=960, period_from=1101, period_to=331))),
    # 後の規則が前の規則の日を上書きする書き方は、組の和で表せないので読まない。
    ("Mo-Su 08:00-18:00; Su 10:00-16:00", None),
    ("PH off; Mo-Fr 07:00-09:00", None),
    ("sunrise-sunset", None),
    ("Mo-Fr 07:00-09:00 SH off", None),
    ("PH-Mo 08:00-09:00", None),
    # 休日はどの曜日にも来るので、休日の規則は平日の規則の日を上書きする。
    ("Mo-Fr 08:00-18:00; PH 10:00-12:00", None),
    # 終わりの 00:00 はその日の終わり。始まりと終わりが同じ時間は、一日中か0分かを決められない。
    ("22:00-00:00", (RegulationSlot(True, hours_from=1320, hours_to=1440),)),
    ("08:00-08:00", None),
    ("06:00-30:00", None),
])
def test_only_conditions_that_slots_can_express_are_read(condition, slots):
    # タグの値は小文字で渡される（`osm_conditional.py: read_conditionals`が解く形）。
    assert time_slots(condition.lower()) == slots

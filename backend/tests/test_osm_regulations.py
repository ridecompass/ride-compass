"""OSM のタグと曲がりの禁止の関係から、自転車に効く交通規制を作る判断（`domain/osm_regulations.py`）。時間帯つきの値の例は、
本番の OSM にある書き方。

ここで見ないもの:
- 作った規制を区間と曲がる所へ当てること・一時停止の点の当て方 → `test_derive_traffic_regulations.py`
- 条件の組が時刻に効くかの判断 → `test_traffic_regulation.py`
"""

import pytest

from app.domain.osm_regulations import OsmRegulation, OsmTurnRestriction, time_slots, turn_restriction, way_regulations
from app.domain.traffic_regulation import HOLIDAY_BIT, RegulationKind, RegulationSlot, weekday_bits

WEEKDAYS = weekday_bits(0, 1, 2, 3, 4)
WEEKEND = weekday_bits(5, 6)
CLOSURE, ONE_WAY = RegulationKind.TRAFFIC_CLOSURE, RegulationKind.ONE_WAY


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
    # タグの値は小文字で渡される（`way_regulations`の入力の形）。
    assert time_slots(condition.lower()) == slots


# 道の通行方向を決めたタグ（`decided_by`）は、読む側が`domain/traffic.py: DIRECTION_RULES`で引いて渡す。
@pytest.mark.parametrize(("tags", "physical", "decided_by", "regulations", "unreadable"), [
    ({"oneway": "yes"}, "both", "oneway", [OsmRegulation(ONE_WAY, False, ())], 0),
    ({"oneway": "-1"}, "both", "oneway", [OsmRegulation(ONE_WAY, True, ())], 0),
    # 自転車を除く一方通行と、物理の通行方向で既に片向きの道（上下線の片側等）は作らない。
    ({"oneway": "yes", "oneway:bicycle": "no"}, "both", "oneway:bicycle", [], 0),
    ({"oneway:bicycle": "yes"}, "both", "oneway:bicycle", [OsmRegulation(ONE_WAY, False, ())], 0),
    ({"oneway": "yes"}, "forward", "oneway", [], 0),
    ({"oneway:conditional": "yes @ (07:00-09:00)"}, "both", None,
     [OsmRegulation(ONE_WAY, False, (RegulationSlot(True, hours_from=420, hours_to=540),))], 0),
    ({"oneway": "yes", "oneway:conditional": "no @ (22:00-06:00)"}, "both", "oneway",
     [OsmRegulation(ONE_WAY, False, (RegulationSlot(True, except_hours_from=1320, except_hours_to=360),))], 0),
    # 自転車の向きを`oneway:bicycle`が決める道は、車の時間帯を読まない。
    ({"oneway": "yes", "oneway:bicycle": "yes", "oneway:conditional": "no @ (22:00-06:00)"}, "both", "oneway:bicycle",
     [OsmRegulation(ONE_WAY, False, ())], 0),
    ({"oneway": "yes", "oneway:bicycle": "no", "oneway:conditional": "yes @ (07:00-09:00)"}, "both", "oneway:bicycle", [], 0),
    # 自転車の時間帯は、`oneway`が決めた向きを上書きする。
    ({"oneway": "yes", "oneway:bicycle:conditional": "no @ (22:00-06:00)"}, "both", "oneway",
     [OsmRegulation(ONE_WAY, False, (RegulationSlot(True, except_hours_from=1320, except_hours_to=360),))], 0),
    # 時間帯の向きがタグの向きと違う値は読まない。
    ({"oneway": "yes", "oneway:conditional": "-1 @ (07:00-09:00)"}, "both", "oneway", [OsmRegulation(ONE_WAY, False, ())], 1),
    # 向きの読めない時間帯つきの値と、値が一方通行の値でないタグの時間帯つきの値は、一方通行にしない。
    ({"oneway:conditional": "unknown @ (07:00-09:00)"}, "both", None, [], 1),
    ({"oneway": "yes", "oneway:conditional": "no @ (22:00-06:00)", "cycleway:conditional": "no @ (sa,su)"}, "both", "oneway",
     [OsmRegulation(ONE_WAY, False, (RegulationSlot(True, except_hours_from=1320, except_hours_to=360),))], 0),
    ({"access": "private"}, "both", None, [OsmRegulation(CLOSURE, None, ())], 0),
    # 狭い対象のタグが広い対象のタグを上書きする。自転車の禁止は法の決まりの自転車通行禁止が読む。
    ({"access": "no", "bicycle": "yes"}, "both", None, [], 0),
    ({"access": "no", "vehicle": "yes"}, "both", None, [], 0),
    ({"access": "yes", "vehicle": "no"}, "both", None, [OsmRegulation(CLOSURE, None, ())], 0),
    ({"access": "no", "bicycle": "no"}, "both", None, [], 0),
    ({"access": "no", "bicycle": "designated"}, "both", None, [], 0),
    # 自転車を閉じる`bicycle`も、広い対象のタグと時間帯つきの値を上書きする。
    ({"access": "yes", "bicycle": "private"}, "both", None, [OsmRegulation(CLOSURE, None, ())], 0),
    ({"bicycle": "private", "vehicle:conditional": "yes @ (mo-fr 08:00-18:00)"}, "both", None,
     [OsmRegulation(CLOSURE, None, ())], 0),
    # 自転車に許す値は、時間の無い`bicycle`でも時間帯つきの値でも同じに読む。
    ({"access": "no", "bicycle": "destination"}, "both", None, [], 0),
    # 押して通る私道は、自転車に乗って通れない。目的地へ行くときだけ通れる道は通行止めにしない。
    ({"vehicle": "private", "bicycle": "dismount"}, "both", None, [OsmRegulation(CLOSURE, None, ())], 0),
    ({"access": "destination"}, "both", None, [], 0),
    ({"access:conditional": "no @ (mo-fr 07:30-08:30; sa,su,ph off)"}, "both", None, [OsmRegulation(CLOSURE, None, (
        RegulationSlot(True, hours_from=450, hours_to=510, days=WEEKDAYS, except_days=WEEKEND | HOLIDAY_BIT),))], 0),
    ({"access": "no", "access:conditional": "yes @ (mo-fr 08:00-18:00)"}, "both", None, [OsmRegulation(CLOSURE, None, (
        RegulationSlot(True, except_hours_from=480, except_hours_to=1080, except_days=WEEKDAYS),))], 0),
    # 時間帯つきの値だけを持つ狭いタグは、広いタグの時間の無い値を受け継ぐ。広いタグの時間帯つきの値は、狭いタグの値が上書きする。
    ({"access": "no", "vehicle:conditional": "yes @ (mo-fr 08:00-18:00)"}, "both", None, [OsmRegulation(CLOSURE, None, (
        RegulationSlot(True, except_hours_from=480, except_hours_to=1080, except_days=WEEKDAYS),))], 0),
    ({"vehicle": "yes", "access:conditional": "no @ (07:00-09:00)"}, "both", None, [], 0),
    ({"bicycle": "dismount", "access:conditional": "no @ (07:00-09:00)"}, "both", None,
     [OsmRegulation(CLOSURE, None, (RegulationSlot(True, hours_from=420, hours_to=540),))], 0),
    # 読めない時間帯つきの値は、時間外も塞がないよう規制にせず数える。時間の無いタグで決まる規制は作る。
    ({"access:conditional": "no @ (mo-fr 07:00-09:00 and weight>5)"}, "both", None, [], 1),
    ({"access": "no", "access:conditional": "yes @ (sunrise-sunset)"}, "both", None, [OsmRegulation(CLOSURE, None, ())], 1),
])
def test_regulations_come_from_the_tags_that_bind_bicycles(tags, physical, decided_by, regulations, unreadable):
    assert way_regulations(tags, physical, decided_by) == (regulations, unreadable)


MORNING = (RegulationSlot(True, hours_from=420, hours_to=540, days=WEEKDAYS),)


@pytest.mark.parametrize(("tags", "restriction", "unreadable"), [
    ({"restriction": "no_right_turn"}, OsmTurnRestriction(False, ()), False),
    ({"restriction": "only_straight_on"}, OsmTurnRestriction(True, ()), False),
    # 自転車を除く関係と、自動車向けだけの関係（乗り物別の鍵だけを持つ）は作らない。
    ({"restriction": "no_left_turn", "except": "psv;bicycle"}, None, False),
    ({}, None, False),
    # 狭い対象の鍵が先に効く。
    ({"restriction:bicycle": "no_left_turn"}, OsmTurnRestriction(False, ()), False),
    ({"restriction": "no_left_turn", "restriction:bicycle": "none"}, None, False),
    ({"restriction:conditional": "no_left_turn @ (mo-fr 07:00-09:00)"}, OsmTurnRestriction(False, MORNING), False),
    ({"restriction": "only_left_turn", "restriction:conditional": "none @ (mo-fr 07:00-09:00)"}, OsmTurnRestriction(True, (
        RegulationSlot(True, except_hours_from=420, except_hours_to=540, except_days=WEEKDAYS),)), False),
    # 読めない値・非推奨の時間の書き方の関係は、時間外も塞がないよう作らずに数える。
    ({"restriction": "no_left_turn", "hour_on": "07:00", "hour_off": "09:00"}, None, True),
    ({"restriction": "charging_only"}, None, True),
    ({"restriction:conditional": "no_left_turn @ (sunrise-sunset)"}, None, True),
])
def test_turn_restrictions_bind_bicycles_unless_excepted(tags, restriction, unreadable):
    """曲がりの禁止の関係は自転車にも効く（`except`に`bicycle`があれば作らない）。`only_*`は`to`のほかの出口を、`no_*`は`to`への出口を禁じる。"""
    assert turn_restriction(tags) == (restriction, unreadable)

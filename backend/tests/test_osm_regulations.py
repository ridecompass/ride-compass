"""OSM のタグと曲がりの禁止の関係から、自転車に効く交通規制を作る判断（`domain/osm_regulations.py`）。時間帯つきの値の例は、
本番の OSM にある書き方で、取り込む側の読み（`infrastructure/osm_conditional.py: read_conditionals`）を通して渡す。

ここで見ないもの:
- 時間帯つきの値の文法を条件の組へ解くこと → `test_osm_conditional.py`
- 作った規制を区間と曲がる所へ当てること・一時停止の点の当て方 → `test_derive_traffic_regulations.py`
- 条件の組が時刻に効くかの判断 → `test_traffic_regulation.py`
"""

import pytest

from app.domain.osm_regulations import OsmRegulation, OsmTurnRestriction, turn_restriction, way_regulations
from app.domain.traffic_regulation import HOLIDAY_BIT, RegulationKind, RegulationSlot, weekday_bits
from app.infrastructure.osm_conditional import read_conditionals

WEEKDAYS = weekday_bits(0, 1, 2, 3, 4)
WEEKEND = weekday_bits(5, 6)
CLOSURE, ONE_WAY = RegulationKind.TRAFFIC_CLOSURE, RegulationKind.ONE_WAY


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
    # 片方の向きを閉じる向きつきの決まりは、いつでも効く一方通行。`oneway:bicycle`・一方通行の時間帯では外れない。
    ({"bicycle:backward": "no"}, "both", None, [OsmRegulation(ONE_WAY, False, ())], 0),
    ({"vehicle:forward": "no"}, "both", None, [OsmRegulation(ONE_WAY, True, ())], 0),
    ({"oneway": "yes", "oneway:bicycle": "no", "bicycle:backward": "no"}, "both", "oneway:bicycle",
     [OsmRegulation(ONE_WAY, False, ())], 0),
    ({"oneway": "yes", "oneway:conditional": "no @ (22:00-06:00)", "bicycle:backward": "no"}, "both", "oneway",
     [OsmRegulation(ONE_WAY, False, ())], 0),
    # 狭い乗り物の鍵は、向きの無いものでも広い乗り物の向きつきの決まりを上書きする。向きつきの開く値は一方通行を外さない。
    ({"vehicle:backward": "no", "bicycle": "yes"}, "both", None, [], 0),
    ({"oneway": "yes", "bicycle:backward": "yes"}, "both", "oneway", [OsmRegulation(ONE_WAY, False, ())], 0),
    # 向きつきの許す値は、向きの無い閉じる値からその向きだけを開く。
    ({"access": "no", "bicycle:forward": "yes"}, "both", None, [OsmRegulation(ONE_WAY, False, ())], 0),
    # 通れる向きが残らない道（両方の向きを閉じる・一方通行のタグと逆の向きを閉じる）は、通行止め1つ。
    ({"vehicle:forward": "no", "vehicle:backward": "no"}, "both", None, [OsmRegulation(CLOSURE, None, ())], 0),
    ({"oneway": "yes", "bicycle:forward": "no"}, "both", "oneway", [OsmRegulation(CLOSURE, None, ())], 0),
    # 時間帯つきの値は、向きごとに合わせる。両方の向きが閉じる時間は通行止め、片方の向きだけが閉じる時間は一方通行。
    ({"oneway": "yes", "oneway:conditional": "no @ (22:00-06:00)", "bicycle:forward": "no"}, "both", "oneway", [
        OsmRegulation(CLOSURE, None, (RegulationSlot(True, except_hours_from=1320, except_hours_to=360),)),
        OsmRegulation(ONE_WAY, True, ())], 0),
    ({"oneway": "no", "oneway:conditional": "-1 @ (07:00-09:00)", "bicycle:backward": "no"}, "both", "oneway", [
        OsmRegulation(CLOSURE, None, (RegulationSlot(True, hours_from=420, hours_to=540),)), OsmRegulation(ONE_WAY, False, ())], 0),
    ({"access": "no", "bicycle:forward": "yes", "access:conditional": "yes @ (sa,su)"}, "both", None,
     [OsmRegulation(ONE_WAY, False, (RegulationSlot(True, except_days=WEEKEND),))], 0),
    # 向きつきの時間帯つきの値と、向きつきの鍵と同じ乗り物の向きの無い時間帯つきの値は、その向きで読めないと数える。
    ({"bicycle:backward:conditional": "no @ (07:00-09:00)"}, "both", None, [], 1),
    ({"access": "no", "bicycle:forward": "yes", "bicycle:conditional": "no @ (07:00-09:00)"}, "both", None,
     [OsmRegulation(ONE_WAY, False, ())], 1),
    # 両方の向きが別の時間帯に閉じる道は、両方が閉じる時間を組の並びで表せないので、規制を作らず数える。
    ({"vehicle:forward": "no", "bicycle:conditional": "yes @ (07:00-09:00)", "oneway:conditional": "yes @ (17:00-19:00)"},
     "both", None, [], 1),
    ({"access": "private"}, "both", None, [OsmRegulation(CLOSURE, None, ())], 0),
    # 農林業・配達の車だけの道は、自転車には通行止め。
    ({"vehicle": "forestry"}, "both", None, [OsmRegulation(CLOSURE, None, ())], 0),
    ({"access:conditional": "delivery @ (00:00-06:00)"}, "both", None,
     [OsmRegulation(CLOSURE, None, (RegulationSlot(True, hours_from=0, hours_to=360),))], 0),
    # 狭い対象のタグが広い対象のタグを上書きする。
    ({"access": "no", "bicycle": "yes"}, "both", None, [], 0),
    ({"access": "no", "vehicle": "yes"}, "both", None, [], 0),
    ({"access": "yes", "vehicle": "no"}, "both", None, [OsmRegulation(CLOSURE, None, ())], 0),
    ({"access": "no", "bicycle": "no"}, "both", None, [OsmRegulation(CLOSURE, None, ())], 0),
    # 自転車の禁止も、向きつきの許す値がその向きを開く。
    ({"bicycle": "no", "bicycle:forward": "yes"}, "both", None, [OsmRegulation(ONE_WAY, False, ())], 0),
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
    # 狭いタグの時間帯は、自分の時間帯でだけ広いタグの時間帯を上書きする（広いタグの時間帯の残りは効く）。
    ({"access:conditional": "no @ (07:00-09:00)", "bicycle:conditional": "yes @ (08:00-09:00)"}, "both", None,
     [OsmRegulation(CLOSURE, None, (
         RegulationSlot(True, hours_from=420, hours_to=540, except_hours_from=480, except_hours_to=540),))], 0),
    # 読めない時間帯つきの値は、時間外も塞がないよう規制にせず数える。時間の無いタグで決まる規制は作る。
    ({"access:conditional": "no @ (mo-fr 07:00-09:00 and weight>5)"}, "both", None, [], 1),
    ({"access": "no", "access:conditional": "yes @ (sunrise-sunset)"}, "both", None, [OsmRegulation(CLOSURE, None, ())], 1),
])
def test_regulations_come_from_the_tags_that_bind_bicycles(tags, physical, decided_by, regulations, unreadable):
    assert way_regulations(*read_conditionals(tags), physical, decided_by) == (regulations, unreadable)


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
    # 狭い対象の鍵の時間帯は、自分の時間帯でだけ広い対象の鍵の時間帯を上書きする（7時台の禁止は残る）。
    ({"restriction:conditional": "no_left_turn @ (mo-fr 07:00-09:00)",
      "restriction:bicycle:conditional": "none @ (mo-fr 08:00-09:00)"}, OsmTurnRestriction(False, (
        RegulationSlot(True, hours_from=420, hours_to=540, days=WEEKDAYS,
                       except_hours_from=480, except_hours_to=540, except_days=WEEKDAYS),)), False),
    # 読めない値・非推奨の時間の書き方の関係は、時間外も塞がないよう作らずに数える。
    ({"restriction": "no_left_turn", "hour_on": "07:00", "hour_off": "09:00"}, None, True),
    ({"restriction": "charging_only"}, None, True),
    ({"restriction:conditional": "no_left_turn @ (sunrise-sunset)"}, None, True),
])
def test_turn_restrictions_bind_bicycles_unless_excepted(tags, restriction, unreadable):
    """曲がりの禁止の関係は自転車にも効く（`except`に`bicycle`があれば作らない）。`only_*`は`to`のほかの出口を、`no_*`は`to`への出口を禁じる。"""
    assert turn_restriction(*read_conditionals(tags)) == (restriction, unreadable)

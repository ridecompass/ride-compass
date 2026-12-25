"""JARTIC の規制1件を区間へ当てるかと、その条件の組の判断（`domain/jartic_acceptance.py`）。

ここで見ないもの:
- 配布の列と番号を読み替えること → `test_jartic_regulation_source.py`
- 受け入れた規制を区間へ当てること → `test_derive_traffic_regulations.py`
"""

import pytest

from app.domain.jartic_acceptance import JarticDays, JarticRefusal, JarticSlot, JarticVehicles, jartic_regulation
from app.domain.traffic_regulation import RegulationKind, RegulationShape, RegulationSlot, weekday_bits

CLOSURE, ONE_WAY = RegulationKind.TRAFFIC_CLOSURE, RegulationKind.ONE_WAY
LINE = RegulationShape.LINE
OTHER_ONLY = JarticVehicles(written=True, other_only=True)
BICYCLE = JarticVehicles(written=True, bicycle=True)
CARS = JarticVehicles(written=True)
SUNDAY = weekday_bits(6)


@pytest.mark.parametrize(("slot", "expected"), [
    # 始まりと終わりが同じ時刻は効く時間を読めないので、時間の条件を外していつも効くとみなす（外さないと条件の組の表へ書けない）。
    (JarticSlot(hours_from=420, hours_to=420, days=JarticDays(SUNDAY)), RegulationSlot(True, days=SUNDAY)),
    # 「その他」の曜日は読めないので、対象の曜日なら毎日、除外の曜日なら除外の全部を無いものとみなす（規制が効く側）。
    (JarticSlot(hours_from=480, hours_to=1200, days=JarticDays(other=True)), RegulationSlot(True, hours_from=480, hours_to=1200)),
    (JarticSlot(hours_from=480, hours_to=1200, except_hours_from=720, except_hours_to=780, except_days=JarticDays(other=True)),
     RegulationSlot(True, hours_from=480, hours_to=1200)),
    (JarticSlot(hours_from=480, hours_to=1200, except_days=JarticDays(SUNDAY)),
     RegulationSlot(True, hours_from=480, hours_to=1200, except_days=SUNDAY)),
    # 対象の車両を書かない組は車両の全部が対象。除外の車両に自転車を含めば、自転車は対象でない。
    (JarticSlot(days=JarticDays(SUNDAY), vehicles=CARS), RegulationSlot(False, days=SUNDAY)),
    (JarticSlot(days=JarticDays(SUNDAY), vehicles=BICYCLE), RegulationSlot(True, days=SUNDAY)),
    (JarticSlot(days=JarticDays(SUNDAY), except_vehicles=BICYCLE), RegulationSlot(False, days=SUNDAY)),
])
def test_a_slot_leans_to_the_regulation_applying_where_it_cannot_be_read(slot, expected):
    assert jartic_regulation(CLOSURE, LINE, [slot]) == (expected,)


def test_a_slot_without_any_field_is_not_a_slot():
    assert jartic_regulation(CLOSURE, LINE, [JarticSlot(), JarticSlot(days=JarticDays(SUNDAY))]) == (
        RegulationSlot(True, days=SUNDAY),)


@pytest.mark.parametrize(("kind", "shape", "slots", "expected"), [
    # 宣言の形に無い規制は、種類の表に無い場所・向きの当たりになるので断る。
    (RegulationKind.TURN_PROHIBITION, LINE, [], JarticRefusal.SHAPE),
    (None, None, [], JarticRefusal.SHAPE),
    # 「その他」の車両だけを除いていつでも全部に効くと書いた通行止めは、普段は効かない規制として断る。一方通行は同じ書き方でも受け入れる。
    (CLOSURE, LINE, [JarticSlot(except_vehicles=OTHER_ONLY), JarticSlot()], JarticRefusal.DORMANT),
    (ONE_WAY, LINE, [JarticSlot(except_vehicles=OTHER_ONLY)], (RegulationSlot(True),)),
    # 時間か、自動車だけの対象を書いた通行止めは普段の規制。
    (CLOSURE, LINE, [JarticSlot(hours_from=420, hours_to=540, except_vehicles=OTHER_ONLY)],
     (RegulationSlot(True, hours_from=420, hours_to=540),)),
    (CLOSURE, LINE, [JarticSlot(vehicles=CARS, except_vehicles=OTHER_ONLY)], (RegulationSlot(False),)),
])
def test_regulations_out_of_the_declared_shape_or_dormant_closures_are_refused(kind, shape, slots, expected):
    assert jartic_regulation(kind or CLOSURE, shape, slots) == expected

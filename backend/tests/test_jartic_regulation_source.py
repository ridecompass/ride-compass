"""JARTIC の配布の列と番号を値へ戻す読み替え（`infrastructure/jartic_regulation_source.py`）のうち、SQL の外で値へ戻すもの。

コードの値は配布元の説明書（JARTIC の拡張版標準フォーマット k_2.1）の共通コード表から取る。

ここで見ないもの:
- 読み替えた値から、規制を受け入れるか・条件の組をどう作るかの判断 → `test_jartic_acceptance.py`
- 条件の組が時刻に効くかの判断 → `test_traffic_regulation.py`
- 生データを読む SQL の列 → 派生の段のテスト（`test_derive_traffic_regulations.py`等）
"""

import json

import pytest

from app.domain.jartic_acceptance import JarticDays, JarticSlot, JarticVehicles
from app.domain.traffic_regulation import HOLIDAY_BIT, weekday_bits
from app.infrastructure.jartic_regulation_source import jartic_slots

_NO_VEHICLES = ["", "", "", ""]
_EMPTY = {"hours_from": "", "hours_to": "", "days": "", "period_from": "", "period_to": "", "vehicles": _NO_VEHICLES,
          "except_hours_from": "", "except_hours_to": "", "except_days": "", "except_period_from": "",
          "except_period_to": "", "except_vehicles": _NO_VEHICLES}


def _slot(**fields) -> JarticSlot:
    [slot] = jartic_slots(json.dumps([{**_EMPTY, **fields}]))
    return slot


def test_regulation_hours_are_minutes_and_0_or_2400_is_the_start_or_the_end_of_the_day():
    """終わりの「0」「2400」を24:00と読めないと、終日の規制が効かない時間帯になる。始まりの「2400」を0:00と読めないと、
    「2400〜0500」のような組が時刻の範囲を外れ、作り直しの段が条件の組の表へ書けずに落ちる。"""
    assert (_slot(hours_from="0730", hours_to="2400").hours_from, _slot(hours_from="0", hours_to="2400").hours_to) == (
        7 * 60 + 30, 24 * 60)
    assert _slot(hours_from="2200", hours_to="0").hours_to == 24 * 60
    assert (_slot(hours_from="2400", hours_to="0500").hours_from, _slot(hours_from="2400", hours_to="0500").hours_to) == (
        0, 5 * 60)


def test_day_codes_become_weekday_and_holiday_bits_or_other():
    assert _slot(days="3").days == JarticDays(weekday_bits(6) | HOLIDAY_BIT)
    assert _slot(except_days="9999").except_days == JarticDays(other=True)
    with pytest.raises(ValueError, match="規制曜日コード"):
        _slot(days="7")


def _vehicles(a: str = "", d: str = "") -> list[str]:
    return [a, "", "", d]


@pytest.mark.parametrize(("codes", "vehicles"), [
    (_NO_VEHICLES, JarticVehicles()),
    # 区分 A の車両は自転車を含む。区分 D の自転車の位と軽車両の位は自転車を含み、歩行者の位は含まない。
    (_vehicles(a="1"), JarticVehicles(written=True, bicycle=True)),
    (_vehicles(d="100"), JarticVehicles(written=True, bicycle=True)),
    (_vehicles(d="100000"), JarticVehicles(written=True, bicycle=True)),
    (_vehicles(d="1000000"), JarticVehicles(written=True)),
    # 区分 D の「その他」だけ。
    (_vehicles(d="100000000000000"), JarticVehicles(written=True, other_only=True)),
    (_vehicles(a="1", d="100000000000000"), JarticVehicles(written=True, bicycle=True)),
])
def test_vehicle_codes_tell_bicycles_and_the_other_vehicles(codes, vehicles):
    assert _slot(vehicles=codes).vehicles == vehicles

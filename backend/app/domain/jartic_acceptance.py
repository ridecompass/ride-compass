"""JARTIC の配布の交通規制1件を、区間へ当てる規制として受け入れるかと、その条件の組の判断。配布の列と番号の読み替えは
取り込む側（`infrastructure/jartic_regulation_source.py: jartic_slots`）が持ち、ここは読み替えた値（`JarticSlot`）だけを受け取る。

読めない条件は、どれも規制が効く側に倒す（効くはずの時間に効かない規制にしない）。
"""

from collections.abc import Sequence
from dataclasses import dataclass
from enum import StrEnum
import logging

from app.domain.traffic_regulation import (
    REGULATION_SPECS,
    RegulationKind,
    RegulationShape,
    RegulationSlot,
)

logger = logging.getLogger("ridecompass.jartic_acceptance")


@dataclass(frozen=True)
class JarticVehicles:
    """組の対象か除外の車両の欄を読み替えたもの。"""

    #: 車両のコードを1つでも書いたか。
    written: bool = False
    #: 普通自転車を含むか。
    bicycle: bool = False
    #: 書いたのが「その他」の車両だけか。
    other_only: bool = False


@dataclass(frozen=True)
class JarticDays:
    """規制曜日コードを読み替えたもの。"""

    #: 曜日の印（`RegulationSlot.days`）。書いていないか「その他」ならNone。
    bits: int | None = None
    #: 「その他（規制内容を参照）」で、曜日の条件を読めないか。
    other: bool = False


@dataclass(frozen=True)
class JarticSlot:
    """配布の条件の組1つを読み替えたもの。時間は0:00からの分（終わりの0:00は1440）、期間は月日の数（MMDD）。欄が無ければNone。"""

    hours_from: int | None = None
    hours_to: int | None = None
    days: JarticDays = JarticDays()
    period_from: int | None = None
    period_to: int | None = None
    except_hours_from: int | None = None
    except_hours_to: int | None = None
    except_days: JarticDays = JarticDays()
    except_period_from: int | None = None
    except_period_to: int | None = None
    vehicles: JarticVehicles = JarticVehicles()
    except_vehicles: JarticVehicles = JarticVehicles()

    @property
    def conditions_written(self) -> bool:
        """時間・曜日・期間と、その除外のどれかを書いたか。"""
        return any(value is not None for value in (
            self.hours_from, self.hours_to, self.period_from, self.period_to, self.except_hours_from, self.except_hours_to,
            self.except_period_from, self.except_period_to)) or any(
            days.bits is not None or days.other for days in (self.days, self.except_days))


class JarticRefusal(StrEnum):
    """区間へ当てない理由。"""

    #: 種類の宣言の取り込む形に無い（宣言を変える前の取込が採った形）。当てると、種類の表に無い場所・向きの当たりができる。
    SHAPE = "shape"
    #: 普段は効かない通行止め（災害時の交通規制等）の書き方: どの組も条件と対象の車両を書かず、除外の車両は「その他」だけ。
    #: 一方通行・歩行者用道路は、同じ書き方でも普段の規制でありうるので受け入れる。
    DORMANT = "dormant"


def _dormant(kind: RegulationKind, slots: Sequence[JarticSlot]) -> bool:
    return (kind is RegulationKind.TRAFFIC_CLOSURE
            and all(not slot.conditions_written and not slot.vehicles.written
                    and (slot.except_vehicles.other_only or not slot.except_vehicles.written) for slot in slots)
            and any(slot.except_vehicles.other_only for slot in slots))


def _hours(slot: JarticSlot) -> tuple[int | None, int | None]:
    """組の時間。始まりと終わりが同じ時刻（「0700〜0700」）は効く時間を読めないので、時間の条件を外していつも効くとみなす。"""
    if slot.hours_from is not None and slot.hours_from == slot.hours_to:
        logger.warning("規制時間の始まりと終わりが同じ（0:00から %d分）なので、時間の条件を外していつも効くとみなした", slot.hours_from)
        return None, None
    return slot.hours_from, slot.hours_to


def _regulation_slot(slot: JarticSlot) -> RegulationSlot:
    """組1つ。対象の車両を書かない組は車両の全部を対象とする。曜日が「その他」なら毎日効くとみなし、除外の曜日が「その他」なら
    除外は無いものとみなす。"""
    hours_from, hours_to = _hours(slot)
    excepts = {} if slot.except_days.other else {
        "except_hours_from": slot.except_hours_from, "except_hours_to": slot.except_hours_to, "except_days": slot.except_days.bits,
        "except_period_from": slot.except_period_from, "except_period_to": slot.except_period_to}
    return RegulationSlot(
        applies_to_bicycles=(not slot.vehicles.written or slot.vehicles.bicycle) and not slot.except_vehicles.bicycle,
        hours_from=hours_from, hours_to=hours_to, days=slot.days.bits, period_from=slot.period_from, period_to=slot.period_to,
        **excepts)


def jartic_regulation(kind: RegulationKind, shape: RegulationShape | None,
                      slots: Sequence[JarticSlot]) -> tuple[RegulationSlot, ...] | JarticRefusal:
    """種類`kind`・配布の形`shape`（読めなければNone）・条件の組`slots`の規制の、区間へ当てる条件の組（空ならいつでも効く）か、当てない理由。
    条件も車両も1つも書かない組は組に数えない。"""
    if _dormant(kind, slots):
        return JarticRefusal.DORMANT
    if shape not in REGULATION_SPECS[kind].shapes:
        return JarticRefusal.SHAPE
    return tuple(_regulation_slot(slot) for slot in slots
                 if slot.conditions_written or slot.vehicles.written or slot.except_vehicles.written)

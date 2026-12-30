"""交通規制1件を、道と区間の事実の「規制」に出す文にする: 種類の名前と、普通自転車も対象の組の効く時の文と、当たる所
（`regulation_note`）。出どころ（警察の台帳の写し・OSM）によらず同じ作り方なので、同じ規制は同じ文になる。
"""

from collections.abc import Sequence
from itertools import groupby

from app.domain.traffic_regulation import (
    HOLIDAY_BIT,
    MINUTES_PER_DAY,
    REGULATION_SPECS,
    WEEKDAY_BITS,
    RegulationKind,
    RegulationSlot,
    excepts_bicycles,
)

_WEEKDAY_NAMES = "月火水木金土日"


def _clock(minutes: int) -> str:
    return f"{minutes // 60}:{minutes % 60:02d}"


def _hours_text(start: int | None, end: int | None) -> str:
    if start is None or end is None or (start == 0 and end == MINUTES_PER_DAY):
        return ""
    return f"{_clock(start)}〜{'翌' if end <= start else ''}{_clock(end)}"


def _days_text(days: int | None) -> str:
    if days is None or days & WEEKDAY_BITS == WEEKDAY_BITS:
        return ""
    # 続く曜日（曜日の番号と並びの番号の差が同じもの）を1つの続きにする。
    runs = [[weekday for _, weekday in run] for _, run in groupby(
        enumerate(w for w in range(7) if days & (1 << w)), lambda pair: pair[1] - pair[0])]
    names = [_WEEKDAY_NAMES[run[0]] if len(run) == 1
             else f"{_WEEKDAY_NAMES[run[0]]}{'・' if len(run) == 2 else '〜'}{_WEEKDAY_NAMES[run[-1]]}" for run in runs]
    return "・".join([*names, *(["休日"] if days & HOLIDAY_BIT else [])])


def _period_text(start: int | None, end: int | None) -> str:
    if start is None or end is None:
        return ""
    return f"{start // 100}月{start % 100}日〜{end // 100}月{end % 100}日"


def _condition(hours: tuple[int | None, int | None], days: int | None, period: tuple[int | None, int | None]) -> str:
    return " ".join(part for part in (_period_text(*period), _days_text(days), _hours_text(*hours)) if part)


def _slot_text(slot: RegulationSlot) -> str:
    text = _condition((slot.hours_from, slot.hours_to), slot.days, (slot.period_from, slot.period_to)) or "いつも"
    excluded = _condition((slot.except_hours_from, slot.except_hours_to), slot.except_days,
                          (slot.except_period_from, slot.except_period_to))
    return f"{text}（{excluded}を除く）" if excluded else text


def regulation_note(kind: RegulationKind, slots: Sequence[RegulationSlot]) -> tuple[str, str, str] | None:
    """規制1件の、種類の名前と、普通自転車も対象の組の効く時の文と、当たる所（`RegulationPlace`の値）（例: (「通行止め」,
    「月〜金 7:30〜9:00」, "edge")）。組を持たない規制はいつも効く。いつでも普通自転車を対象にしない規制（`excepts_bicycles`）は
    見せないのでNone。"""
    if excepts_bicycles(slots):
        return None
    conditions = dict.fromkeys(_slot_text(slot) for slot in slots if slot.applies_to_bicycles) or {"いつも": None}
    spec = REGULATION_SPECS[kind]
    return spec.label, "／".join(conditions), spec.place.value

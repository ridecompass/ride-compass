"""OSM の時間帯つきの値（`<タグ>:conditional`）の書き方を、値と条件の組の並び（`domain/osm_regulations.py: Conditional`）へ解く。
解いた組から規制を作る判断は`domain/osm_regulations.py`が持つ。

**読める書き方だけを条件の組へ読み替え、読めない書き方はNoneにする**（読めない値で規制を作らないのは domain の判断）。書き方は OSM の定め
（https://wiki.openstreetmap.org/wiki/Conditional_restrictions と、時間の条件は
https://wiki.openstreetmap.org/wiki/Key:opening_hours/specification）。営業時間を読むライブラリ（opening-hours-py 等）は時刻ごとに
当たるかを答えるだけで条件の組を返さず、`@`で値と条件をつなぐ外側の書き方も読まないので、組へ読み替える部分をここで持つ。
"""

import calendar
import re
from collections.abc import Mapping
from dataclasses import dataclass

from app.domain.osm_regulations import CONDITIONAL_SUFFIX, Conditional, Slots
from app.domain.traffic_regulation import DAYS_MAX, HOLIDAY_BIT, MINUTES_PER_DAY, RegulationSlot, except_fields, weekday_bits

_WEEKDAYS = ("mo", "tu", "we", "th", "fr", "sa", "su")
_MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
_TIME = re.compile(r"^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$")
_DAY = r"(?:(?:mo|tu|we|th|fr|sa|su)(?:-(?:mo|tu|we|th|fr|sa|su))?|ph)"
_DAYS = re.compile(rf"^{_DAY}(?:,{_DAY})*$")
_MONTH_RANGE = re.compile(r"^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(?:-(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))?:?$")


@dataclass(frozen=True)
class _Rule:
    """時間の条件の1つの規則（`;`で区切った1つ）。"""

    days: int | None
    period: tuple[int, int] | None
    hours: tuple[tuple[int, int], ...]
    off: bool

    def slots(self, **excepted: int | None) -> Slots:
        """規則が当たる時間の組（時間の並びごとに1つ。自転車も対象）。`excepted`は組の除外の欄。"""
        return tuple(RegulationSlot(True, hours_from=start, hours_to=end, days=self.days,
                                    period_from=self.period[0] if self.period else None,
                                    period_to=self.period[1] if self.period else None, **excepted)
                     for start, end in self.hours or ((None, None),))


def _split_top(text: str, separator: str) -> list[str] | None:
    """括弧の外の`separator`で分ける。括弧の対が合わなければNone。"""
    parts, depth, start = [], 0, 0
    for i, char in enumerate(text):
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
            if depth < 0:
                return None
        elif char == separator and depth == 0:
            parts.append(text[start:i])
            start = i + 1
    if depth != 0:
        return None
    parts.append(text[start:])
    return [part.strip() for part in parts if part.strip()]


def _days(text: str) -> int:
    bits = 0
    for part in text.split(","):
        if part == "ph":
            bits |= HOLIDAY_BIT
            continue
        first, _, last = part.partition("-")
        start, end = _WEEKDAYS.index(first), _WEEKDAYS.index(last or first)
        bits |= weekday_bits(*(day % 7 for day in range(start, end + 1 if end >= start else end + 8)))
    return bits


def _period(first: str, last: str | None) -> tuple[int, int]:
    start, end = _MONTHS.index(first) + 1, _MONTHS.index(last or first) + 1
    # 2月は閏年の29日まで含める（期間は毎年くり返す月日の範囲で、終わりの日を含む）。
    return start * 100 + 1, end * 100 + calendar.monthrange(2024, end)[1]


def _hours(text: str) -> tuple[tuple[int, int], ...] | None:
    """時間の並び（0:00からの分の始まりと終わり。終わりは1〜1440で、始まりより前なら日をまたぐ）。読めなければNone。"""
    spans = []
    for part in text.split(","):
        match = _TIME.match(part)
        if match is None:
            return None
        h1, m1, h2, m2 = (int(group) for group in match.groups())
        start, end = h1 * 60 + m1, h2 * 60 + m2
        if start >= MINUTES_PER_DAY or end > 2 * MINUTES_PER_DAY or m1 >= 60 or m2 >= 60:
            return None
        # 24:00 を超える終わり（26:00 等）は翌日の時刻、終わりの 00:00 はその日の終わり（24:00）。
        end = end - MINUTES_PER_DAY if end > MINUTES_PER_DAY else end or MINUTES_PER_DAY
        # 始まりと終わりが同じ時間（08:00-08:00・06:00-30:00）は、一日中か0分かを書き方から決められない。
        if end == start:
            return None
        spans.append((start, end))
    return tuple(spans)


def _rule(text: str) -> _Rule | None:
    """`[月の範囲] [曜日] [時間] [off]`の1つの規則。読めなければNone。"""
    tokens = text.replace(", ", ",").split()
    off = bool(tokens) and tokens[-1] == "off"
    if off:
        tokens = tokens[:-1]
    period = days = None
    hours: tuple[tuple[int, int], ...] = ()
    if tokens and (month := _MONTH_RANGE.match(tokens[0])):
        period = _period(month.group(1), month.group(2))
        tokens = tokens[1:]
    if tokens and _DAYS.match(tokens[0]):
        days = _days(tokens[0])
        tokens = tokens[1:]
    if tokens and (spans := _hours(tokens[0])) is not None:
        hours = spans
        tokens = tokens[1:]
    if tokens or (period is None and days is None and not hours):
        return None
    return _Rule(days, period, hours, off)


def _month_days(period: tuple[int, int] | None) -> set[int]:
    if period is None:
        return set(range(1, 13))
    first, last = period[0] // 100, period[1] // 100
    return {(month - 1) % 12 + 1 for month in range(first, last + 1 if last >= first else last + 13)}


def _overlaps(first: _Rule, second: _Rule) -> bool:
    """2つの規則の当たる日が重なりうるか（曜日と、月の範囲の月が両方重なる）。重なれば後の規則が前を上書きするので、組の和では表せない。
    休日（`PH`）はどの曜日にも来るので、休日を含む規則はどの曜日の規則とも重なる。"""
    def reach(days: int | None) -> int:
        return DAYS_MAX if days is None or days & HOLIDAY_BIT else days

    return bool(reach(first.days) & reach(second.days)) and bool(_month_days(first.period) & _month_days(second.period))


def time_slots(condition: str) -> Slots | None:
    """時間の条件`condition`（営業時間の書き方の小文字。外側の括弧は外してある）が当たる時間の、条件の組（自転車も対象の組）。読めない
    書き方はNone。読む書き方は、`;`で区切った規則（月の範囲・曜日と休日`PH`・時間の並び）と、そのあとに置いた`off`の規則（当たる時間からの
    除外）。後の規則が前の規則の日を上書きする書き方（`Mo-Su 08:00-18:00; Su 10:00-16:00`・`Mo-Fr 08:00-18:00; PH 10:00-12:00`等）・
    `AND`・学校の休み`SH`・日の出等は読まない。"""
    if condition.strip() == "24/7":
        return (RegulationSlot(True),)
    parts = _split_top(condition, ";")
    rules = [_rule(part) for part in parts or ()]
    if not rules or None in rules:
        return None
    on = [rule for rule in rules if rule is not None and not rule.off]
    off = [rule for rule in rules if rule is not None and rule.off]
    if (not on or any(_overlaps(rule, earlier) for i, rule in enumerate(on) for earlier in on[:i])
            or any(rule is not None and rule.off for rule in rules[:rules.index(on[-1])])):
        return None
    excepted: dict[str, int | None] = {}
    if len(off) > 1:
        # 除外の欄は組1つ分なので、いくつもの`off`は曜日だけのものを曜日の和にする。
        if any(rule.hours or rule.period or rule.days is None for rule in off):
            return None
        except_days = 0
        for rule in off:
            except_days |= rule.days or 0
        excepted = {"except_days": except_days}
    elif off:
        (off_slot, *more) = off[0].slots()
        if more:
            return None
        excepted = except_fields(off_slot)
    return tuple(slot for rule in on for slot in rule.slots(**excepted))


def conditional_values(value: str) -> Conditional | None:
    """`<タグ>:conditional`の値を（値, 当たる時間の組）の並びにする。読めない書き方を1つでも含めばNone。"""
    rules = []
    for part in _split_top(value, ";") or ():
        tag_value, at, condition = part.partition("@")
        condition = condition.strip()
        if not at or not tag_value.strip() or " and " in condition:
            return None
        if condition.startswith("(") and condition.endswith(")"):
            condition = condition[1:-1]
        slots = time_slots(condition)
        if slots is None:
            return None
        rules.append((tag_value.strip(), slots))
    return tuple(rules) or None


def read_conditionals(tags: Mapping[str, str]) -> tuple[dict[str, str], dict[str, Conditional | None]]:
    """タグ`tags`（前後の空白を落とした小文字の値）を、時間の無いタグと、時間帯つきの値を解いたもの（元のタグの鍵ごと。読めなければNone）に分ける。"""
    plain = {key: value for key, value in tags.items() if not key.endswith(CONDITIONAL_SUFFIX)}
    timed = {key.removesuffix(CONDITIONAL_SUFFIX): conditional_values(value)
             for key, value in tags.items() if key.endswith(CONDITIONAL_SUFFIX)}
    return plain, timed

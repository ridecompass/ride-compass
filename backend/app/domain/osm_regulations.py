"""OSM のタグから、自転車に効く交通規制（`domain/traffic_regulation.py`）を作る判断。ルートと所要時間は、誤りを直す道がある OSM の
規制だけで決める（JARTIC の規制は表に出どころ`jartic`で残すだけで、今はルートも地図も読まない）。作る規制は次のとおりで、OSM に書く方法の無い規制（歩行者用道路・踏切の車両通行禁止・
徐行場所）は作らない。

- 一方通行: `oneway`（`oneway:bicycle`が自転車について上書きする）と`oneway:conditional`。上下線の片側・ランプ・環状交差点は物理の
  通行方向（`way_directions.direction`）で既に片向きなので作らない。
- 通行止め: `access`・`vehicle`の`no`・`private`（私道も、ルートで案内する場面が無いので通行止めに含める）と、その`:conditional`・
  `bicycle:conditional`。`bicycle`の`yes`等は自転車を許し、`bicycle=no`は法の決まりの自転車通行禁止が読むので作らない。
- 一時停止: `highway=stop`の点（区間の終わりへの当て方は`batch/derive_traffic_regulations.py`）。

**時間帯つきの値（`<タグ>:conditional`）は、読める書き方だけを条件の組へ読み替え、読めない書き方の規制は作らない**——読めない値を
いつでも効く規制にすると、時間外も塞ぐ（JARTIC の時間帯の欠けと同じ誤り）。書き方は OSM の定め
（https://wiki.openstreetmap.org/wiki/Conditional_restrictions と、時間の条件は
https://wiki.openstreetmap.org/wiki/Key:opening_hours/specification）。営業時間を読むライブラリ（opening-hours-py 等）は時刻ごとに
当たるかを答えるだけで条件の組を返さず、`@`で値と条件をつなぐ外側の書き方も読まないので、組へ読み替える部分をここで持つ。
"""

import calendar
import re
from collections.abc import Mapping
from dataclasses import dataclass

from app.domain.traffic import BICYCLE_ALLOWED_VALUES, DIRECTION_BACKWARD, DIRECTION_RULES, VEHICLE_DIRECTION_RULES
from app.domain.traffic_regulation import DAYS_MAX, HOLIDAY_BIT, MINUTES_PER_DAY, RegulationKind, RegulationSlot, weekday_bits

#: OSM のタグから作る、区間に当たる規制の種類。
OSM_EDGE_REGULATION_KINDS = frozenset({RegulationKind.TRAFFIC_CLOSURE, RegulationKind.ONE_WAY})
#: 通行止めとして読む`access`・`vehicle`の値。
_CLOSED_VALUES = frozenset({"no", "private"})
#: 通行止めを読むタグ。後ろのタグほど自転車について先に効く（OSM はより狭い対象のタグが広い対象のタグを上書きする）。
_CLOSURE_KEYS = ("access", "vehicle")
_BICYCLE_KEY = "bicycle"
_CONDITIONAL = ":conditional"
_ONEWAY_KEY = "oneway"
_BICYCLE_ONEWAY_KEY = "oneway:bicycle"

#: 規制を作るときに読むタグ（どれも無い道は規制を持たない）。
READ_KEYS: tuple[str, ...] = (
    _ONEWAY_KEY, _BICYCLE_ONEWAY_KEY, _ONEWAY_KEY + _CONDITIONAL, *_CLOSURE_KEYS,
    *(key + _CONDITIONAL for key in (*_CLOSURE_KEYS, _BICYCLE_KEY)))

_WEEKDAYS = ("mo", "tu", "we", "th", "fr", "sa", "su")
_MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
_TIME = re.compile(r"^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$")
_DAY = r"(?:(?:mo|tu|we|th|fr|sa|su)(?:-(?:mo|tu|we|th|fr|sa|su))?|ph)"
_DAYS = re.compile(rf"^{_DAY}(?:,{_DAY})*$")
_MONTH_RANGE = re.compile(r"^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(?:-(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))?:?$")


def _tag_value(tags: Mapping[str, str], key: str) -> str | None:
    """タグの値を、前後の空白を落として小文字にして返す（`domain/traffic.py: rule_match_sql`と同じ比べ方）。"""
    value = tags.get(key)
    return None if value is None else value.strip(" ").lower()


def _tagged_direction(tags: Mapping[str, str], rules: tuple[tuple[str, str, str, int], ...] = DIRECTION_RULES) -> str:
    """タグの通行方向（`domain/traffic.py: DIRECTION_RULES`の引き当て。`way_directions`の段が SQL で引くのと同じ表）。"""
    for key, value, direction, _priority in sorted(rules, key=lambda rule: rule[3]):
        if _tag_value(tags, key) == value:
            return direction
    return "both"


@dataclass(frozen=True)
class _Rule:
    """時間の条件の1つの規則（`;`で区切った1つ）。"""

    days: int | None
    period: tuple[int, int] | None
    hours: tuple[tuple[int, int], ...]
    off: bool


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


def _days(text: str) -> int | None:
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
    spans = []
    for part in text.split(","):
        match = _TIME.match(part)
        if match is None:
            return None
        h1, m1, h2, m2 = (int(group) for group in match.groups())
        start, end = h1 * 60 + m1, h2 * 60 + m2
        if start >= MINUTES_PER_DAY or end > 2 * MINUTES_PER_DAY or m1 >= 60 or m2 >= 60:
            return None
        # 24:00 を超える終わり（26:00 等）は翌日の時刻。終わりが始まりより前なら日をまたぐ（組の時間の読み方）。
        spans.append((start, end if end <= MINUTES_PER_DAY else end - MINUTES_PER_DAY))
    return tuple(spans)


def _rule(text: str) -> _Rule | None:
    """`[月の範囲] [曜日] [時間] [off]`の1つの規則。読めなければNone。"""
    tokens = text.lower().replace(", ", ",").split()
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


def time_slots(condition: str) -> tuple[RegulationSlot, ...] | None:
    """時間の条件`condition`（営業時間の書き方。外側の括弧は外してある）が当たる時間の、条件の組（自転車も対象の組）。読めない書き方は
    None。読む書き方は、`;`で区切った規則（月の範囲・曜日と休日`PH`・時間の並び）と、そのあとに置いた`off`の規則（当たる時間からの
    除外）。後の規則が前の規則の曜日を上書きする書き方（`Mo-Su 08:00-18:00; Su 10:00-16:00`等）・`AND`・学校の休み`SH`・日の出等は読まない。"""
    if condition.strip() == "24/7":
        return (RegulationSlot(True),)
    parts = _split_top(condition, ";")
    if not parts:
        return None
    rules = [_rule(part) for part in parts]
    if any(rule is None for rule in rules):
        return None
    on = [rule for rule in rules if rule is not None and not rule.off]
    off = [rule for rule in rules if rule is not None and rule.off]
    if not on:
        return None
    for i, rule in enumerate(on):
        if any(_overlaps(rule, earlier) for earlier in on[:i]):
            return None
    except_fields = {}
    if len(off) > 1:
        if any(rule.hours or rule.period for rule in off):
            return None
        except_fields = {"except_days": _or_days(rule.days for rule in off)}
    elif off:
        rule = off[0]
        if len(rule.hours) > 1:
            return None
        except_fields = {"except_days": rule.days, "except_hours_from": rule.hours[0][0] if rule.hours else None,
                         "except_hours_to": rule.hours[0][1] if rule.hours else None,
                         "except_period_from": rule.period[0] if rule.period else None,
                         "except_period_to": rule.period[1] if rule.period else None}
    slots = []
    for rule in on:
        for start, end in rule.hours or ((None, None),):
            slots.append(RegulationSlot(True, hours_from=start, hours_to=end, days=rule.days,
                                        period_from=rule.period[0] if rule.period else None,
                                        period_to=rule.period[1] if rule.period else None, **except_fields))
    return tuple(slots)




def _month_days(period: tuple[int, int] | None) -> set[int]:
    if period is None:
        return set(range(1, 13))
    first, last = period[0] // 100, period[1] // 100
    return {(month - 1) % 12 + 1 for month in range(first, last + 1 if last >= first else last + 13)}


def _overlaps(first: _Rule, second: _Rule) -> bool:
    """2つの規則の当たる日が重なりうるか（曜日と、月の範囲の月が両方重なる）。重なれば後の規則が前を上書きするので、組の和では表せない。"""
    days_first = first.days if first.days is not None else DAYS_MAX
    days_second = second.days if second.days is not None else DAYS_MAX
    return bool(days_first & days_second) and bool(_month_days(first.period) & _month_days(second.period))


def _or_days(values) -> int | None:
    bits = 0
    for value in values:
        if value is None:
            return None
        bits |= value
    return bits


def _conditional_rules(value: str) -> list[tuple[str, tuple[RegulationSlot, ...]]] | None:
    """`<タグ>:conditional`の値を（値, 当たる時間の組）の並びにする。読めない書き方を1つでも含めばNone。"""
    parts = _split_top(value, ";")
    if not parts:
        return None
    rules = []
    for part in parts:
        tag_value_text, at, condition = part.partition("@")
        condition = condition.strip()
        if not at or not tag_value_text.strip() or " and " in condition.lower():
            return None
        if condition.startswith("(") and condition.endswith(")"):
            condition = condition[1:-1]
        slots = time_slots(condition)
        if slots is None:
            return None
        rules.append((tag_value_text.strip().lower(), slots))
    return rules


@dataclass(frozen=True)
class OsmRegulation:
    """OSM のタグから作る、道1本に効く規制。"""

    kind: RegulationKind
    #: 効く向き（区間の形の向きに通るときに効くなら真。`edge_traffic_regulations.forward`）。向きを持たない規制はNone。
    forward: bool | None
    #: 条件の組。空ならいつでも自転車に効く。
    slots: tuple[RegulationSlot, ...]


def _excepting(allowed: tuple[RegulationSlot, ...]) -> tuple[RegulationSlot, ...] | None:
    """いつでも効く規制から、`allowed`の時間を除いた組。除く時間が組1つの除外の欄に収まらなければNone。"""
    if len(allowed) != 1 or allowed[0].excludes:
        return None
    a = allowed[0]
    return (RegulationSlot(True, except_hours_from=a.hours_from, except_hours_to=a.hours_to, except_days=a.days,
                           except_period_from=a.period_from, except_period_to=a.period_to),)


def _closure(tags: Mapping[str, str]) -> tuple[OsmRegulation | None, bool]:
    """通行止めの規制と、読めない時間帯つきの値があったか。"""
    bicycle = _tag_value(tags, _BICYCLE_KEY)
    bicycle_conditional = tags.get(_BICYCLE_KEY + _CONDITIONAL)
    if bicycle == "no":
        return None, False
    # 自転車について一番狭い対象のタグ（`vehicle`が`access`を上書きする）の値と、それより狭いか同じ対象の一番狭い時間帯つきの値。
    # 自転車を許す`bicycle`は、どちらも上書きする。
    narrowest = next((i for i in reversed(range(len(_CLOSURE_KEYS))) if _CLOSURE_KEYS[i] in tags), None)
    conditional = next((_CLOSURE_KEYS[i] + _CONDITIONAL for i in reversed(range(narrowest or 0, len(_CLOSURE_KEYS)))
                        if _CLOSURE_KEYS[i] + _CONDITIONAL in tags), None)
    bicycle_allowed = bicycle in BICYCLE_ALLOWED_VALUES
    closed_always = (narrowest is not None and _tag_value(tags, _CLOSURE_KEYS[narrowest]) in _CLOSED_VALUES
                     and not bicycle_allowed)
    closing: tuple[RegulationSlot, ...] = ()
    allowing: tuple[RegulationSlot, ...] = ()
    texts = [tags[conditional]] if conditional is not None and not bicycle_allowed else []
    if bicycle_conditional is not None:
        texts.append(bicycle_conditional)
    for text in texts:
        rules = _conditional_rules(text)
        if rules is None:
            return (OsmRegulation(RegulationKind.TRAFFIC_CLOSURE, None, ()) if closed_always else None), True
        for value, slots in rules:
            if value in _CLOSED_VALUES:
                closing += slots
            elif value in BICYCLE_ALLOWED_VALUES or value in {"permit", "destination"}:
                allowing += slots
            else:
                return (OsmRegulation(RegulationKind.TRAFFIC_CLOSURE, None, ()) if closed_always else None), True
    if closed_always:
        if not allowing:
            return OsmRegulation(RegulationKind.TRAFFIC_CLOSURE, None, ()), False
        excepted = _excepting(allowing)
        return OsmRegulation(RegulationKind.TRAFFIC_CLOSURE, None, excepted if excepted is not None else ()), excepted is None
    if not closing:
        return None, False
    if allowing:
        return None, True
    return OsmRegulation(RegulationKind.TRAFFIC_CLOSURE, None, closing), False


def _one_way(tags: Mapping[str, str], physical_direction: str) -> tuple[OsmRegulation | None, bool]:
    """一方通行の規制と、読めない時間帯つきの値があったか。"""
    if physical_direction != "both" or _tag_value(tags, _BICYCLE_ONEWAY_KEY) in {"no", "false", "0"}:
        return None, False
    direction = _tagged_direction(tags)
    conditional = tags.get(_ONEWAY_KEY + _CONDITIONAL)
    if conditional is None:
        if direction == "both":
            return None, False
        return OsmRegulation(RegulationKind.ONE_WAY, direction == DIRECTION_BACKWARD, ()), False
    rules = _conditional_rules(conditional)
    if rules is None or _BICYCLE_ONEWAY_KEY + _CONDITIONAL in tags:
        return (OsmRegulation(RegulationKind.ONE_WAY, direction == DIRECTION_BACKWARD, ()) if direction != "both" else None), True
    conditional_directions = {_tagged_direction({_ONEWAY_KEY: value}, VEHICLE_DIRECTION_RULES) for value, _ in rules}
    slots = tuple(slot for _, rule_slots in rules for slot in rule_slots)
    if direction == "both" and len(conditional_directions) == 1 and "both" not in conditional_directions:
        (only,) = conditional_directions
        return OsmRegulation(RegulationKind.ONE_WAY, only == DIRECTION_BACKWARD, slots), False
    if direction != "both" and conditional_directions == {"both"}:
        excepted = _excepting(slots)
        if excepted is not None:
            return OsmRegulation(RegulationKind.ONE_WAY, direction == DIRECTION_BACKWARD, excepted), False
    return (OsmRegulation(RegulationKind.ONE_WAY, direction == DIRECTION_BACKWARD, ()) if direction != "both" else None), True


def way_regulations(tags: Mapping[str, str], physical_direction: str) -> tuple[list[OsmRegulation], int]:
    """道のタグ`tags`（物理の通行方向は`physical_direction`）から作る規制と、読めなかった時間帯つきの値の数。読めない値があっても、時間の
    無いタグで決まる規制（いつでも効く）は作る。"""
    regulations, unreadable = [], 0
    for build in (_closure, lambda t: _one_way(t, physical_direction)):
        regulation, failed = build(tags)
        unreadable += failed
        if regulation is not None:
            regulations.append(regulation)
    return regulations, unreadable


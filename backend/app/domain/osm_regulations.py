"""OSM のタグから、自転車に効く交通規制（`domain/traffic_regulation.py`）を作る判断。ルートと所要時間は、誤りを直す道がある OSM の
規制だけで決める（JARTIC の規制は表に出どころ`jartic`で残し、ルートと所要時間は読まない）。作る規制は次のとおりで、OSM に書く方法の無い規制（歩行者用道路・踏切の車両通行禁止・
徐行場所）は作らない。一時停止の点（`highway=stop`）も規制にしない（停止要因の点として数える）。

- 一方通行: `oneway`（`oneway:bicycle`が自転車について上書きする）と`oneway:conditional`。上下線の片側・ランプ・環状交差点は物理の
  通行方向（`way_directions.direction`）で既に片向きなので作らない。`oneway:bicycle`のある道は、自転車の向きがそれで決まるので、
  車の時間帯（`oneway:conditional`）を読まない。
- 通行止め: `access`・`vehicle`の`no`・`private`（私道も、ルートで案内する場面が無いので通行止めに含める）と、その`:conditional`・
  `bicycle:conditional`。自転車を許す値（`bicycle`の`yes`・`destination`等）はどちらも上書きし、`bicycle=no`は法の決まりの自転車通行禁止が
  読むので作らない。
- 曲がる所の禁止: 曲がりの禁止の関係（`type=restriction`。https://wiki.openstreetmap.org/wiki/Relation:restriction）の`restriction`は
  自転車にも効くと読み（OSM の説明は既定の対象を書かない。日本の指定方向外進行禁止・転回禁止の標識は、補助標識で除かない限り
  軽車両にも効く）、`except`に`bicycle`があれば作らない。乗り物別の鍵は`restriction:vehicle`と`restriction:bicycle`だけを読み
  （狭い対象の鍵が先に効く）、自動車向けだけの関係は作らない。時間は`:conditional`で読み、非推奨の`day_on`・`hour_on`等の関係は作らない。

タグの値は、前後の空白を落とした小文字で受け取る（読む側が道の向きの引き当てと同じ比べ方にそろえて渡す）。

**時間帯つきの値（`<タグ>:conditional`）は、読める書き方だけを条件の組へ読み替え、読めない書き方の規制は作らない**——読めない値を
いつでも効く規制にすると、時間外も塞ぐ（JARTIC の時間帯の欠けと同じ誤り）。書き方は OSM の定め
（https://wiki.openstreetmap.org/wiki/Conditional_restrictions と、時間の条件は
https://wiki.openstreetmap.org/wiki/Key:opening_hours/specification）。営業時間を読むライブラリ（opening-hours-py 等）は時刻ごとに
当たるかを答えるだけで条件の組を返さず、`@`で値と条件をつなぐ外側の書き方も読まないので、組へ読み替える部分をここで持つ。
"""

import calendar
import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass

from app.domain.traffic import (
    BICYCLE_ALLOWED_VALUES, DIRECTION_BACKWARD, DIRECTION_BOTH, DIRECTION_KEYS, ONEWAY_KEYS, tag_direction)
from app.domain.traffic_regulation import DAYS_MAX, HOLIDAY_BIT, MINUTES_PER_DAY, RegulationKind, RegulationSlot, weekday_bits

#: OSM のタグから作る、区間に当たる規制の種類。
OSM_EDGE_REGULATION_KINDS = frozenset({RegulationKind.TRAFFIC_CLOSURE, RegulationKind.ONE_WAY})
#: 通行止めとして読む値。
_CLOSED_VALUES = frozenset({"no", "private"})
#: 自転車に通行を許す値（時間の無い`bicycle`も、時間帯つきの値も同じに読む）。
_OPEN_VALUES = BICYCLE_ALLOWED_VALUES | {"permit", "destination"}
#: 通行止めを読むタグ。後ろのタグほど自転車について先に効く（OSM はより狭い対象のタグが広い対象のタグを上書きする）。
_CLOSURE_KEYS = ("access", "vehicle")
_BICYCLE_KEY = "bicycle"
_CONDITIONAL = ":conditional"

_RESTRICTION_KEY = "restriction"
#: 曲がりの禁止を読む鍵。後ろの鍵ほど自転車について狭い対象で、先に効く（`restriction:<乗り物>`は、その乗り物にだけ効く）。
_RESTRICTION_KEYS = (_RESTRICTION_KEY, _RESTRICTION_KEY + ":vehicle", _RESTRICTION_KEY + ":" + _BICYCLE_KEY)
_EXCEPT_KEY = "except"
#: 時間の古い書き方の鍵（OSM の説明で 2013年から非推奨）。読まない。
_OLD_TIME_KEYS = ("day_on", "day_off", "hour_on", "hour_off")
#: どの出口も禁じない値。
_NO_RESTRICTION = "none"
#: 曲がりの禁止の関係から作る規制の種類。
OSM_TURN_REGULATION_KIND = RegulationKind.TURN_PROHIBITION

#: 曲がりの禁止の関係から規制を作るときに読むタグ。
RESTRICTION_READ_KEYS: tuple[str, ...] = (
    *_RESTRICTION_KEYS, *(key + _CONDITIONAL for key in _RESTRICTION_KEYS), _EXCEPT_KEY, *_OLD_TIME_KEYS)

#: 道から規制を作るときに読むタグ（どれも無い道は規制を持たない）。
READ_KEYS: tuple[str, ...] = (
    *DIRECTION_KEYS, *_CLOSURE_KEYS, _BICYCLE_KEY, *(key + _CONDITIONAL for key in (*ONEWAY_KEYS, *_CLOSURE_KEYS, _BICYCLE_KEY)))

_WEEKDAYS = ("mo", "tu", "we", "th", "fr", "sa", "su")
_MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
_TIME = re.compile(r"^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$")
_DAY = r"(?:(?:mo|tu|we|th|fr|sa|su)(?:-(?:mo|tu|we|th|fr|sa|su))?|ph)"
_DAYS = re.compile(rf"^{_DAY}(?:,{_DAY})*$")
_MONTH_RANGE = re.compile(r"^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(?:-(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))?:?$")

#: 組の並び。
Slots = tuple[RegulationSlot, ...]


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


def _except_fields(slot: RegulationSlot) -> dict[str, int | None]:
    """組`slot`の当たる時間を、ほかの組の除外の欄にしたもの。"""
    return {"except_hours_from": slot.hours_from, "except_hours_to": slot.hours_to, "except_days": slot.days,
            "except_period_from": slot.period_from, "except_period_to": slot.period_to}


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
        excepted = _except_fields(off_slot)
    return tuple(slot for rule in on for slot in rule.slots(**excepted))


def _conditional_rules(value: str) -> list[tuple[str, Slots]] | None:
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
    return rules or None


@dataclass(frozen=True)
class OsmRegulation:
    """OSM のタグから作る、道1本に効く規制。"""

    kind: RegulationKind
    #: 効く向き（区間の形の向きに通るときに効くなら真。`edge_traffic_regulations.forward`）。向きを持たない規制はNone。
    forward: bool | None
    #: 条件の組。空ならいつでも自転車に効く。
    slots: Slots


def _timed(always: bool, texts: list[str] | None, effect: Callable[[str], bool | None]) -> tuple[Slots | None, bool]:
    """時間の無いタグでいつも効くか`always`と、時間帯つきの値`texts`（読まないと決めた値があればNone）から、規制の条件の組（作らなければNone。空ならいつでも効く）と、
    読めない値があったか。`effect`は時間帯つきの値の値が、規制を効かせるか（真）・外すか（偽）・読めないか（None）。

    いつも効く規制は、外す時間を除外の欄に持つ（組1つの除外に収まらなければ、いつでも効く規制にして読めないと数える）。いつもは効かない
    規制は、効かせる時間の組になる。効かせる値と外す値が混ざれば、後の値が前の値の時間を上書きするので組の和では表せず、作らない。"""
    rules: list[tuple[str, Slots]] | None = None if texts is None else []
    for text in texts or ():
        read = _conditional_rules(text)
        rules = None if read is None or rules is None else rules + read
    effects = None if rules is None else [(effect(value), slots) for value, slots in rules]
    if effects is None or any(applies is None for applies, _ in effects):
        return ((), True) if always else (None, True)
    on = tuple(slot for applies, slots in effects if applies for slot in slots)
    off = tuple(slot for applies, slots in effects if not applies for slot in slots)
    if always:
        if not off:
            return (), False
        if len(off) != 1 or off[0].excludes:
            return (), True
        return (RegulationSlot(True, **_except_fields(off[0])),), False
    if not on:
        return None, False
    return (None, True) if off else (on, False)


def _closure(tags: Mapping[str, str]) -> tuple[OsmRegulation | None, bool]:
    """通行止めの規制と、読めない時間帯つきの値があったか。"""
    bicycle = tags.get(_BICYCLE_KEY)
    if bicycle == "no":
        return None, False
    # 自転車について一番狭い対象のタグ（`vehicle`が`access`を上書きする）の値と、それより狭いか同じ対象の一番狭い時間帯つきの値。
    # 自転車を許す`bicycle`は、どちらも上書きする。
    present = [key for key in _CLOSURE_KEYS if key in tags]
    narrower = _CLOSURE_KEYS[_CLOSURE_KEYS.index(present[-1]):] if present else _CLOSURE_KEYS
    conditional = next((key + _CONDITIONAL for key in reversed(narrower) if key + _CONDITIONAL in tags), None)
    bicycle_open = bicycle in _OPEN_VALUES
    texts = [tags[key] for key in ((None if bicycle_open else conditional), _BICYCLE_KEY + _CONDITIONAL)
             if key is not None and key in tags]
    always = bool(present) and tags[present[-1]] in _CLOSED_VALUES and not bicycle_open
    slots, unreadable = _timed(always, texts, lambda value: True if value in _CLOSED_VALUES else False if value in _OPEN_VALUES else None)
    return (None if slots is None else OsmRegulation(RegulationKind.TRAFFIC_CLOSURE, None, slots)), unreadable


def _one_way(tags: Mapping[str, str], physical: str, decided_by: str | None) -> tuple[OsmRegulation | None, bool]:
    """一方通行の規制と、読めない時間帯つきの値があったか。`physical`は物理の通行方向、`decided_by`は道の通行方向を決めたタグ
    （`domain/traffic.py: DIRECTION_RULES`の引き当てで当たったタグ。当たらなければNone）。時間帯つきの値は、値が一方通行の値の
    タグ（`ONEWAY_KEYS`）のうち、決めたタグとそれより自転車について狭い対象のタグから、一番狭いタグのものを読む（`_closure`と同じく、
    狭い対象のタグが広い対象のタグを上書きする）。"""
    if physical != DIRECTION_BOTH:
        return None, False
    tagged = DIRECTION_BOTH if decided_by is None else tag_direction(decided_by, tags[decided_by])
    rank = len(DIRECTION_KEYS) if decided_by is None else DIRECTION_KEYS.index(decided_by)
    timed_key = next((key for key in ONEWAY_KEYS if DIRECTION_KEYS.index(key) <= rank and key + _CONDITIONAL in tags), "")
    texts = [tags[timed_key + _CONDITIONAL]] if timed_key else []
    # 規制の向き。タグで一方通行でなければ、時間帯つきの値の向きがそろうときだけ決まる。
    named = {tag_direction(timed_key, value) for text in texts for value, _ in _conditional_rules(text) or ()} - {DIRECTION_BOTH, None}
    direction = tagged if tagged != DIRECTION_BOTH else next(iter(named)) if len(named) == 1 else None

    def effect(value: str) -> bool | None:
        value_direction = tag_direction(timed_key, value)
        if value_direction is None:
            return None
        return False if value_direction == DIRECTION_BOTH else True if value_direction == direction else None

    slots, unreadable = _timed(tagged != DIRECTION_BOTH, texts, effect)
    return (None if slots is None else OsmRegulation(RegulationKind.ONE_WAY, direction == DIRECTION_BACKWARD, slots)), unreadable


def way_regulations(tags: Mapping[str, str], physical: str, decided_by: str | None) -> tuple[list[OsmRegulation], int]:
    """道のタグ`tags`（`READ_KEYS`の値。物理の通行方向は`physical`、通行方向を決めたタグは`decided_by`）から作る規制と、読めなかった時間帯つきの
    値の数。読めない値があっても、時間の無いタグで決まる規制（いつでも効く）は作る。"""
    built = [_closure(tags), _one_way(tags, physical, decided_by)]
    return [regulation for regulation, _ in built if regulation is not None], sum(unreadable for _, unreadable in built)


@dataclass(frozen=True)
class OsmTurnRestriction:
    """OSM の曲がりの禁止の関係1本から作る、自転車に効く曲がる所の禁止。"""

    #: 真なら、経由の点から出る出口のうち`to`の道へ出るもののほかを全部禁じる（`only_*`）。偽なら`to`の道へ出る出口を禁じる（`no_*`）。
    mandatory: bool
    #: 条件の組。空ならいつでも自転車に効く。
    slots: Slots


def _mandatory(value: str) -> bool | None:
    """曲がりの禁止の値が、ほかの出口を禁じる値（`only_*`）か、その出口を禁じる値（`no_*`）か。どちらでもなければNone。"""
    return True if value.startswith("only_") else False if value.startswith("no_") else None


def turn_restriction(tags: Mapping[str, str]) -> tuple[OsmTurnRestriction | None, bool]:
    """曲がりの禁止の関係のタグ`tags`（`RESTRICTION_READ_KEYS`の値）から作る規制と、読めない値があったか（読み方はモジュールの説明）。"""
    if _BICYCLE_KEY in (value.strip() for value in tags.get(_EXCEPT_KEY, "").split(";")):
        return None, False
    if any(key in tags for key in _OLD_TIME_KEYS):
        return None, True
    present = [key for key in _RESTRICTION_KEYS if key in tags]
    narrower = _RESTRICTION_KEYS[_RESTRICTION_KEYS.index(present[-1]):] if present else _RESTRICTION_KEYS
    conditional = next((key + _CONDITIONAL for key in reversed(narrower) if key + _CONDITIONAL in tags), None)
    texts = [tags[conditional]] if conditional else []
    always = bool(present) and tags[present[-1]] != _NO_RESTRICTION
    values = [tags[present[-1]]] if always else []
    read = [_conditional_rules(text) for text in texts]
    values += [value for rules in read for value, _ in rules or () if value != _NO_RESTRICTION]
    kinds = {_mandatory(value) for value in values}
    if not kinds:
        return None, None in read
    if len(kinds) != 1 or None in kinds:
        return None, True
    mandatory = True in kinds
    slots, unreadable = _timed(always, texts, lambda value: (
        False if value == _NO_RESTRICTION else True if _mandatory(value) is mandatory else None))
    return (None if slots is None else OsmTurnRestriction(mandatory, slots)), unreadable

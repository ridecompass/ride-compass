"""交通規制の1件が、いつ・誰に効くかの判断。

規制は条件の組をいくつか持ち、組ごとに対象の時間・曜日・期間と、除外の時間・曜日・期間と、普通自転車も対象かを持つ。
組を持たない規制は、毎日いつでも全部の車両に効く。組の欄は JARTIC の配布元の説明書（交通規制情報（拡張版_K_2.1）の説明書、
別記2「共通コード表」）の欄に倣う。書式の読み替えは、JARTIC の配布は`infrastructure/jartic_regulation_source.py: jartic_slots`、OSM の
時間帯つきの値は`infrastructure/osm_conditional.py: time_slots`が持ち、読み替えた値から組にする判断は`domain/jartic_acceptance.py`と
`domain/osm_regulations.py`が持つ。

**通る時刻に効くかは、この判断（`active_between`）の1つで決める。**ルート生成はレグの時間帯で、地図は時刻で、この判断を読む。
"""

from collections.abc import Callable, Sequence
from dataclasses import astuple, dataclass, fields
from enum import StrEnum
from datetime import date, datetime, timedelta
from functools import cache
from typing import Any

import holidays
import numpy as np

from app.domain.search_graph import range_members
from app.domain.time_zone import JST, as_jst

MINUTES_PER_DAY = 24 * 60

#: 組の曜日（`RegulationSlot.days`・`except_days`）の印。月曜を0番目のビットとする曜日の7ビットと、休日のビット。曜日のビットの曜日か、
#: 休日のビットがあれば休日（国民の祝日に関する法律の休日: 祝日・振替休日・国民の休日）に当たる。欄が無ければ毎日。
WEEKDAY_BITS = 0b0111_1111
HOLIDAY_BIT = 0b1000_0000
DAYS_MAX = WEEKDAY_BITS | HOLIDAY_BIT


def weekday_bits(*weekdays: int) -> int:
    """曜日（月曜が0）の集まりの印。"""
    return sum(1 << weekday for weekday in set(weekdays))


class RegulationKind(StrEnum):
    """規制の種類。区分の材料を持つ種類（`EDGE_REGULATION_KINDS`）は、その時刻に効いている組から、同じ名前の材料の値を1つ決める。"""

    #: 歩行者用道路（歩行者天国等）。
    PEDESTRIAN_ROAD = "pedestrian_road"
    #: 通行止め（通行禁止・車両通行止め・歩行者等通行止め）。
    TRAFFIC_CLOSURE = "traffic_closure"
    #: 一方通行。走れる向きの逆の向きに通るときにだけ効く。
    ONE_WAY = "one_way"
    #: 指定方向外進行禁止。交差点へ入る区間から、通れる向きでない出る区間へ曲がるときにだけ効く。
    TURN_PROHIBITION = "turn_prohibition"
    #: 踏切道の車両通行禁止。
    RAILWAY_CROSSING_CLOSURE = "railway_crossing_closure"
    #: 徐行しなければならない場所。取り込まないが、道路網の配列が種類を`REGULATION_KINDS`の番号で持つので、並びから外さない。
    SLOW_PLACE = "slow_place"
    #: 一時停止。交差点へ入る区間を、交差点へ向かって通り終えるときにだけ効く。
    STOP = "stop"


#: 道路網の配列の`regulation_kind`の番号の並び。
REGULATION_KINDS: tuple[RegulationKind, ...] = tuple(RegulationKind)

class RegulationPlace(StrEnum):
    """規制が道路網のどこに当たるか（当たりの表`edge_traffic_regulations.place`）。"""

    #: 区間を通る間。
    EDGE = "edge"
    #: 向きのある区間の終わり（その向きに通って、先の交差点へ着くとき）。
    EDGE_END = "edge_end"
    #: 入る区間から出る区間へ曲がるとき。
    TURN = "turn"


class RegulationSource(StrEnum):
    """規制の出どころ（`traffic_regulations.source`）。ルートと所要時間は、誤りを直す道がある OSM の規制だけで決める。"""

    #: 警察の交通規制データベースの写し（JARTIC の配布）。正しさの保証も直す窓口も無いので、ルートと所要時間は読まず、地図の参考の層
    #: （`domain/regulation_reference.py`）だけが読む。
    JARTIC = "jartic"
    #: OSM のタグ。
    OSM = "osm"


class RegulationShape(StrEnum):
    """配布の規制の形（`traffic_regulations.shape`）。"""

    POINT = "point"
    LINE = "line"
    AREA = "area"


#: 区分の材料の値。その時刻に規制が効いている。
BICYCLE_PROHIBITED = "bicycle"


@dataclass(frozen=True)
class RegulationSpec:
    """規制の種類1つの宣言。種類にまつわるほかの並び（向きを持つ種類・材料の語彙・材料・種類の表`traffic_regulation_kinds`の行）はここから導く。"""

    #: 材料の見出し（画面に出す、規制の種類の名前）。
    label: str
    #: 材料の値の名前（値 → 名前）。ルートと所要時間が読む、区間に当たる種類だけが持つ（区間に当たらない種類は探索が読み、
    #: ほかの区間の種類は地図の参考の層だけが読む）。
    values: dict[str, str]
    #: 当たる場所。
    place: RegulationPlace
    #: 区間の片方の向きにだけ効くか。区間の終わり・曲がる所は向きのある区間に当たるので、いつも向きを持つ。
    directed: bool
    #: 取り込んで写す配布の形。ほかの形の規制は取り込まない。
    shapes: frozenset[RegulationShape]

    def __post_init__(self) -> None:
        if self.place is not RegulationPlace.EDGE and not self.directed:
            raise ValueError(f"区間の終わり・曲がる所に当たる規制は向きを持つ: {self.label}")
        if self.values and self.place is not RegulationPlace.EDGE:
            raise ValueError(f"材料の値を持つのは区間に当たる規制だけ: {self.label}")
        if self.directed and RegulationShape.AREA in self.shapes:
            raise ValueError(f"面は向きを持たないので、向きを持つ規制の形にならない: {self.label}")
        if self.place is RegulationPlace.EDGE and self.directed and RegulationShape.POINT in self.shapes:
            # 区間に当たる点は向きを配布に持たない（規制地点が道のどこを指し、どちらの向きに効くかを推すしかない）。推し方は
            # 種類ごとに配布と実物で確かめてから決める。
            raise ValueError(f"区間に当たる向きを持つ点の規制の読み方は決まっていない: {self.label}")


#: 線と面。
_LINE_AREA = frozenset({RegulationShape.LINE, RegulationShape.AREA})
#: 規制の種類の宣言（正本）。
REGULATION_SPECS: dict[RegulationKind, RegulationSpec] = {
    RegulationKind.PEDESTRIAN_ROAD: RegulationSpec("歩行者用道路", {}, RegulationPlace.EDGE, directed=False, shapes=_LINE_AREA),
    RegulationKind.TRAFFIC_CLOSURE: RegulationSpec(
        "通行止め", {BICYCLE_PROHIBITED: "規制中（自転車も通れない）"}, RegulationPlace.EDGE, directed=False, shapes=_LINE_AREA),
    RegulationKind.ONE_WAY: RegulationSpec(
        "一方通行", {BICYCLE_PROHIBITED: "規制中（自転車もこの向きに通れない）"}, RegulationPlace.EDGE, directed=True,
        shapes=frozenset({RegulationShape.LINE})),
    RegulationKind.RAILWAY_CROSSING_CLOSURE: RegulationSpec(
        "踏切の車両通行禁止", {}, RegulationPlace.EDGE, directed=False, shapes=frozenset({RegulationShape.POINT, *_LINE_AREA})),
    RegulationKind.SLOW_PLACE: RegulationSpec("徐行場所", {}, RegulationPlace.EDGE, directed=False, shapes=_LINE_AREA),
    RegulationKind.TURN_PROHIBITION: RegulationSpec(
        "指定方向外進行禁止", {}, RegulationPlace.TURN, directed=True, shapes=frozenset({RegulationShape.POINT})),
    RegulationKind.STOP: RegulationSpec(
        "一時停止", {}, RegulationPlace.EDGE_END, directed=True, shapes=frozenset({RegulationShape.POINT})),
}
#: 区間に当たり、区分の材料を持つ種類（ルートと所要時間が読む）。
EDGE_REGULATION_KINDS: tuple[RegulationKind, ...] = tuple(kind for kind, spec in REGULATION_SPECS.items() if spec.values)
#: 区間に当たる種類のうち、区間の片方の向きにだけ効く種類。ほかの区間の種類は両向きに効く。
DIRECTED_REGULATION_KINDS: frozenset[RegulationKind] = frozenset(
    kind for kind in EDGE_REGULATION_KINDS if REGULATION_SPECS[kind].directed)
#: 道路網の配列が持つ、種類ごとの材料の語彙（0は値なし）。
REGULATION_VOCABS: dict[RegulationKind, tuple[str | None, ...]] = {
    kind: (None, *REGULATION_SPECS[kind].values) for kind in EDGE_REGULATION_KINDS}

#: 組の値の欄の無いことを、数の配列で表す値（道路網の配列の`regulation_slot_values`）。
_NONE = -1


@dataclass(frozen=True)
class RegulationSlot:
    """規制の条件の組1つ。時間は0:00からの分（始まりは0〜1439、終わりは1〜1440で、始まりより前なら日をまたぐ）、期間は月日の
    数（MMDD。毎年くり返し、両端を含み、終わりが始まりより前なら年をまたぐ）、曜日は曜日の印（`WEEKDAY_BITS`・`HOLIDAY_BIT`）。欄が無ければ
    None。除外は、除外の欄のどれかがあれば効く。"""

    applies_to_bicycles: bool
    hours_from: int | None = None
    hours_to: int | None = None
    days: int | None = None
    period_from: int | None = None
    period_to: int | None = None
    except_hours_from: int | None = None
    except_hours_to: int | None = None
    except_days: int | None = None
    except_period_from: int | None = None
    except_period_to: int | None = None

    @property
    def excludes(self) -> bool:
        """除外が効くか（除外の欄のどれかがある）。"""
        return any(v is not None for v in (self.except_hours_from, self.except_days, self.except_period_from))

    @property
    def time_invariant(self) -> bool:
        """時刻で変わらない組か: 時間が無いか終日で、曜日が無いか毎日の曜日を全部持ち、期間・除外を持たない。"""
        return (self.hours_from in (None, 0) and self.hours_to in (None, MINUTES_PER_DAY)
                and (self.days is None or self.days & WEEKDAY_BITS == WEEKDAY_BITS) and self.period_from is None
                and not self.excludes)

    def as_values(self) -> tuple[int, ...]:
        """道路網の配列の1行（`SLOT_FIELDS`の並び。真偽は0/1、欄の無いものは-1）。"""
        return tuple(_NONE if value is None else int(value) for value in astuple(self))

    @classmethod
    def from_values(cls, values: Sequence[int]) -> "RegulationSlot":
        """`as_values`の逆。"""
        bicycle, *rest = (int(v) for v in values)
        return cls(bool(bicycle), *(None if v == _NONE else v for v in rest))


def except_fields(slot: RegulationSlot) -> dict[str, Any]:
    """組`slot`の当たる時間を、ほかの組の除外の欄にしたもの。"""
    return {"except_hours_from": slot.hours_from, "except_hours_to": slot.hours_to, "except_days": slot.days,
            "except_period_from": slot.period_from, "except_period_to": slot.period_to}


def excepts_bicycles(slots: Sequence[RegulationSlot]) -> bool:
    """条件の組`slots`の規制が、いつでも普通自転車を対象にしないか。組を持たない規制は全部の車両に効くので、除かない。
    組の一部だけが自転車も対象なら、その組の時刻に限らず除かないとみなす（時刻で変わる値を持てない読み手のため、規制が効く側に倒す）。"""
    return bool(slots) and not any(slot.applies_to_bicycles for slot in slots)


#: 組の欄の並び（道路網の配列の`regulation_slot_values`の列）。
SLOT_FIELDS: tuple[str, ...] = tuple(field.name for field in fields(RegulationSlot))


@cache
def _holidays(year: int) -> frozenset[date]:
    return frozenset(holidays.country_holidays("JP", years=year))


def _day_matches(days: int | None, day: date) -> bool:
    if days is None:
        return True
    return bool(days & (1 << day.weekday())) or bool(days & HOLIDAY_BIT and day in _holidays(day.year))


def _in_period(start: int | None, end: int | None, day: date) -> bool:
    if start is None or end is None:
        return True
    month_day = day.month * 100 + day.day
    return start <= month_day <= end if start <= end else (month_day >= start or month_day <= end)


def _windows(hours: tuple[int | None, int | None], days: int | None, period: tuple[int | None, int | None],
             first: date, last: date) -> list[tuple[datetime, datetime]]:
    """`first`〜`last`の日に始まる、条件が当たる時間（日をまたぐ時間の曜日と期間は、始まる日で決める）。"""
    start, end = hours[0] or 0, hours[1] or MINUTES_PER_DAY
    if end <= start:
        end += MINUTES_PER_DAY
    found = []
    day = first
    while day <= last:
        if _day_matches(days, day) and _in_period(*period, day):
            midnight = datetime(day.year, day.month, day.day, tzinfo=JST)
            found.append((midnight + timedelta(minutes=start), midnight + timedelta(minutes=end)))
        day += timedelta(days=1)
    return found


def active_between(slot: RegulationSlot, start: datetime, end: datetime) -> bool:
    """組が`start`〜`end`（両端を含む。時刻帯の無い時刻はJSTの時刻として読む）のどこかで効くか。"""
    if slot.time_invariant:
        return True
    start, end = as_jst(start), as_jst(end)
    return any(window_start <= end and start < window_end for window_start, window_end in _active_windows(slot, start, end))


def _active_windows(slot: RegulationSlot, start: datetime, end: datetime) -> list[tuple[datetime, datetime]]:
    """組が効く時間のうち、`start`〜`end`に掛かりうるもの。"""
    # 前の日に始まって日をまたぐ時間も見る。
    first, last = start.date() - timedelta(days=1), end.date()
    windows = _windows((slot.hours_from, slot.hours_to), slot.days, (slot.period_from, slot.period_to), first, last)
    if slot.excludes:
        for cut_start, cut_end in _windows((slot.except_hours_from, slot.except_hours_to), slot.except_days,
                                           (slot.except_period_from, slot.except_period_to), first, last):
            windows = [piece for left, right in windows
                       for piece in ((left, min(right, cut_start)), (max(left, cut_end), right)) if piece[0] < piece[1]]
    return windows


def change_minutes(slots: Sequence[RegulationSlot]) -> list[int]:
    """組`slots`の効き方が変わりうる、0:00からの分（昇順）。効き方が変わるのは、組の時間の欄の両端と0:00（曜日・期間の変わり目）だけ。"""
    return sorted({0, *(minute for slot in slots for minute in (slot.hours_from, slot.hours_to, slot.except_hours_from,
                                                                slot.except_hours_to)
                        if minute is not None and minute < MINUTES_PER_DAY)})


def _judge_slots(slot_values: np.ndarray, judge: Callable[[RegulationSlot], bool]) -> np.ndarray:
    """組の行（`SLOT_FIELDS`の並びの2次元の配列）ごとの`judge`。同じ条件の組は1回だけ判断する（規制の多くは、同じ時間・曜日の
    組を持つ）。"""
    values = np.asarray(slot_values, dtype=np.int16).reshape(-1, len(SLOT_FIELDS))
    unique, inverse = np.unique(values, axis=0, return_inverse=True)
    return np.array([judge(RegulationSlot.from_values(row)) for row in unique], dtype=bool)[inverse.reshape(-1)]


def active_slots(slot_values: np.ndarray, start: datetime, end: datetime) -> np.ndarray:
    """組の行ごとに、`start`〜`end`のどこかで効くか。"""
    return _judge_slots(slot_values, lambda slot: active_between(slot, start, end))


def active_slots_during(slot_values: np.ndarray, start: datetime, begin_hours: np.ndarray, end_hours: np.ndarray, *, throughout: bool) -> np.ndarray:
    """組の行ごとに、`start`から`begin_hours`〜`end_hours`時間後（行ごと。両端を含む）の、どこかで（`throughout`なら、その間ずっと）効くか。"""
    values = np.asarray(slot_values, dtype=np.int16).reshape(-1, len(SLOT_FIELDS))
    active = np.zeros(len(values), dtype=bool)
    if not len(values):
        return active
    unique, inverse = np.unique(values, axis=0, return_inverse=True)
    by_slot = np.split(np.argsort(inverse.reshape(-1), kind="stable"), np.cumsum(np.bincount(inverse.reshape(-1)))[:-1])
    for row, picked in zip(unique, by_slot, strict=True):
        slot = RegulationSlot.from_values(row)
        if slot.time_invariant:
            active[picked] = True
            continue
        begins, ends = begin_hours[picked], end_hours[picked]
        for opens, closes in active_hours(slot, start, float(begins.min()), float(ends.max())):
            active[picked] |= (opens <= begins) & (ends < closes) if throughout else (opens <= ends) & (begins < closes)
    return active


def active_hours(slot: RegulationSlot, start: datetime, begin: float, end: float) -> list[tuple[float, float]]:
    """組が効く時間のうち、`start`から`begin`〜`end`時間後に掛かりうるものの、始まりと終わり（`start`からの時間）。"""
    start = as_jst(start)
    return [((opens - start).total_seconds() / 3600, (closes - start).total_seconds() / 3600)
            for opens, closes in _active_windows(slot, start + timedelta(hours=begin), start + timedelta(hours=end))]


def invariant_slots(slot_values: np.ndarray) -> np.ndarray:
    """組の行ごとに、時刻で変わらない組か（`RegulationSlot.time_invariant`）。"""
    return _judge_slots(slot_values, lambda slot: slot.time_invariant)


def regulation_reach(regulation_slot_count: np.ndarray, slot_active: np.ndarray, *, slotless_active: bool) -> np.ndarray:
    """規制ごとに、組のどれかが効いているか（`slot_active`。組の行ごと）。組を持たない規制（いつでも効く）は、`slotless_active`なら
    効いていると数える。ルートと所要時間は自転車に効く規制だけを読むので、組の`applies_to_bicycles`を見ない。"""
    slot_count = np.asarray(regulation_slot_count, dtype=np.int64)
    regulation_active = np.zeros(len(slot_count), dtype=bool)
    np.logical_or.at(regulation_active, np.repeat(np.arange(len(slot_count)), slot_count), np.asarray(slot_active, dtype=bool))
    if slotless_active:
        regulation_active |= slot_count == 0
    return regulation_active


def regulation_codes(
    rows: np.ndarray, edge_regulation_start: np.ndarray, edge_regulation_count: np.ndarray, edge_regulations: np.ndarray,
    regulation_kind: np.ndarray, regulation_slot_count: np.ndarray, slot_active: np.ndarray, slotless_active: bool,
) -> dict[RegulationKind, np.ndarray]:
    """区間の行`rows`ごとの、区間に当たる規制の種類ごとの材料の番号（`REGULATION_VOCABS`）。組の効き方の読み方は
    `regulation_reach`。並びは道路網の配列の規制の欄（`domain/road_network.py: RoadNetwork`の`edge_regulation_*`・`regulation_*`）。"""
    regulation_active = regulation_reach(regulation_slot_count, slot_active, slotless_active=slotless_active)
    rows = np.asarray(rows, dtype=np.int64)
    count = np.asarray(edge_regulation_count, dtype=np.int64)[rows]
    first = np.asarray(edge_regulation_start, dtype=np.int64)[rows]
    owner, hits = range_members(first, count)
    regulation = np.asarray(edge_regulations, dtype=np.int64)[hits]
    return codes_of_hits(len(rows), owner, np.asarray(regulation_kind, dtype=np.int64)[regulation], regulation_active[regulation])


def codes_of_hits(row_count: int, owner: np.ndarray, kind_of_hit: np.ndarray, hit_active: np.ndarray) -> dict[RegulationKind, np.ndarray]:
    """規制の当たりごとの、当たった区間`owner`・種類・効いているかから、区間ごとの規制の種類の材料の番号（`REGULATION_VOCABS`）。"""
    codes = {}
    for kind in EDGE_REGULATION_KINDS:
        of_kind = kind_of_hit == REGULATION_KINDS.index(kind)
        row_active = np.zeros(row_count, dtype=bool)
        np.logical_or.at(row_active, owner[of_kind], hit_active[of_kind])
        codes[kind] = np.where(row_active, REGULATION_VOCABS[kind].index(BICYCLE_PROHIBITED), 0).astype(np.int16)
    return codes

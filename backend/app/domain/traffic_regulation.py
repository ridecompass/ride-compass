"""交通規制の1件が、いつ・誰に効くかの判断。

規制は条件の組をいくつか持ち、組ごとに対象の時間・曜日・期間と、除外の時間・曜日・期間と、普通自転車も対象かを持つ。
組を持たない規制は、毎日いつでも全部の車両に効く。読み方は配布元の説明書（交通規制情報（拡張版_K_2.1）の説明書、別記2
「共通コード表」）に従う。配布のコードの読み替えは`infrastructure/source_models.py: regulation_slots`が持ち、ここへは
読み替えた値で届く。

**通る時刻に効くかは、この判断（`active_between`）の1つで決める。**ルート生成はレグの時間帯で、地図は時刻で、この判断を読む。
"""

from collections.abc import Callable, Sequence
from dataclasses import astuple, dataclass, fields
from enum import StrEnum
from datetime import date, datetime, timedelta
from functools import cache
from typing import Literal, get_args

import holidays
import numpy as np

from app.domain.search_graph import range_positions
from app.domain.time_zone import JST, as_jst

MINUTES_PER_DAY = 24 * 60

#: 規制曜日コードの「その他（規制内容を参照）」。曜日の条件を読めないので、対象の曜日なら毎日効くとみなし、除外の曜日なら除外は
#: 無いものとみなす（どちらも規制が効く側に倒す）。
OTHER_DAYS = 99
#: 規制曜日コード → (効く曜日（月曜が0）, 休日にも効くか)。休日は国民の祝日に関する法律の休日（祝日・振替休日・国民の休日）。
_DAY_CODES: dict[int, tuple[frozenset[int], bool]] = {
    1: (frozenset({5, 6}), False),  # 土曜・日曜
    2: (frozenset({5, 6}), True),  # 土曜・日曜・休日
    3: (frozenset({6}), True),  # 日曜・休日
    4: (frozenset({5}), False),  # 土曜日
    5: (frozenset({6}), False),  # 日曜日
    6: (frozenset(), True),  # 休日
}
DAY_CODES: frozenset[int] = frozenset({*_DAY_CODES, OTHER_DAYS})

class RegulationKind(StrEnum):
    """規制の種類。種類ごとに、その時刻に効いている組から、同じ名前の区分の材料の値を1つ決める。"""

    #: 歩行者用道路（歩行者天国等）。自転車も対象の組が効けば自転車も禁止、自転車は除外の組だけが効けば自転車は除外。
    PEDESTRIAN_ROAD = "pedestrian_road"
    #: 通行止め（通行禁止・車両通行止め・歩行者等通行止め）。自転車も対象の組が効けば自転車も禁止。自転車を除く組は自転車に関わらない。
    TRAFFIC_CLOSURE = "traffic_closure"
    #: 一方通行。走れる向きの逆の向きに通るときにだけ効く。自転車も対象の組が効けばその向きは自転車も禁止。自転車を除く組は
    #: 自転車に関わらない。
    ONE_WAY = "one_way"
    #: 指定方向外進行禁止。交差点へ入る区間から、通れる向きでない出る区間へ曲がるときにだけ効く。自転車も対象の組が効けば、
    #: その曲がりは自転車も禁止。自転車を除く組は自転車に関わらない。
    TURN_PROHIBITION = "turn_prohibition"
    #: 踏切道の車両通行禁止。自転車も対象の組が効けば自転車も禁止。
    RAILWAY_CROSSING_CLOSURE = "railway_crossing_closure"
    #: 徐行しなければならない場所。自転車も対象の組が効けば自転車も徐行する。
    SLOW_PLACE = "slow_place"
    #: 一時停止。交差点へ入る区間を、交差点へ向かって通り終えるときにだけ効く。自転車も対象の組が効けば自転車も止まる。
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


class RegulationShape(StrEnum):
    """配布の規制の形（`traffic_regulations.shape`）。"""

    POINT = "point"
    LINE = "line"
    AREA = "area"


#: 規制の種類の道路タブの行で選べる段（`domain/road_avoidance.py: AvoidanceLevel`のうち、好む側を除いた段）。規制のある道を好んで
#: 通る理由は無いので、好む側の段は出さない。
RegulationLevel = Literal["pass", "slight_avoid", "avoid", "exclude"]
REGULATION_LEVELS: tuple[RegulationLevel, ...] = get_args(RegulationLevel)


#: 区分の材料の値。その時刻に効いている規制が普通自転車も対象か。
BICYCLE_PROHIBITED = "bicycle"
BICYCLE_EXCEPTED = "not_bicycle"


@dataclass(frozen=True)
class RegulationSpec:
    """規制の種類1つの宣言。種類にまつわるほかの並び（向きを持つ種類・材料の語彙・材料・種類の表`traffic_regulation_kinds`の行）はここから導く。"""

    #: 材料の見出し（画面に出す、規制の種類の名前）。
    label: str
    #: 材料の値の名前（値 → 名前）。材料を持つのは区間に当たる種類だけで、ほかの種類は探索だけが読む。
    values: dict[str, str]
    #: 当たる場所。
    place: RegulationPlace
    #: 区間の片方の向きにだけ効くか。区間の終わり・曲がる所は向きのある区間に当たるので、いつも向きを持つ。
    directed: bool
    #: 取り込んで写す配布の形。ほかの形の規制は取り込まない。
    shapes: frozenset[RegulationShape]
    #: 当たりを数える止まる出来事の停止要因（`domain/stop_events.py: STOP_EVENT_KINDS`の名前）。区間の終わりに当たる種類だけが持ち、
    #: その停止要因は道の点ではなく、この種類の当たりで数える。
    stop_event: str | None = None
    #: 道路タブの行の既定の段。Noneは行にしない種類（止まる回数や徐行として、所要時間と徐行の行の側で数える）。値は配布の精度で決め、
    #: 精度の確かな種類は「通らない」、低い種類は「通る」にする（根拠の精度は docs/architecture/data-sources.md「規制の種類ごとの精度と既定」）。
    default_level: RegulationLevel | None = None
    #: 地図の法の決まりの層に、最初から出すか（利用者は凡例で切り替える）。既定の段と同じ精度で決める。
    initially_shown: bool = True

    def __post_init__(self) -> None:
        if self.place is not RegulationPlace.EDGE and not self.directed:
            raise ValueError(f"区間の終わり・曲がる所に当たる規制は向きを持つ: {self.label}")
        if bool(self.values) != (self.place is RegulationPlace.EDGE):
            raise ValueError(f"材料の値を持つのは区間に当たる規制だけ: {self.label}")
        if (self.stop_event is not None) != (self.place is RegulationPlace.EDGE_END):
            raise ValueError(f"止まる出来事として数えるのは区間の終わりに当たる規制だけで、区間の終わりの規制は必ず数える: {self.label}")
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
    RegulationKind.PEDESTRIAN_ROAD: RegulationSpec(
        "歩行者用道路",
        {BICYCLE_PROHIBITED: "規制中（自転車も通れない）", BICYCLE_EXCEPTED: "規制中（自転車は徐行で通れる）"},
        RegulationPlace.EDGE, directed=False, shapes=_LINE_AREA, default_level="exclude"),
    RegulationKind.TRAFFIC_CLOSURE: RegulationSpec(
        "通行止め", {BICYCLE_PROHIBITED: "規制中（自転車も通れない）"}, RegulationPlace.EDGE, directed=False, shapes=_LINE_AREA,
        default_level="exclude"),
    RegulationKind.ONE_WAY: RegulationSpec(
        "一方通行", {BICYCLE_PROHIBITED: "規制中（自転車もこの向きに通れない）"}, RegulationPlace.EDGE, directed=True,
        shapes=frozenset({RegulationShape.LINE}), default_level="exclude"),
    RegulationKind.RAILWAY_CROSSING_CLOSURE: RegulationSpec(
        "踏切の車両通行禁止", {BICYCLE_PROHIBITED: "規制中（自転車も通れない）"}, RegulationPlace.EDGE, directed=False,
        shapes=frozenset({RegulationShape.POINT, *_LINE_AREA}), default_level="exclude"),
    RegulationKind.SLOW_PLACE: RegulationSpec(
        "徐行場所", {BICYCLE_PROHIBITED: "規制中（自転車も徐行する）"}, RegulationPlace.EDGE, directed=False, shapes=_LINE_AREA),
    RegulationKind.TURN_PROHIBITION: RegulationSpec(
        "指定方向外進行禁止", {}, RegulationPlace.TURN, directed=True, shapes=frozenset({RegulationShape.POINT}),
        default_level="pass", initially_shown=False),
    RegulationKind.STOP: RegulationSpec(
        "一時停止", {}, RegulationPlace.EDGE_END, directed=True, shapes=frozenset({RegulationShape.POINT}), stop_event="stop"),
}
#: 区間に当たり、区分の材料を持つ種類。
EDGE_REGULATION_KINDS: tuple[RegulationKind, ...] = tuple(
    kind for kind, spec in REGULATION_SPECS.items() if spec.place is RegulationPlace.EDGE)
#: 区間に当たる種類のうち、区間の片方の向きにだけ効く種類。ほかの区間の種類は両向きに効く。
DIRECTED_REGULATION_KINDS: frozenset[RegulationKind] = frozenset(
    kind for kind in EDGE_REGULATION_KINDS if REGULATION_SPECS[kind].directed)
#: 曲がる所に当たる種類。区間の材料を持たず、探索がその曲がりを通らない。
TURN_REGULATION_KINDS: tuple[RegulationKind, ...] = tuple(
    kind for kind, spec in REGULATION_SPECS.items() if spec.place is RegulationPlace.TURN)
#: 区間の終わりに当たる種類 → 当たりを数える止まる出来事の停止要因。
END_REGULATION_STOPS: dict[RegulationKind, str] = {
    kind: spec.stop_event for kind, spec in REGULATION_SPECS.items() if spec.stop_event is not None}
#: 道路網の配列が持つ、種類ごとの材料の語彙（0は値なし）。
REGULATION_VOCABS: dict[RegulationKind, tuple[str | None, ...]] = {
    kind: (None, *REGULATION_SPECS[kind].values) for kind in EDGE_REGULATION_KINDS}

class MatchingMeasure(StrEnum):
    """照合の履歴で、種類ごとに数える物（`regulation_matching_counts.measure`）。"""

    #: 向きを持つ規制を写した、物理で両方向の道のうち OSM が一方通行と書く道で、走れる向きが OSM と同じ規制と道の組の数。
    OSM_SAME_WAYS = "osm_same_ways"
    #: 同じく、走れる向きが OSM と逆の規制と道の組の数。
    OSM_OPPOSITE_WAYS = "osm_opposite_ways"
    #: 交差点の手前の点の規制（区間の終わり・曲がる所）のうち、照合の半径の中に区間が無いか、一番近い道が道路網の外の道のため写さなかった数。
    NO_EDGE = "no_edge"
    #: 同じく、規制地点の近くに分かれ道が無く写さなかった数。
    NO_JUNCTION = "no_junction"
    #: 同じく、近くの分かれ道のどれも、規制地点が交差点へ向かって走れる腕の道の上に無いか、規制地点が分かれ道に重なり、進入方向の点が
    #: 交差点へ向かって走れる腕の道の上に無い（曲がる所の規制は入る腕が1つに決まらない場合も）ため、守る交差点が決まらず写さなかった数。
    NO_APPROACH = "no_approach"
    #: 曲がる所の規制のうち、指定する方向の点のどれかが守る交差点のどの腕の道の上にも無い（入る腕の道の上でも規制地点の後ろにある）ため
    #: 写さなかった数（違う交差点の点のおそれ）。
    EXITS_OFF_ARMS = "exits_off_arms"
    #: 同じく、指定する方向の点が直進を表すのに直進の腕が無いか、交差点から出られる通れる出る区間が1つも無いため写さなかった数。
    NO_ALLOWED_EXIT = "no_allowed_exit"
    #: 同じく、通れる向きが入る区間のほかの、出る向きに走れる出る区間の全部に当たり、禁止する曲がりが無いため写さなかった数。
    NO_PROHIBITED_EXIT = "no_prohibited_exit"


#: 組の値の欄の無いことを、数の配列で表す値（道路網の配列の`regulation_slot_values`）。
_NONE = -1


@dataclass(frozen=True)
class RegulationSlot:
    """規制の条件の組1つ。時間は0:00からの分（始まりは0〜1439、終わりは1〜1440で、始まりより前なら日をまたぐ）、期間は月日の
    数（MMDD。毎年くり返し、両端を含み、終わりが始まりより前なら年をまたぐ）、曜日は規制曜日コード。欄が無ければNone。"""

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
        """除外が効くか（除外の欄のどれかがあり、除外の曜日が「その他」でない）。"""
        has_any = any(v is not None for v in (self.except_hours_from, self.except_days, self.except_period_from))
        return has_any and self.except_days != OTHER_DAYS

    @property
    def time_invariant(self) -> bool:
        """時刻で変わらない組か: 時間が無いか終日で、曜日（「その他」は毎日）・期間・効く除外を持たない。"""
        return (self.hours_from in (None, 0) and self.hours_to in (None, MINUTES_PER_DAY)
                and self.days in (None, OTHER_DAYS) and self.period_from is None and not self.excludes)

    def as_values(self) -> tuple[int, ...]:
        """道路網の配列の1行（`SLOT_FIELDS`の並び。真偽は0/1、欄の無いものは-1）。"""
        return tuple(_NONE if value is None else int(value) for value in astuple(self))

    @classmethod
    def from_values(cls, values: Sequence[int]) -> "RegulationSlot":
        """`as_values`の逆。"""
        bicycle, *rest = (int(v) for v in values)
        return cls(bool(bicycle), *(None if v == _NONE else v for v in rest))


def excepts_bicycles(slots: Sequence[RegulationSlot]) -> bool:
    """条件の組`slots`の規制が、いつでも普通自転車を対象にしないか。組を持たない規制は全部の車両に効くので、除かない。
    組の一部だけが自転車も対象なら、その組の時刻に限らず除かないとみなす（時刻で変わる値を持てない読み手のため、規制が効く側に倒す）。"""
    return bool(slots) and not any(slot.applies_to_bicycles for slot in slots)


#: 組の欄の並び（道路網の配列の`regulation_slot_values`の列）。
SLOT_FIELDS: tuple[str, ...] = tuple(field.name for field in fields(RegulationSlot))


@cache
def _holidays(year: int) -> frozenset[date]:
    return frozenset(holidays.country_holidays("JP", years=year))


def _day_matches(code: int | None, day: date) -> bool:
    if code is None or code == OTHER_DAYS:
        return True
    weekdays, on_holidays = _DAY_CODES[code]
    return day.weekday() in weekdays or (on_holidays and day in _holidays(day.year))


def _in_period(start: int | None, end: int | None, day: date) -> bool:
    if start is None or end is None:
        return True
    month_day = day.month * 100 + day.day
    return start <= month_day <= end if start <= end else (month_day >= start or month_day <= end)


def _windows(hours: tuple[int | None, int | None], days: int | None, period: tuple[int | None, int | None],
             first: date, last: date) -> list[tuple[datetime, datetime]]:
    """`first`〜`last`の日に始まる、条件が当たる時間（日をまたぐ時間の曜日と期間は、始まる日で決める）。"""
    start = hours[0] if hours[0] is not None else 0
    end = hours[1] if hours[1] is not None else MINUTES_PER_DAY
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


def _subtract(windows: list[tuple[datetime, datetime]], removed: list[tuple[datetime, datetime]]) -> list[tuple[datetime, datetime]]:
    for cut_start, cut_end in removed:
        windows = [piece for start, end in windows
                   for piece in ((start, min(end, cut_start)), (max(start, cut_end), end)) if piece[0] < piece[1]]
    return windows


def active_between(slot: RegulationSlot, start: datetime, end: datetime) -> bool:
    """組が`start`〜`end`（両端を含む。時刻帯の無い時刻はJSTの時刻として読む）のどこかで効くか。"""
    if slot.time_invariant:
        return True
    start, end = as_jst(start), as_jst(end)
    # 前の日に始まって日をまたぐ時間も見る。
    first, last = start.date() - timedelta(days=1), end.date()
    windows = _windows((slot.hours_from, slot.hours_to), slot.days, (slot.period_from, slot.period_to), first, last)
    if slot.excludes:
        windows = _subtract(windows, _windows((slot.except_hours_from, slot.except_hours_to), slot.except_days,
                                              (slot.except_period_from, slot.except_period_to), first, last))
    return any(window_start <= end and start < window_end for window_start, window_end in windows)


def change_minutes(slots: Sequence[RegulationSlot]) -> list[int]:
    """組`slots`の効き方が変わりうる、0:00からの分（昇順）。効き方が変わるのは、組の時間の欄の両端と0:00（曜日・期間の変わり目）だけ。"""
    return sorted({0, *(minute for slot in slots for minute in (slot.hours_from, slot.hours_to, slot.except_hours_from,
                                                                slot.except_hours_to)
                        if minute is not None and minute < MINUTES_PER_DAY)})


#: 規制の組が同じ時刻にどちらも効くかを調べ始める日。調べる日を作り直しの日によらず決める（休日は年ごとに違うので、年に1度の
#: 決まりを持つ組は、この日から1年の休日で調べる）。
_TOGETHER_FROM = date(2026, 1, 1)


def _yearly(slot: RegulationSlot) -> bool:
    """組の効き方が、曜日だけでなく期間か休日でも変わるか（変わらなければ1週で一巡する）。"""
    return (slot.period_from is not None or slot.except_period_from is not None
            or any(code in _DAY_CODES and _DAY_CODES[code][1] for code in (slot.days, slot.except_days)))


@cache
def bicycles_together(first: tuple[RegulationSlot, ...], second: tuple[RegulationSlot, ...]) -> bool:
    """条件の組`first`・`second`の2つの規制が、どこかの同じ時刻にどちらも普通自転車に効くか。組の効き方が一巡する日数
    （1週か、期間か休日で変わる組があれば1年）を`_TOGETHER_FROM`から、効き方が変わりうる時刻（`change_minutes`）ごとに調べる。"""
    slots = (*first, *second)
    days = 366 if any(_yearly(slot) for slot in slots) else 7
    values = np.array([slot.as_values() for slot in slots], dtype=np.int16).reshape(-1, len(SLOT_FIELDS))
    slot_count = np.array([len(first), len(second)])
    minutes = change_minutes(slots)
    for offset in range(days):
        day = _TOGETHER_FROM + timedelta(days=offset)
        midnight = datetime(day.year, day.month, day.day, tzinfo=JST)
        for moment in (midnight + timedelta(minutes=minute) for minute in minutes):
            bicycle, _ = regulation_reach(slot_count, values, active_slots(values, moment, moment), slotless_active=True)
            if bicycle.all():
                return True
    return False


def _judge_slots(slot_values: np.ndarray, judge: Callable[[RegulationSlot], bool]) -> np.ndarray:
    """組の行（`SLOT_FIELDS`の並びの2次元の配列）ごとの`judge`。同じ条件の組は1回だけ判断する（規制の多くは、同じ時間・曜日の
    組を持つ）。"""
    values = np.asarray(slot_values, dtype=np.int16).reshape(-1, len(SLOT_FIELDS))
    if not len(values):
        return np.zeros(0, dtype=bool)
    unique, inverse = np.unique(values, axis=0, return_inverse=True)
    return np.array([judge(RegulationSlot.from_values(row)) for row in unique], dtype=bool)[inverse.reshape(-1)]


def active_slots(slot_values: np.ndarray, start: datetime, end: datetime) -> np.ndarray:
    """組の行ごとに、`start`〜`end`のどこかで効くか。"""
    return _judge_slots(slot_values, lambda slot: active_between(slot, start, end))


def invariant_slots(slot_values: np.ndarray) -> np.ndarray:
    """組の行ごとに、時刻で変わらない組か（`RegulationSlot.time_invariant`）。"""
    return _judge_slots(slot_values, lambda slot: slot.time_invariant)


def regulation_reach(regulation_slot_count: np.ndarray, regulation_slot_values: np.ndarray, slot_active: np.ndarray, *,
                     slotless_active: bool) -> tuple[np.ndarray, np.ndarray]:
    """規制ごとに、効いている組（`slot_active`。組の行ごと）に普通自転車も対象の組があるか・自転車を除く組があるか。組を
    持たない規制（いつでも全部の車両に効く）は、`slotless_active`なら自転車も対象に数える。"""
    slot_count = np.asarray(regulation_slot_count, dtype=np.int64)
    slot_regulation = np.repeat(np.arange(len(slot_count)), slot_count)
    bicycle = np.asarray(regulation_slot_values, dtype=np.int16).reshape(-1, len(SLOT_FIELDS))[:, 0] == 1
    active = np.asarray(slot_active, dtype=bool)
    regulation_bicycle = np.zeros(len(slot_count), dtype=bool)
    regulation_excepted = np.zeros(len(slot_count), dtype=bool)
    np.logical_or.at(regulation_bicycle, slot_regulation, active & bicycle)
    np.logical_or.at(regulation_excepted, slot_regulation, active & ~bicycle)
    if slotless_active:
        regulation_bicycle |= slot_count == 0
    return regulation_bicycle, regulation_excepted


def regulation_codes(
    rows: np.ndarray, edge_regulation_start: np.ndarray, edge_regulation_count: np.ndarray, edge_regulations: np.ndarray,
    regulation_kind: np.ndarray, regulation_slot_count: np.ndarray, regulation_slot_values: np.ndarray,
    slot_active: np.ndarray, slotless_active: bool,
) -> dict[RegulationKind, np.ndarray]:
    """区間の行`rows`ごとの、区間に当たる規制の種類ごとの材料の番号（`REGULATION_VOCABS`）。組の効き方の読み方は
    `regulation_reach`。同じ種類で自転車も対象の組と除外の組が両方効く区間は、自転車も禁止にする（規制が効く側に倒す）。並びは道路網の配列の
    規制の欄（`domain/road_network.py: RoadNetwork`の`edge_regulation_*`・`regulation_*`）。"""
    regulation_bicycle, regulation_excepted = regulation_reach(regulation_slot_count, regulation_slot_values, slot_active,
                                                               slotless_active=slotless_active)
    rows = np.asarray(rows, dtype=np.int64)
    count = np.asarray(edge_regulation_count, dtype=np.int64)[rows]
    first = np.asarray(edge_regulation_start, dtype=np.int64)[rows]
    owner = np.repeat(np.arange(len(rows)), count)
    regulation = np.asarray(edge_regulations, dtype=np.int64)[range_positions(first, count)]
    kind_of_hit = np.asarray(regulation_kind, dtype=np.int64)[regulation]
    codes = {}
    for kind in EDGE_REGULATION_KINDS:
        of_kind = kind_of_hit == REGULATION_KINDS.index(kind)
        row_bicycle = np.zeros(len(rows), dtype=bool)
        row_excepted = np.zeros(len(rows), dtype=bool)
        np.logical_or.at(row_bicycle, owner[of_kind], regulation_bicycle[regulation[of_kind]])
        np.logical_or.at(row_excepted, owner[of_kind], regulation_excepted[regulation[of_kind]])
        vocab = REGULATION_VOCABS[kind]
        excepted_code = vocab.index(BICYCLE_EXCEPTED) if BICYCLE_EXCEPTED in vocab else 0
        codes[kind] = np.where(row_bicycle, vocab.index(BICYCLE_PROHIBITED), np.where(row_excepted, excepted_code, 0)).astype(np.int16)
    return codes

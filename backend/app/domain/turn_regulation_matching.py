"""点で配られる交差点の手前の規制を、局所の道路網の交差点へ写す。曲がる所の規制（指定方向外進行禁止等）は入る区間と出る区間の組へ、
区間の終わりの規制（一時停止）は入る区間へ写す。

配布は、規制地点（入る道の上の、交差点の手前の点）と、進入方向の点と、指定する方向の点（通れる退出方向。点ごとに別々の向きで、
順序に定めは無い）を持つ。進入方向の点は、区間の終わりの規制（一時停止）では規制地点の手前の来る側の点として読む。曲がる所の規制では、
配布によって進む先の点・手前の点・規制地点に重なる点のどれでも書かれるので、規制ごとに3つの読み方（進む先・手前・進入方向を使わない）で
写し、指定する方向の点がどれも通れる腕の道の上（`EXIT_ON_ARM_M`の中）に乗る結果だけを採る。採れる結果が読み方で食い違えば写さない。
読み方は次のとおり。

- **進む向き**は、進入方向の点を進む先と読めば規制地点から進入方向の点へ、手前と読めば進入方向の点から規制地点への向きで、進入方向の
  点は規制地点に重ならない最初の点を使う（重なる点は向きを表さない）。区間の終わりの規制で向きを表す進入方向の点が無ければ、
  規制地点から一番近い区間の、近い方の端へ向かう向きと推す（`guess_ahead`）。曲がる所の規制で進入方向を使わない読み方では、
  規制地点から`JUNCTION_SEARCH_M`の中の分かれ道を近い順に見て、入る腕は交差点から規制地点を見た向きに一番近い腕とし、確かめに通る
  最初の分かれ道を交差点にする。
- **交差点**は、規制地点から進む向きの先の、一番近い分かれ道（集まる区間の端の数が`domain/traffic.py: INTERSECTION_DEGREE_THRESHOLD`以上の頂点）。
  規制地点のすぐそばの分かれ道は、規制地点の後ろに無ければ向きを問わない。上下線の分かれた交差点では、規制地点から最初の分かれ道だけが交差点になり、
  そこから中の区間を通った先の分かれ道での曲がりは禁止しない（探索の状態は区間1本なので、2つ続く曲がりを禁じられない）。
- **腕**は、交差点に集まる区間の端ごとの、交差点の側の最初の長さのある1区切りの向き（長さの無い区間は腕にしない）。**入る腕**は、交差点から規制地点を見た向きか進む向きの
  逆に一番近い腕（規制地点が交差点のすぐそばなら、進む向きの逆だけで選ぶ）。規制地点は道から外れていることがあり、そのときは
  進む向きの逆が入る道に沿う。入る腕は交差点へ向かって走れること。**直進の腕**は、進む向きに一番近い腕。
- **指定する方向の点**は、規制地点に重なる点は向きを表さないので読まない。交差点のそばの点と、入る腕を指す点は直進を表す
  （「直進と左折のみ」の標識の書き方）。ほかの点は、交差点から見た向きに一番近い腕を指す。
- **通れる腕**は、指す腕のうち交差点から出る向きに走れるもの（交差点へ入る向きだけの一方通行の腕は、出口にならない）。
- **禁止**は、入る腕から、通れる腕でも入る腕でもなく、交差点から出る向きに走れる腕への曲がり。通れる腕か入る腕と同じ区間の腕（両端が交差点に着く輪の区間のもう片端）は、出る区間の当たりが向きを持たず通れる向きまで塞ぐので、禁止にしない。

決まらない形（進む向き・交差点・入る腕が無い、向きを表す指定する方向の点のどれかが腕に合わない、通れる腕から交差点を出られない）と、禁止する腕が無い形と、
指定する方向の点が通れる腕の道の上に乗らない形と、読み方で結果が食い違う形では禁止を作らず、写せない理由を返す——誤って通れる曲がりを塞ぐより、
規制を落とす側に倒す。

座標は、局所の平面の m（`domain/map_matching.py`と同じ）で受け取る。
"""

import math
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np
import shapely

from app.domain.geo import turn_deg
from app.domain.map_matching import Segment
from app.domain.traffic import INTERSECTION_DEGREE_THRESHOLD
from app.domain.traffic_regulation import MatchingMeasure

#: 規制地点から交差点を探す距離（m）。規制地点は交差点の手前の多くは 8〜20m にある。
JUNCTION_SEARCH_M = 40.0
#: 交差点が、進む向きからこの角度（度）の中にあること。
JUNCTION_BEARING_TOLERANCE_DEG = 45.0
#: 規制地点からこの距離（m）の中の分かれ道は、規制地点の後ろに無ければ向きを問わず交差点にする。
JUNCTION_NEAR_M = 3.0
#: 腕を向きで選ぶときの許容（度）。
ARM_TOLERANCE_DEG = 30.0
#: 指定する方向の点が、規制地点に重なる（向きを表さない）・交差点のそばにある（直進を表す）とみなす距離（m）。
POINT_NEAR_M = 5.0
#: 推す向きを、区間の上の規制地点に一番近い点の前後この道のり（m）の間の向きで測る。
_GUESS_STEP_M = 1.0
#: 曲がる所の規制の指定する方向の点が、通れる腕の区間からこの距離（m）の中にあること（点が出る道の上に乗ること）。
EXIT_ON_ARM_M = 15.0

type _XY = tuple[float, float]


@dataclass(frozen=True, eq=False)
class Arm:
    """交差点に集まる区間の端1つ（同じ区間の両端が同じ交差点に集まれば、端ごとに別の腕）。"""

    segment: Segment
    #: 交差点から出る向きが、区間の形の向き（`Segment.a`→`Segment.b`）か。入る向きはその逆。
    leaves_along: bool
    #: 交差点から出る向きの方位（度。北が0で時計回り）。
    bearing_deg: float


@dataclass(frozen=True)
class Junctions:
    """局所の道路網の分かれ道と、分かれ道ごとの腕。区間の集まりごとに1回作り、そこで写す規制の全部で使い回す。"""

    nodes: tuple[int, ...]
    #: 分かれ道ごとの位置（形は(分かれ道, 2)）。
    xy: np.ndarray
    arms: tuple[tuple[Arm, ...], ...]

    @classmethod
    def of(cls, segments: Sequence[Segment]) -> "Junctions":
        positions: dict[int, _XY] = {}
        ends: dict[int, list[Arm]] = defaultdict(list)
        for segment in segments:
            for leaves_along, node, xy in ((True, segment.a, segment.xy), (False, segment.b, segment.xy[::-1])):
                positions[node] = xy[0]
                away = next((point for point in xy[1:] if point != xy[0]), None)
                if away is not None:
                    ends[node].append(Arm(segment, leaves_along, _bearing(xy[0], away)))
        nodes = tuple(node for node, arms in ends.items() if len(arms) >= INTERSECTION_DEGREE_THRESHOLD)
        return cls(nodes, np.array([positions[node] for node in nodes], dtype=np.float64).reshape(-1, 2),
                   tuple(tuple(ends[node]) for node in nodes))


@dataclass(frozen=True)
class Approach:
    """規制地点から入る交差点と、入る腕。"""

    junction: int
    junction_xy: _XY
    arms: tuple[Arm, ...]
    entry: Arm
    #: 規制地点から進む向きの方位（度）。
    heading_deg: float


@dataclass(frozen=True)
class TurnMatch:
    """曲がる所の規制1件を写した結果。"""

    approach: Approach
    #: 入る腕から曲がると規制に当たる腕。
    prohibited: tuple[Arm, ...]


def _bearing(start: _XY, end: _XY) -> float:
    return math.degrees(math.atan2(end[0] - start[0], end[1] - start[1])) % 360


def _angle_between(a: float, b: float) -> float:
    return abs(turn_deg(a, b))


def _distance(a: _XY, b: _XY) -> float:
    return math.dist(a, b)


def _nearest_arm(arms: Sequence[Arm], *bearings_deg: float) -> Arm | None:
    """向き`bearings_deg`のどれかに一番近い腕（許容の中に無ければ None）。"""
    def off(arm: Arm) -> float:
        return min(_angle_between(arm.bearing_deg, bearing) for bearing in bearings_deg)
    best = min(arms, key=off, default=None)
    return None if best is None or off(best) > ARM_TOLERANCE_DEG else best


def _leaves(arm: Arm) -> bool:
    """腕の区間を、交差点から出る向きに走れるか。"""
    return arm.segment.forward if arm.leaves_along else arm.segment.backward


def _enters(arm: Arm) -> bool:
    """腕の区間を、交差点へ入る向きに走れるか。"""
    return arm.segment.backward if arm.leaves_along else arm.segment.forward


def _ahead(location: _XY, toward: np.ndarray) -> _XY | None:
    """`location`から向き`toward`へ`JUNCTION_SEARCH_M`先の点。向きの長さが0なら None。"""
    size = float(np.hypot(*toward))
    if size == 0:
        return None
    x, y = np.asarray(location, dtype=np.float64) + toward / size * JUNCTION_SEARCH_M
    return float(x), float(y)


def guess_ahead(location: _XY, nearest: Sequence[_XY]) -> _XY | None:
    """`location`から一番近い区間の形`nearest`の上を、近い方の端へ向かう向きの、`JUNCTION_SEARCH_M`先の点。向きが決まらなければ None。"""
    line, point = shapely.LineString(nearest), shapely.Point(location)
    along, length = line.project(point), line.length
    start, end = (shapely.get_coordinates(line.interpolate(max(0.0, min(length, along + step))))[0]
                  for step in (-_GUESS_STEP_M, _GUESS_STEP_M))
    return _ahead(location, (end - start) if along >= length / 2 else (start - end))


def end_ahead(location: _XY, behinds: Sequence[_XY]) -> _XY | None:
    """区間の終わりの規制の、規制地点`location`の手前の進入方向の点`behinds`から決めた進む向きの、`JUNCTION_SEARCH_M`先の点。どの点も
    規制地点に重なれば None。"""
    behind = next((point for point in behinds if _distance(location, point) >= POINT_NEAR_M), None)
    return None if behind is None else _ahead(location, np.asarray(location, dtype=np.float64) - np.asarray(behind))


def find_approach(location: _XY, aheads: Sequence[_XY], junctions: Junctions) -> Approach | MatchingMeasure:
    """規制地点`location`から、進入方向の点`aheads`の方へ入る交差点と入る腕。決まらなければ写せない理由。"""
    ahead = next((point for point in aheads if _distance(location, point) >= POINT_NEAR_M), None)
    if ahead is None:
        return MatchingMeasure.NO_HEADING
    heading = _bearing(location, ahead)
    offset = junctions.xy - np.asarray(location, dtype=np.float64)
    distance = np.hypot(offset[:, 0], offset[:, 1])
    # 進む向きへの射影の長さ（m）。進む向きとの角度は、射影の長さと距離の比で見る。
    along = offset @ ((np.asarray(ahead) - np.asarray(location)) / _distance(location, ahead))
    candidate = (distance <= JUNCTION_SEARCH_M) & (
        ((distance <= JUNCTION_NEAR_M) & (along >= 0))
        | (along >= distance * math.cos(math.radians(JUNCTION_BEARING_TOLERANCE_DEG))))
    if not candidate.any():
        return MatchingMeasure.NO_JUNCTION
    nearest = int(np.argmin(np.where(candidate, distance, np.inf)))
    at: _XY = (float(junctions.xy[nearest, 0]), float(junctions.xy[nearest, 1]))
    arms = junctions.arms[nearest]
    reverse = (heading + 180) % 360
    entry = (_nearest_arm(arms, _bearing(at, location), reverse) if _distance(at, location) > JUNCTION_NEAR_M
             else _nearest_arm(arms, reverse))
    if entry is None or not _enters(entry):
        return MatchingMeasure.NO_APPROACH
    return Approach(junctions.nodes[nearest], at, arms, entry, heading)


def _approaches_without_heading(location: _XY, junctions: Junctions) -> list[Approach]:
    """進入方向を使わない読み方の、規制地点`location`から`JUNCTION_SEARCH_M`の中の分かれ道ごとの入る交差点（近い順）。入る腕は交差点から
    規制地点を見た向きに一番近い腕で、交差点へ向かって走れること。進む向きは入る腕の逆（直進の腕を入る道の続きで決める）。規制地点の
    すぐそばの分かれ道は、入る腕が決まらないので見ない。"""
    distance = np.hypot(*(junctions.xy - np.asarray(location, dtype=np.float64)).T)
    approaches = []
    for nearest in np.argsort(distance, kind="stable").tolist():
        if distance[nearest] > JUNCTION_SEARCH_M:
            break
        if distance[nearest] <= JUNCTION_NEAR_M:
            continue
        at: _XY = (float(junctions.xy[nearest, 0]), float(junctions.xy[nearest, 1]))
        entry = _nearest_arm(junctions.arms[nearest], _bearing(at, location))
        if entry is not None and _enters(entry):
            approaches.append(Approach(junctions.nodes[nearest], at, junctions.arms[nearest], entry, (entry.bearing_deg + 180) % 360))
    return approaches


def _on_arm(at: _XY, arm: Arm, point: _XY) -> bool:
    """点`point`が、交差点`at`の腕`arm`の道の上（区間か、腕の向きに交差点から`JUNCTION_SEARCH_M`の倍まで伸ばした線から`EXIT_ON_ARM_M`の中）に
    あるか。腕の区間が短くても（上下線へのつなぎ等）、出る道の先の点を道の上と読む。"""
    reach = 2 * JUNCTION_SEARCH_M
    bearing = math.radians(arm.bearing_deg)
    ray = shapely.LineString([at, (at[0] + reach * math.sin(bearing), at[1] + reach * math.cos(bearing))])
    spot = shapely.Point(point)
    return min(shapely.LineString(arm.segment.xy).distance(spot), ray.distance(spot)) <= EXIT_ON_ARM_M


def _placed_on_roads(location: _XY, approach: Approach, placed: Sequence[tuple[_XY, Arm]]) -> bool:
    """指定する方向の点が、どれも乗るはずの腕の道の上にあるか（`_on_arm`）。入る道の上の点（直進を表す）は、標識と交差点の間にあること
    ——交差点から規制地点より遠ければ、規制地点の後ろの交差点を見ている。"""
    at = approach.junction_xy
    return all(_on_arm(at, arm, point) and (arm is not approach.entry or _distance(at, point) <= _distance(at, location))
               for point, arm in placed)


def match_turn(location: _XY, aheads: Sequence[_XY], exits: Sequence[_XY], junctions: Junctions) -> TurnMatch | MatchingMeasure:
    """規制地点`location`・進入方向の点`aheads`・指定する方向の点`exits`の規制を、`junctions`の交差点の曲がりへ写す。決まらなければ
    写せない理由（読み方のうち一番先まで進んだもの——交差点を決める・通れる腕を決める・点が道に乗るかを確かめる——の理由）。"""
    first = find_approach(location, aheads, junctions)
    behind = end_ahead(location, aheads)
    readings: list[Sequence[Approach | MatchingMeasure]] = [
        [first], [] if behind is None else [find_approach(location, [behind], junctions)],
        _approaches_without_heading(location, junctions)]
    taken: list[TurnMatch] = []
    # 写せない理由と、その読み方が進んだ段（0: 交差点を決める・1: 通れる腕を決める・2: 点が道に乗るかを確かめる）。
    reason: tuple[int, MatchingMeasure] | None = None
    for approaches in readings:
        for approach in approaches:
            if isinstance(approach, MatchingMeasure):
                failed = (0, approach)
            else:
                turn = _turn_at(location, approach, exits)
                if not isinstance(turn, MatchingMeasure):
                    match, placed = turn
                    if _placed_on_roads(location, match.approach, placed):
                        taken.append(match)
                        break
                failed = (1, turn) if isinstance(turn, MatchingMeasure) else (2, MatchingMeasure.EXITS_OFF_ARMS)
            if reason is None or failed[0] > reason[0]:
                reason = failed
    if not taken:
        assert reason is not None
        return reason[1]
    if len({(m.approach.entry.segment.key, m.approach.entry.leaves_along, frozenset(arm.segment.key for arm in m.prohibited))
            for m in taken}) > 1:
        return MatchingMeasure.CONFLICTING_READINGS
    return taken[0]


def _turn_at(location: _XY, approach: Approach, exits: Sequence[_XY]
             ) -> tuple[TurnMatch, list[tuple[_XY, Arm]]] | MatchingMeasure:
    """入る交差点`approach`での、指定する方向の点`exits`の規制の禁止の曲がりと、交差点から離れた点ごとの、その点が乗るはずの腕（向きで
    指す腕。入る道の上の点は直進を表すが、乗るのは入る腕）。決まらなければ写せない理由。"""
    others = [arm for arm in approach.arms if arm is not approach.entry]
    straight = _nearest_arm(others, approach.heading_deg)
    at = approach.junction_xy
    allowed: set[Arm] = set()
    placed: list[tuple[_XY, Arm]] = []
    for point in exits:
        if _distance(location, point) < POINT_NEAR_M:
            continue
        pointed = _nearest_arm(approach.arms, _bearing(at, point)) if _distance(at, point) >= POINT_NEAR_M else None
        arm = straight if _distance(at, point) < POINT_NEAR_M or pointed is approach.entry else pointed
        if arm is None:
            return MatchingMeasure.NO_ALLOWED_EXIT
        if pointed is not None:
            placed.append((point, pointed))
        if _leaves(arm):
            allowed.add(arm)
    if not allowed:
        return MatchingMeasure.NO_ALLOWED_EXIT
    # 当たりの出る区間は向きを持たないので、通れる腕か入る腕と同じ区間の腕（両端が交差点に着く輪の区間のもう片端）を禁止にすると、
    # 通れる向きまで塞ぐ。
    kept = {arm.segment.key for arm in (*allowed, approach.entry)}
    prohibited = tuple(arm for arm in others if arm not in allowed and _leaves(arm) and arm.segment.key not in kept)
    if not prohibited:
        return MatchingMeasure.NO_PROHIBITED_EXIT
    return TurnMatch(approach, prohibited), placed

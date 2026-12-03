"""点で配られる交差点の手前の規制を、局所の道路網の交差点へ写す。曲がる所の規制（指定方向外進行禁止等）は入る区間と出る区間の組へ、
区間の終わりの規制（一時停止）は入る区間へ写す。

読み方の根拠は、配布元の説明書（拡張版標準フォーマット k_2.1 の 3.5.2「点規制(2)」・3.5.3(2)(3)）と法令の標識の設置場所。
説明書は、規制地点を交差点中央部（一時停止は停止線位置か交差点中央部）、進入方向の点を車両の進入方向（一時停止で交差点中央部なら
進入方向ごとに1点ずつ）、指定する方向の点を通れる退出方向（順序に定め無し）と定める。配布には規制地点を交差点の手前に置く書き方も
あり、それは標識の位置と読む——指定方向外進行禁止の標識は進行を禁止する交差点の手前の左側の路端等に、一時停止の標識は交差点か
その手前の直近に置く（道路標識、区画線及び道路標示に関する命令 別表第一）。都道府県で読み方を分けない。

- **腕**は、交差点に集まる区間の端ごとの、交差点の側の最初の長さのある1区切りの向き（長さの無い区間は腕にしない）。**腕の道**は、
  腕の区間と、腕の向きに交差点から伸ばした線（区間が短くても、出る道の先の点を道の上と読む）。点が腕の道の上にあるとは、交差点から
  見て腕の向きから45度の中にあり、腕の道から`ON_ARM_M`の中にあること（交差点の脇の点は、どの道の上にも無い）。点が乗る腕は、腕の道が
  一番近い腕。
- **守る交差点と入る腕**: 規制地点が分かれ道（集まる区間の端の数が`domain/traffic.py: INTERSECTION_DEGREE_THRESHOLD`以上の頂点）に
  重なる（`JUNCTION_NEAR_M`の中。説明書の交差点中央部）なら、その分かれ道へ、規制地点に重ならない進入方向の点がそれぞれ乗る腕から
  入る。規制地点が交差点に重ならない（標識・停止線の位置）なら、`JUNCTION_SEARCH_M`の中で、規制地点が乗る腕を交差点へ向かって走れる
  一番近い分かれ道へ、その腕から入る。一時停止は進入方向の点を来る側の点と読み、規制地点から進む向きの先の一番近い分かれ道へ、
  進入方向の点が乗る腕から入る（決まらなければ、その先の分かれ道を見ずに写さない）。曲がる所の
  規制の進入方向の点は、交差点の手前の規制地点に対しては先にも手前にも書かれるので、規制地点が交差点に重なるときだけ読み、入る腕が
  1つに決まらなければ写さない。
- **区間の終わりの規制**は、守る交差点の入る腕（進入方向ごと）へ写す。
- **曲がる所の規制**は、守る交差点で、指定する方向の点がどれも道の上に乗るときだけ写す。規制地点に重なる点は向きを表さないので
  読まない。交差点のそばの点と、入る腕の道の上で規制地点と交差点の間にある点は直進を表す（説明書に定めの無い、配布の「直進と
  左折のみ」の標識の書き方）。入る腕の道の上でも規制地点より交差点から遠い点は、規制地点の後ろの
  交差点を見ているので道に乗らないとする。ほかの点は乗る腕を指す。**直進の腕**は、入る腕の逆の向きに一番近い腕。**通れる腕**は、
  指す腕のうち交差点から出る向きに走れるもの。**禁止**は、入る腕から、通れる腕でも入る腕でもなく、交差点から出る向きに走れる腕への
  曲がり。通れる腕か入る腕と同じ区間の腕（両端が交差点に着く輪の区間のもう片端）は、出る区間の当たりが向きを持たず通れる向きまで
  塞ぐので、禁止にしない。
- 上下線の分かれた交差点では、規制地点から最初の分かれ道だけが交差点になり、そこから中の区間を通った先の分かれ道での曲がりは禁止
  しない（探索の状態は区間1本なので、2つ続く曲がりを禁じられない）。

決まらない形では禁止を作らず写せない理由を返す——誤って通れる曲がりを塞ぐより、規制を落とす側に倒す。距離と角度の許容
（下の定数）は、説明書にも法令にも無く、配布の点のずれを受ける幅としてこちらで決めた値。

座標は、局所の平面の m（`domain/map_matching.py`と同じ）で受け取る。
"""

import math
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from typing import cast

import numpy as np
import shapely

from app.domain.geo import turn_deg
from app.domain.map_matching import Segment
from app.domain.traffic import INTERSECTION_DEGREE_THRESHOLD
from app.domain.traffic_regulation import MatchingMeasure

#: 規制地点から交差点を探す距離（m）。交差点の手前に置かれた規制地点の多くは、交差点の 8〜20m 手前にある。
JUNCTION_SEARCH_M = 40.0
#: 規制地点からこの距離（m）の中の分かれ道は、規制地点が重なる（説明書の交差点中央部。規制地点では入る腕が決まらない）とみなす。
JUNCTION_NEAR_M = 3.0
#: 直進の腕を向きで選ぶときの許容（度）。
ARM_TOLERANCE_DEG = 30.0
#: 指定する方向の点が、規制地点に重なる（向きを表さない）・交差点のそばにある（直進を表す）とみなす距離（m）。
POINT_NEAR_M = 5.0
#: 点が腕の道の上にあるとみなす距離（m）。規制地点は道から 5〜10m 外れて置かれることがある。
ON_ARM_M = 15.0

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
        nodes = [node for node, arms in ends.items() if len(arms) >= INTERSECTION_DEGREE_THRESHOLD]
        return cls(np.array([positions[node] for node in nodes], dtype=np.float64).reshape(-1, 2),
                   tuple(tuple(ends[node]) for node in nodes))


@dataclass(frozen=True)
class Approach:
    """規制地点の守る交差点と、入る腕（一時停止で交差点中央部の規制地点なら、進入方向ごとに1つ）。"""

    junction_xy: _XY
    arms: tuple[Arm, ...]
    entries: tuple[Arm, ...]


@dataclass(frozen=True)
class TurnMatch:
    """曲がる所の規制1件を写した結果。"""

    approach: Approach
    #: 入る腕から曲がると規制に当たる腕。
    prohibited: tuple[Arm, ...]


def _bearing(start: _XY, end: _XY) -> float:
    return math.degrees(math.atan2(end[0] - start[0], end[1] - start[1])) % 360


def _leaves(arm: Arm) -> bool:
    """腕の区間を、交差点から出る向きに走れるか。"""
    return arm.segment.forward if arm.leaves_along else arm.segment.backward


def _enters(arm: Arm) -> bool:
    """腕の区間を、交差点へ入る向きに走れるか。"""
    return arm.segment.backward if arm.leaves_along else arm.segment.forward


def _off_arm(at: _XY, arm: Arm, point: _XY) -> float:
    """点`point`から、交差点`at`の腕`arm`の道（区間と、腕の向きに交差点から`JUNCTION_SEARCH_M`の倍まで伸ばした線）までの距離（m）。
    交差点から見て腕の向きより横へ開く点（腕の向きに進む長さより、腕から横に離れる長さが大きい点）は、腕の道でなく交差点の脇にあるので、
    腕の道の上に無い（距離は無限）。"""
    dx, dy = math.sin(math.radians(arm.bearing_deg)), math.cos(math.radians(arm.bearing_deg))
    if (point[0] - at[0]) * dx + (point[1] - at[1]) * dy <= abs((point[0] - at[0]) * dy - (point[1] - at[1]) * dx):
        return math.inf
    reach = 2 * JUNCTION_SEARCH_M
    ray = shapely.LineString([at, (at[0] + reach * dx, at[1] + reach * dy)])
    spot = shapely.Point(point)
    # 区間の形が同じ点を続けると、距離が求まらない。
    line = shapely.LineString(arm.segment.xy).simplify(0)
    return min(line.distance(spot), ray.distance(spot))


def _arm_under(at: _XY, arms: Sequence[Arm], point: _XY) -> Arm | None:
    """点`point`が乗る腕（腕の道が一番近い腕。どの腕の道からも`ON_ARM_M`より離れれば None）。"""
    off, best = min(((_off_arm(at, arm, point), index) for index, arm in enumerate(arms)), default=(math.inf, -1))
    return arms[best] if off <= ON_ARM_M else None


def guarded_junction(location: _XY, aheads: Sequence[_XY], junctions: Junctions, *, behind: bool
                     ) -> Approach | MatchingMeasure:
    """規制地点`location`・進入方向の点`aheads`の規制の守る交差点と入る腕。`behind`は、交差点に重ならない規制地点に対しても進入方向の点を
    来る側の点と読むか（一時停止）。決まらなければ写せない理由。"""
    offset = junctions.xy - np.asarray(location, dtype=np.float64)
    distance = np.hypot(*offset.T)
    points = [point for point in aheads if math.dist(location, point) >= POINT_NEAR_M]
    back = points[0] if behind and points else None
    # 手前の点から規制地点へ進む向きに対して、後ろ（進まない側）の分かれ道。
    passed = (offset @ (np.asarray(location) - np.asarray(back)) <= 0) if back is not None else np.zeros(len(distance), dtype=bool)
    # 進入方向の点から入る腕を決める（交差点中央部の規制地点か、来る側の点を持つ一時停止）と、決まらなくても先の分かれ道を見ない。
    seen = False
    for index in np.argsort(distance, kind="stable").tolist():
        if distance[index] > JUNCTION_SEARCH_M:
            break
        if passed[index] and distance[index] > JUNCTION_NEAR_M:
            continue
        seen = True
        at: _XY = (float(junctions.xy[index, 0]), float(junctions.xy[index, 1]))
        arms = junctions.arms[index]
        by_points = distance[index] <= JUNCTION_NEAR_M or (behind and bool(points))
        entries = tuple(dict.fromkeys(_arm_under(at, arms, point) for point in points)) if by_points else (_arm_under(at, arms, location),)
        if entries and all(entry is not None and _enters(entry) for entry in entries):
            return Approach(at, arms, cast(tuple[Arm, ...], entries))
        if by_points:
            return MatchingMeasure.NO_APPROACH
    return MatchingMeasure.NO_APPROACH if seen else MatchingMeasure.NO_JUNCTION


def match_turn(location: _XY, aheads: Sequence[_XY], exits: Sequence[_XY], junctions: Junctions) -> TurnMatch | MatchingMeasure:
    """規制地点`location`・進入方向の点`aheads`・指定する方向の点`exits`の規制を、守る交差点の曲がりへ写す。決まらなければ写せない理由。"""
    approach = guarded_junction(location, aheads, junctions, behind=False)
    if isinstance(approach, MatchingMeasure):
        return approach
    if len(approach.entries) != 1:
        return MatchingMeasure.NO_APPROACH
    [entry], at = approach.entries, approach.junction_xy
    others = [arm for arm in approach.arms if arm is not entry]
    reverse = (entry.bearing_deg + 180) % 360
    straight = min(others, key=lambda arm: abs(turn_deg(arm.bearing_deg, reverse)), default=None)
    if straight is not None and abs(turn_deg(straight.bearing_deg, reverse)) > ARM_TOLERANCE_DEG:
        straight = None
    allowed: set[Arm] = set()
    for point in exits:
        if math.dist(location, point) < POINT_NEAR_M:
            continue
        if math.dist(at, point) < POINT_NEAR_M:
            arm = straight
        else:
            arm = _arm_under(at, approach.arms, point)
            if arm is None or (arm is entry and math.dist(at, point) > math.dist(at, location)):
                return MatchingMeasure.EXITS_OFF_ARMS
            if arm is entry:
                arm = straight
        if arm is None:
            return MatchingMeasure.NO_ALLOWED_EXIT
        if _leaves(arm):
            allowed.add(arm)
    if not allowed:
        return MatchingMeasure.NO_ALLOWED_EXIT
    # 当たりの出る区間は向きを持たないので、通れる腕か入る腕と同じ区間の腕（両端が交差点に着く輪の区間のもう片端）を禁止にすると、
    # 通れる向きまで塞ぐ。
    kept = {arm.segment.key for arm in (*allowed, entry)}
    prohibited = tuple(arm for arm in others if arm not in allowed and _leaves(arm) and arm.segment.key not in kept)
    if not prohibited:
        return MatchingMeasure.NO_PROHIBITED_EXIT
    return TurnMatch(approach, prohibited)

"""交差点の手前の点の規制を写す照合（`domain/turn_regulation_matching.py`）。曲がる所の規制（指定方向外進行禁止）は交差点の入る区間と
禁止の出る区間へ写し、区間の終わりの規制（一時停止）は手前の進入方向の点か、推した向きで入る区間を決める。

形は、配布の標識をストリートビューで読んだ標本を、交差点を原点・北を上にした局所の平面へ置き直したもの。規制地点は
入る道の上の交差点の手前にあり、北へ進む。派生の表への書き込みは`test_derive_traffic_regulations.py`、探索で禁止の曲がりを通らない
ことは`test_route_generation_behavior.py`が持つ。
"""

import pytest

from app.domain.map_matching import Segment
from app.domain.traffic_regulation import MatchingMeasure
import shapely

from app.domain.turn_regulation_matching import Junctions, TurnMatch, end_ahead, find_approach, guess_ahead, match_turn

_ARM_M = 30.0
_DIRECTIONS = {"N": (0.0, 1.0), "S": (0.0, -1.0), "E": (1.0, 0.0), "W": (-1.0, 0.0),
               "NE": (0.7071, 0.7071), "SE": (0.7071, -0.7071)}


def _junction(*names: str, drawn_inward: frozenset[str] = frozenset()) -> list[Segment]:
    """原点の交差点（頂点0）から`names`の向きへ伸びる道。`drawn_inward`の道は、形を外から交差点へ向けて描く。"""
    segments = []
    for vertex, name in enumerate(names, start=1):
        dx, dy = _DIRECTIONS[name]
        outer = (dx * _ARM_M, dy * _ARM_M)
        segments.append(Segment(name, [outer, (0.0, 0.0)], vertex, 0) if name in drawn_inward
                        else Segment(name, [(0.0, 0.0), outer], 0, vertex))
    return segments


_CROSS = ("S", "N", "E", "W")
#: 規制地点（0, -14）から北へ進む進入方向の点。
_AHEAD = [(0.0, -4.0)]


@pytest.mark.parametrize(("segments", "location", "exits", "entry", "prohibited"), [
    # …06865（左折のみ）: 左の道を指す点だけが通れる。入る道を交差点へ向けて描いても、入る腕は同じ。
    pytest.param(_junction(*_CROSS, drawn_inward=frozenset({"S"})), (0, -15), [(-15, 0)], ("S", False), {"N", "E"},
                 id="06865-left-only"),
    # …10012（直進と左折のみ）: 直進の点と左の点が別々にある。
    pytest.param(_junction("S", "N", "W", "E", "NE", "SE"), (0, -15), [(0, 20), (-20, 0)], ("S", True), {"E", "NE", "SE"},
                 id="10012-straight-and-left"),
    # …28029（直進と左折のみ）: 交差点のほぼ真上の点は直進を表す。
    pytest.param(_junction(*_CROSS), (0, -15), [(0.5, 1), (-15, 0)], ("S", True), {"E"}, id="28029-point-on-junction"),
    # …40127（直進と左折のみ）: 規制地点に重なる点は向きを表さず、交差点のすぐ先の点は直進を表す。
    pytest.param(_junction(*_CROSS), (0, -15), [(0.5, -14.5), (0, 4), (-15, 0)], ("S", True), {"E"},
                 id="40127-point-past-junction"),
    # …15011（直進と左折のみ。T字路で左が無い）: 入る道の上の交差点の手前の点は、入る腕でなく直進を表す。
    pytest.param(_junction("S", "N", "E"), (0, -20), [(0, -8)], ("S", True), {"E"}, id="15011-point-on-entry-road"),
    # 規制地点が入る道から外れ、交差点から見た向きが入る道と許容より開いても、進む向きの逆で入る道を選ぶ。
    pytest.param(_junction(*_CROSS), (-9, -12), [(-15, 0)], ("S", True), {"N", "E"}, id="location-off-the-road"),
    # 入る道の形が交差点の端で点を重ねていても、入る道の向きは重ならない先の点で読む。
    pytest.param([*_junction("N", "E", "W"), Segment("S", [(0.0, 0.0), (0.0, 0.0), (0.0, -_ARM_M)], 0, 9)], (0, -15),
                 [(-15, 0)], ("S", True), {"N", "E"}, id="repeated-point-at-junction"),
    # 規制地点のすぐ後ろに通り過ぎた分かれ道があっても、進む先の交差点へ写す。
    pytest.param([*_junction("N", "E", "W"), Segment("S", [(0.0, 0.0), (0.0, -17.0)], 0, 8),
                  Segment("S-behind", [(0.0, -17.0), (0.0, -_ARM_M)], 8, 7),
                  Segment("W-behind", [(0.0, -17.0), (-_ARM_M, -17.0)], 8, 6)], (0, -15), [(-15, 0)], ("S", True),
                 {"N", "E"}, id="junction-just-behind"),
    # 出る向きに走れない腕（交差点へ入る向きだけの一方通行）は、禁止の腕にしない。
    pytest.param([*_junction("S", "N", "W"), Segment("E", [(0.0, 0.0), (_ARM_M, 0.0)], 0, 9, False, True)], (0, -15),
                 [(-15, 0)], ("S", True), {"N"}, id="prohibited-arm-one-way-inward"),
    # 両端が交差点に着く輪の区間の片端だけを指すと、もう片端も同じ区間なので禁止にしない（当たりの出る区間は向きを持たない）。
    pytest.param([*_junction("S", "N", "E"), Segment("loop", [(0.0, 0.0), (-_ARM_M, 0.0), (-_ARM_M, _ARM_M), (0.0, 0.0)], 0, 0)],
                 (0, -15), [(-15, 0)], ("S", True), {"N", "E"}, id="loop-segment-pointed-at-one-end"),
])
def test_a_turn_regulation_prohibits_turns_from_the_entry_into_exits_not_pointed_at(
        segments: list[Segment], location: tuple[float, float], exits: list[tuple[float, float]],
        entry: tuple[str, bool], prohibited: set[str]):
    # 進入方向の点の先頭は規制地点に重なり向きを表さないので、どの行も次の点で進む向きを読む。
    aheads = [location, (location[0], location[1] + 10)]

    match = match_turn(location, aheads, exits, Junctions.of(segments))

    assert isinstance(match, TurnMatch)
    assert (match.approach.entry.segment.key, match.approach.entry.leaves_along) == entry
    assert {arm.segment.key for arm in match.prohibited} == prohibited


@pytest.mark.parametrize(("location", "aheads"), [
    pytest.param((0, -14), _AHEAD, id="ahead-point-toward-the-junction"),
    pytest.param((0, -14), [(0, -24)], id="behind-point-on-the-incoming-side"),
    pytest.param((0, -14), [(0, -13)], id="point-on-the-sign"),
    # 規制地点が道から外れ、交差点から見た向きでは入る道が決まらなくても、手前の点からの進む向きで入る道が決まる。
    pytest.param((-9, -12), [(-9, -22)], id="behind-point-with-the-sign-off-the-road"),
])
def test_a_turn_regulation_is_written_however_the_approach_point_is_written(location: tuple[float, float],
                                                                             aheads: list[tuple[float, float]]):
    """配布は進入方向の点を、進む先の点・手前の来る側の点・規制地点に重なる点のどれでも書く。どれでも、指定する方向の点が出口の道に
    乗る交差点へ写す。"""
    match = match_turn(location, aheads, [(-15, 0)], Junctions.of(_junction(*_CROSS)))

    assert isinstance(match, TurnMatch)
    assert (match.approach.entry.segment.key, match.approach.entry.leaves_along) == ("S", True)
    assert {arm.segment.key for arm in match.prohibited} == {"N", "E"}


@pytest.mark.parametrize(("segments", "location", "exits", "prohibited"), [
    # …15011（直進と左折のみ）の書き方で、直進を表す点が入る道の上の、交差点から離れた所にある。点は入る道に乗る。
    pytest.param(_junction(*_CROSS), (0, -28), [(0, -20), (-15, 0)], {"E"}, id="straight-point-far-down-the-entry-road"),
    # 点の指す道が交差点へ入る向きだけの一方通行（通れる腕にならない）でも、点はその道に乗る。
    pytest.param([*_junction("S", "N", "E"), Segment("W", [(0.0, 0.0), (-_ARM_M, 0.0)], 0, 9, False, True)], (0, -14),
                 [(-20, 0), (0, 20)], {"E"}, id="point-on-a-one-way-road-into-the-junction"),
    # 左の腕の区間が短く（上下線へのつなぎ）、点は出る道のその先にある。
    pytest.param([*_junction("S", "N", "E"), Segment("W", [(0.0, 0.0), (-6.0, 0.0)], 0, 9),
                  Segment("W-beyond", [(-6.0, 0.0), (-_ARM_M, 0.0)], 9, 10)], (0, -14), [(-25, 0)], {"N", "E"},
                 id="point-beyond-a-short-arm"),
])
def test_exit_points_lie_on_the_road_they_point_at(segments: list[Segment], location: tuple[float, float],
                                                   exits: list[tuple[float, float]], prohibited: set[str]):
    """指定する方向の点は、点が指す腕の道の上にあれば、通れる腕でなくても、腕の区間が短くても、写す。"""
    match = match_turn(location, [(location[0], location[1] + 10)], exits, Junctions.of(segments))

    assert isinstance(match, TurnMatch)
    assert {arm.segment.key for arm in match.prohibited} == prohibited


def test_a_junction_behind_the_sign_does_not_take_the_prohibition():
    """進入方向の点が手前に書かれていると、進む先と読んだ向きの先には規制地点の後ろの交差点がある。そこでは指定する方向の点が出口の
    道に乗らないので、その交差点の曲がりを塞がず、点が乗る前の交差点へ写す。"""
    segments = [*_junction("N", "E", "W"), Segment("S", [(0.0, 0.0), (0.0, -30.0)], 0, 8),
                Segment("S-behind", [(0.0, -30.0), (0.0, -60.0)], 8, 7), Segment("W-behind", [(0.0, -30.0), (-_ARM_M, -30.0)], 8, 6),
                Segment("E-behind", [(0.0, -30.0), (_ARM_M, -30.0)], 8, 5)]

    match = match_turn((0, -14), [(0, -24)], [(-15, 0)], Junctions.of(segments))

    assert isinstance(match, TurnMatch)
    assert (match.approach.entry.segment.key, match.approach.entry.leaves_along) == ("S", True)
    assert {arm.segment.key for arm in match.prohibited} == {"N", "E"}


@pytest.mark.parametrize(("segments", "aheads", "exits", "measure"), [
    # 進入方向の点が規制地点に重なり進む向きが決まらず、進入方向を使わない読み方でも近くに分かれ道が無い。
    pytest.param([Segment("road", [(-50, 0), (50, 0)], 1, 2)], [(0, -13)], [(-15, 0)], MatchingMeasure.NO_HEADING,
                 id="no-heading"),
    # 進入方向の点が重なっても、進入方向を使わない読み方は交差点まで進み、点の指す向きに道が無いことが分かる（一番先まで進んだ理由で数える）。
    pytest.param(_junction(*_CROSS), [(0, -13)], [(-15, 15)], MatchingMeasure.NO_ALLOWED_EXIT, id="no-heading-but-no-arm-pointed-at"),
    # 点の指す腕は決まるが、点が腕の道の上に無い（どの読み方でも、違う交差点か違う道を指しているおそれ）。
    pytest.param(_junction(*_CROSS), _AHEAD, [(-25, 50)], MatchingMeasure.EXITS_OFF_ARMS, id="exit-off-the-arm"),
    # …20984・…03238: 規制地点の乗る道が道路網に無く、進む先の道を分かれ道でない所で横切る。
    pytest.param([Segment("road", [(-50, 0), (50, 0)], 1, 2)], _AHEAD, [(-15, 0)], MatchingMeasure.NO_JUNCTION,
                 id="no-junction"),
    # 進む先の交差点に、規制地点の側から入る道が無い。
    pytest.param(_junction("N", "E", "W"), _AHEAD, [(-15, 0)], MatchingMeasure.NO_APPROACH, id="no-approach"),
    # 点の指す向きに道が無い。
    pytest.param(_junction(*_CROSS), _AHEAD, [(-15, 15)], MatchingMeasure.NO_ALLOWED_EXIT, id="no-allowed-exit"),
    # 点の指す道が交差点へ入る向きだけの一方通行で、交差点から出られない（通れる腕にすると、入る道が行き止まりになる）。
    pytest.param([*_junction("S", "N", "E"), Segment("W", [(0.0, 0.0), (-_ARM_M, 0.0)], 0, 9, False, True)], _AHEAD,
                 [(-15, 0)], MatchingMeasure.NO_ALLOWED_EXIT, id="allowed-arm-one-way-inward"),
    # 点の1つが道の無い向きを指すと、残りの点の腕だけを通れるとして塞ぐと、標識が通れるとする曲がりを塞ぎうる。
    pytest.param(_junction(*_CROSS), _AHEAD, [(-15, 0), (-15, 15)], MatchingMeasure.NO_ALLOWED_EXIT,
                 id="one-point-on-no-arm"),
    # 直進を表す点があるのに、直進の腕が無い（T字路の突き当たり）。
    pytest.param(_junction("S", "E", "W"), _AHEAD, [(0, 1), (-15, 0)], MatchingMeasure.NO_ALLOWED_EXIT,
                 id="no-straight-arm"),
    # 入る道が交差点から出る向きの一方通行で、規制地点から交差点へ走れない（禁止を作っても探索に効かない）。
    pytest.param([*_junction("N", "E", "W"), Segment("S", [(0.0, 0.0), (0.0, -_ARM_M)], 0, 9, True, False)], _AHEAD,
                 [(-15, 0)], MatchingMeasure.NO_APPROACH, id="entry-one-way-away"),
    # 点が入る道のほかの道の全部を指し、禁止する曲がりが無い。
    pytest.param(_junction("S", "N", "W"), _AHEAD, [(0, 20), (-15, 0)], MatchingMeasure.NO_PROHIBITED_EXIT,
                 id="no-prohibited-exit"),
])
def test_an_undetermined_shape_makes_no_prohibition(segments: list[Segment], aheads: list[tuple[float, float]],
                                                    exits: list[tuple[float, float]], measure: MatchingMeasure):
    assert match_turn((0, -14), aheads, exits, Junctions.of(segments)) == measure


@pytest.mark.parametrize(("location", "entry"), [
    # 入る道の上の、交差点に近い点。
    pytest.param((0, -10), ("S", True), id="on-the-entry-road"),
    # 道の脇の点も、一番近い道の交差点に近い方の端へ向かう。
    pytest.param((10, -3), ("E", True), id="beside-the-road"),
    # 交差点から遠い方の端の近くの点は、その端（交差点でない）へ向かうと推し、進む先に交差点が無い。
    pytest.param((0, 25), MatchingMeasure.NO_JUNCTION, id="near-the-outer-end"),
])
def test_a_sign_without_its_approach_enters_toward_the_nearer_end_of_the_nearest_road(
        location: tuple[float, float], entry: tuple[str, bool] | MatchingMeasure):
    """進入方向を持たない一時停止は、一番近い道の近い方の端へ向かって入ると推す（推し方が外れると、交差点の手前でない所や逆の向きに
    一時停止を数え、所要時間の待ちがずれる）。"""
    segments = _junction(*_CROSS)
    nearest = min(segments, key=lambda segment: shapely.LineString(segment.xy).distance(shapely.Point(location)))
    guess = guess_ahead(location, nearest.xy)
    approach = find_approach(location, [] if guess is None else [guess], Junctions.of(segments))

    assert (approach if isinstance(approach, MatchingMeasure)
            else (approach.entry.segment.key, approach.entry.leaves_along)) == entry


@pytest.mark.parametrize(("behinds", "entry"), [
    # 規制地点（0, -14）の手前（南）の進入方向の点から、北の交差点へ向かって入る。
    pytest.param([(0, -24)], ("S", True), id="behind-on-the-entry-road"),
    # 規制地点に重なる点は向きを表さず、次の点で読む。
    pytest.param([(0.5, -14), (1, -26)], ("S", True), id="overlapping-point-skipped"),
    # どの点も規制地点に重なれば、進む向きは決まらない。
    pytest.param([(0, -13)], None, id="only-overlapping"),
])
def test_a_stop_sign_reads_its_approach_points_as_behind_the_sign(behinds: list[tuple[float, float]],
                                                                   entry: tuple[str, bool] | None):
    """一時停止の進入方向の点は規制地点の手前の点で、そこから規制地点への向きに進む（交差点へ進む先の点として読むと、交差点から
    離れる向きに進み、どの一時停止も写せない）。"""
    segments = _junction(*_CROSS)
    ahead = end_ahead((0, -14), behinds)
    approach = None if ahead is None else find_approach((0, -14), [ahead], Junctions.of(segments))

    assert (approach if approach is None or isinstance(approach, MatchingMeasure)
            else (approach.entry.segment.key, approach.entry.leaves_along)) == entry

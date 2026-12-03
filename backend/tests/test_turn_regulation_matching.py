"""交差点の手前の点の規制を写す照合（`domain/turn_regulation_matching.py`）。曲がる所の規制（指定方向外進行禁止）は守る交差点の入る区間と
禁止の出る区間へ写し、区間の終わりの規制（一時停止）は守る交差点の入る区間へ写す。

形は、配布の標識をストリートビューで読んだ標本を、交差点を原点・北を上にした局所の平面へ置き直したもの。規制地点は
入る道の上の交差点の手前にあり、北へ進む。派生の表への書き込みは`test_derive_traffic_regulations.py`、探索で禁止の曲がりを通らない
ことは`test_route_generation_behavior.py`が持つ。
"""

import pytest

from app.domain.map_matching import Segment
from app.domain.traffic_regulation import MatchingMeasure
from app.domain.turn_regulation_matching import Junctions, TurnMatch, guarded_junction, match_turn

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
#: 原点の十字路と、その西 30m のもう1つの十字路（頂点20）。2つを結ぶ道は西の十字路から東へ描く。
_TWO_CROSSES = [*_junction("S", "N", "E"), Segment("between", [(-30.0, 0.0), (0.0, 0.0)], 20, 0),
                Segment("W2-N", [(-30.0, 0.0), (-30.0, 30.0)], 20, 21), Segment("W2-S", [(-30.0, 0.0), (-30.0, -30.0)], 20, 22),
                Segment("W2-W", [(-30.0, 0.0), (-60.0, 0.0)], 20, 23)]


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
    # …15011（直進と左折のみ。T字路で左が無い）: 入る道の上の交差点の手前の点は、入る腕でなく直進を表す。入る道の上で
    # 交差点から離れた所にあっても、規制地点と交差点の間なら同じ。
    pytest.param(_junction("S", "N", "E"), (0, -20), [(0, -8)], ("S", True), {"E"}, id="15011-point-on-entry-road"),
    pytest.param(_junction(*_CROSS), (0, -28), [(0, -20), (-15, 0)], ("S", True), {"E"}, id="straight-point-far-down-the-entry-road"),
    # 規制地点が入る道から外れていても、入る道の上（道から`ON_ARM_M`の中）にあれば入る道が決まる。
    pytest.param(_junction(*_CROSS), (-9, -12), [(-15, 0)], ("S", True), {"N", "E"}, id="location-off-the-road"),
    # 指定する方向の点が腕の向きから大きく外れていても、腕の道の上にあればその腕を指す。
    pytest.param(_junction(*_CROSS), (0, -12), [(10, 12)], ("S", True), {"E", "W"}, id="point-off-the-bearing-on-the-road"),
    # 入る道の形が交差点の端で点を重ねていても、入る道の向きは重ならない先の点で読む。
    pytest.param([*_junction("N", "E", "W"), Segment("S", [(0.0, 0.0), (0.0, 0.0), (0.0, -_ARM_M)], 0, 9)], (0, -15),
                 [(-15, 0)], ("S", True), {"N", "E"}, id="repeated-point-at-junction"),
    # 点の指す道が交差点へ入る向きだけの一方通行（通れる腕にならない）でも、点はその道に乗る。
    pytest.param([*_junction("S", "N", "E"), Segment("W", [(0.0, 0.0), (-_ARM_M, 0.0)], 0, 9, False, True)], (0, -14),
                 [(-20, 0), (0, 20)], ("S", True), {"E"}, id="point-on-a-one-way-road-into-the-junction"),
    # 左の腕の区間が短く（上下線へのつなぎ）、点は出る道のその先にある。
    pytest.param([*_junction("S", "N", "E"), Segment("W", [(0.0, 0.0), (-6.0, 0.0)], 0, 9),
                  Segment("W-beyond", [(-6.0, 0.0), (-_ARM_M, 0.0)], 9, 10)], (0, -14), [(-25, 0)], ("S", True), {"N", "E"},
                 id="point-beyond-a-short-arm"),
    # 出る向きに走れない腕（交差点へ入る向きだけの一方通行）は、禁止の腕にしない。
    pytest.param([*_junction("S", "N", "W"), Segment("E", [(0.0, 0.0), (_ARM_M, 0.0)], 0, 9, False, True)], (0, -15),
                 [(-15, 0)], ("S", True), {"N"}, id="prohibited-arm-one-way-inward"),
    # 両端が交差点に着く輪の区間の片端だけを指すと、もう片端も同じ区間なので禁止にしない（当たりの出る区間は向きを持たない）。
    pytest.param([*_junction("S", "N", "E"), Segment("loop", [(0.0, 0.0), (-_ARM_M, 0.0), (-_ARM_M, _ARM_M), (0.0, 0.0)], 0, 0)],
                 (0, -15), [(-15, 0)], ("S", True), {"N", "E"}, id="loop-segment-pointed-at-one-end"),
])
def test_a_turn_regulation_prohibits_turns_from_the_entry_into_exits_not_on_its_points(
        segments: list[Segment], location: tuple[float, float], exits: list[tuple[float, float]],
        entry: tuple[str, bool], prohibited: set[str]):
    match = match_turn(location, [], exits, Junctions.of(segments))

    assert isinstance(match, TurnMatch)
    assert [(arm.segment.key, arm.leaves_along) for arm in match.approach.entries] == [entry]
    assert {arm.segment.key for arm in match.prohibited} == prohibited


@pytest.mark.parametrize(("segments", "exits", "measure"), [
    # …20984・…03238: 規制地点の乗る道が道路網に無く、近くに分かれ道が無い。
    pytest.param([Segment("road", [(-50, 0), (50, 0)], 1, 2)], [(-15, 0)], MatchingMeasure.NO_JUNCTION, id="no-junction"),
    # 交差点に、規制地点の側から入る道が無い（規制地点は交差点の真横の道の延長に無い）。
    pytest.param(_junction("N", "E", "W"), [(-15, 0)], MatchingMeasure.NO_APPROACH, id="no-approach"),
    # 入る道が交差点から出る向きの一方通行で、規制地点から交差点へ走れない（禁止を作っても探索に効かない）。
    pytest.param([*_junction("N", "E", "W"), Segment("S", [(0.0, 0.0), (0.0, -_ARM_M)], 0, 9, True, False)],
                 [(-15, 0)], MatchingMeasure.NO_APPROACH, id="entry-one-way-away"),
    # 点がどの腕の道の上にも無い（違う交差点か違う道を指しているおそれ）。点の1つでもそうなら、残りの点の腕だけを通れるとして塞ぐと、
    # 標識が通れるとする曲がりを塞ぎうる。
    pytest.param(_junction(*_CROSS), [(-20, 20)], MatchingMeasure.EXITS_OFF_ARMS, id="exit-between-arms"),
    pytest.param(_junction(*_CROSS), [(-15, 0), (-25, 50)], MatchingMeasure.EXITS_OFF_ARMS, id="one-point-off-the-arms"),
    # 点が入る道の上の、規制地点より交差点から遠い所にある（規制地点の後ろの交差点を見ている）。
    pytest.param(_junction(*_CROSS), [(0, -25)], MatchingMeasure.EXITS_OFF_ARMS, id="point-behind-the-sign"),
    # 点の指す道が交差点へ入る向きだけの一方通行で、交差点から出られない（通れる腕にすると、入る道が行き止まりになる）。
    pytest.param([*_junction("S", "N", "E"), Segment("W", [(0.0, 0.0), (-_ARM_M, 0.0)], 0, 9, False, True)],
                 [(-15, 0)], MatchingMeasure.NO_ALLOWED_EXIT, id="allowed-arm-one-way-inward"),
    # 直進を表す点があるのに、直進の腕が無い（T字路の突き当たり）。
    pytest.param(_junction("S", "E", "W"), [(0, 1), (-15, 0)], MatchingMeasure.NO_ALLOWED_EXIT, id="no-straight-arm"),
    # 点が入る道のほかの道の全部を指し、禁止する曲がりが無い。
    pytest.param(_junction("S", "N", "W"), [(0, 20), (-15, 0)], MatchingMeasure.NO_PROHIBITED_EXIT, id="no-prohibited-exit"),
])
def test_an_undetermined_shape_makes_no_prohibition(segments: list[Segment], exits: list[tuple[float, float]],
                                                    measure: MatchingMeasure):
    assert match_turn((0, -14), [], exits, Junctions.of(segments)) == measure


@pytest.mark.parametrize(("aheads", "prohibited"), [
    # 説明書の書き方: 交差点中央部の規制地点と、車両の進入方向の点。
    pytest.param([(0, -12)], {"N", "E"}, id="approach-point-on-the-entry-road"),
    # 進入方向の点が無いか、2本の道に乗ると、入る道が1つに決まらない。
    pytest.param([], MatchingMeasure.NO_APPROACH, id="without-approach-points"),
    pytest.param([(0, -12), (12, 0)], MatchingMeasure.NO_APPROACH, id="approach-points-on-two-roads"),
])
def test_a_turn_regulation_on_the_junction_enters_from_its_approach_point(aheads: list[tuple[float, float]],
                                                                           prohibited: set[str] | MatchingMeasure):
    """交差点に重なる規制地点（説明書の交差点中央部）は入る道を示さないので、進入方向の点が乗る道から入る。"""
    match = match_turn((1, 1), aheads, [(-15, 0)], Junctions.of(_junction(*_CROSS)))

    assert (match if isinstance(match, MatchingMeasure) else {arm.segment.key for arm in match.prohibited}) == prohibited


def test_only_the_nearest_junction_the_sign_guards_takes_the_prohibition():
    """規制地点（原点の十字路の南）の守る交差点は原点の十字路で、点がその腕の道に乗らなければ写さない。規制地点が西の十字路の東の腕の
    道の上にも乗り、点が西の十字路の北の道の上にあっても、西の十字路の曲がりは塞がない（遠い交差点へ写すと、規制地点の乗らない
    交差点の通れる曲がりを塞ぐ）。"""
    assert match_turn((0, -10), [], [(-30, 20)], Junctions.of(_TWO_CROSSES)) is MatchingMeasure.EXITS_OFF_ARMS


@pytest.mark.parametrize(("location", "aheads", "entries"), [
    # 停止線の位置の規制地点で、進入方向の点が無い: 規制地点が乗る道から一番近い交差点へ入る。
    pytest.param((0, -10), [], [("S", True)], id="on-the-entry-road"),
    pytest.param((10, -3), [], [("E", True)], id="beside-the-road"),
    pytest.param((-12, 2), [], [("between", False)], id="between-two-junctions-nearer-east"),
    pytest.param((-20, 2), [], [("between", True)], id="between-two-junctions-nearer-west"),
    # 進入方向の点は来る側の点: 規制地点が近い方の交差点を通り過ぎていれば、進む先の交差点へ入る。
    pytest.param((-20, 2), [(-5, 2)], [("between", True)], id="passed-junction-behind-the-sign"),
    # 入る道は、来る側の点が乗る道（規制地点が交差点の角の、交わる道の側にずれていても）。
    pytest.param((-9, -8), [(-9, -20)], [("S", True)], id="sign-at-the-corner-entered-from-its-approach-point"),
    # 交差点中央部の規制地点は、規制地点に重ならない進入方向の点が乗る道から入り、進入方向が2つならどちらからも入る。
    pytest.param((1, 1), [(1, 0), (0, -12)], [("S", True)], id="on-the-junction-entered-from-its-approach-point"),
    pytest.param((1, 1), [(0, -12), (12, 0)], [("S", True), ("E", True)], id="on-the-junction-with-two-approaches"),
    # 交差点中央部の規制地点で、進入方向の点が無いと、入る道が決まらない。
    pytest.param((1, 1), [], MatchingMeasure.NO_APPROACH, id="on-the-junction-without-approach-points"),
])
def test_a_stop_sign_enters_its_junction_from_where_vehicles_come(location: tuple[float, float], aheads: list[tuple[float, float]],
                                                                  entries: list[tuple[str, bool]] | MatchingMeasure):
    """一時停止は、停止線の位置か交差点中央部の規制地点と、車両の進入方向の点から、入る区間を決める（外れると、交差点の手前でない所や
    逆の向きに一時停止を数え、所要時間の待ちがずれる）。"""
    approach = guarded_junction(location, aheads, Junctions.of(_TWO_CROSSES), behind=True)

    assert (approach if isinstance(approach, MatchingMeasure)
            else [(arm.segment.key, arm.leaves_along) for arm in approach.entries]) == entries

"""線を局所の道路網の区間の並びへ写す（`domain/map_matching.py: LocalNetwork.match`）。

道路網は、東西の道 A（0〜100m・100〜200m の2区間）と、A の100m の点から北へ伸びる道 B と、A から離れた東の道 C。
見るのは、線が掛かる区間と長さ（区間の途中で始まる・終わる所は掛かる部分だけ）、曲がる線が交差点で曲がった先の区間を選ぶこと、
つながらない所で並びを切って前後を写すこと、候補の無い線は何も写さないこと。向きを持つ線は、点の並びの向きに、区間を走れる向きにだけ
辿ること。候補どうしを結ぶ道筋のうち、線から探す半径の帯の外へ出る区間は当てないこと。写した区間が段の違う別の道へ重なって
分かれたかの決め方（`stacked_apart`）。
"""

import pytest

from app.domain.map_matching import Level, LocalNetwork, MatchParams, Segment, stacked_apart

NETWORK = LocalNetwork([
    Segment("A1", [(0, 0), (100, 0)], 1, 2),
    Segment("A2", [(100, 0), (200, 0)], 2, 3),
    Segment("B", [(100, 0), (100, 100)], 2, 4),
    Segment("C", [(400, 0), (500, 0)], 5, 6),
])
PARAMS = MatchParams(radius_m=40, step_m=10, sigma_m=10, beta_m=10)


@pytest.mark.parametrize(("line", "covered"), [
    pytest.param([(10, 5), (190, 5)], {"A1": 90, "A2": 90}, id="2区間に沿う線は、区間の途中で始まり終わる所を掛かる部分だけ数える"),
    pytest.param([(10, 5), (95, 5), (95, 90)], {"A1": 90, "B": 90}, id="交差点で曲がる線は、曲がった先の区間を選ぶ"),
    pytest.param([(110, 5), (190, 5), (300, 5), (410, 5), (490, 5)], {"A2": 90, "C": 90},
                 id="つながらない所で並びを切り、前後を写す"),
    pytest.param([(1000, 1000), (1100, 1000)], {}, id="候補の無い線は何も写さない"),
])
def test_match_reports_the_length_covered_on_each_segment(line, covered):
    match = NETWORK.match(line, PARAMS)

    assert {key: round(length) for (key, way), length in match.covered_m.items() if way is None} == covered


#: 上下線: 東行きの片側 E（y=0）と西行きの片側 W（y=20）。形の向きが走れる向き。
DIVIDED = LocalNetwork([
    Segment("E", [(0, 0), (200, 0)], 1, 2, backward=False),
    Segment("W", [(200, 20), (0, 20)], 3, 4, backward=False),
])


@pytest.mark.parametrize(("network", "line", "covered"), [
    pytest.param(NETWORK, [(200, 5), (0, 5)], {("A2", False): 100, ("A1", False): 100},
                 id="両方向の道では、線の向きに辿った向きを返す（線の端が区間の端に乗っても、そこで折り返さない）"),
    pytest.param(DIVIDED, [(10, 10), (190, 10)], {("E", True): 180}, id="上下線の間の線は、線の向きに走れる片側へだけ写る"),
    pytest.param(DIVIDED, [(190, 10), (10, 10)], {("W", True): 180}, id="逆向きの線は、反対の片側へ写る"),
    pytest.param(LocalNetwork([Segment("E", [(0, 0), (200, 0)], 1, 2, backward=False)]), [(190, 5), (10, 5)], {},
                 id="走れない向きにしか辿れない線は写らない"),
])
def test_a_directed_line_follows_its_own_direction_along_ways_that_can_be_ridden_that_way(network, line, covered):
    match = network.match(line, PARAMS, directed=True)

    assert {at: round(length) for at, length in match.covered_m.items()} == covered


#: 東西の道 P（0〜100m）と Q（110〜200m）は直にはつながらず、P の東の端から南へ45m下りて東へ10m行き、北へ45m上がって Q の西の端へ
#: 着く遠回りの道（D1・D2・D3。計100m）でだけつながる。
DETOUR = LocalNetwork([
    Segment("P", [(0, 0), (100, 0)], 1, 2),
    Segment("D1", [(100, 0), (100, -45)], 2, 3),
    Segment("D2", [(100, -45), (110, -45)], 3, 4),
    Segment("D3", [(110, -45), (110, 0)], 4, 5),
    Segment("Q", [(110, 0), (200, 0)], 5, 6),
])


def test_the_path_between_candidates_is_not_hit_where_it_leaves_the_band_around_the_line():
    """P と Q の上の線は、P から Q へ遠回りの道を辿って並びを続けるが、線から探す半径（40m）の帯の外へ出る遠回りの道には当たらない。"""
    match = DETOUR.match([(10, 2), (190, 2)], PARAMS)

    assert {key for (key, _), length in match.covered_m.items() if length > 1} == {"P", "Q"}


GROUND, RAISED = Level(False, "下の道", None), Level(True, "高架の道", None)


@pytest.mark.parametrize(("raised", "level", "expected"), [
    pytest.param(Segment("U", [(0, 5), (100, 5)], 3, 4), RAISED, True, id="つながらない別の道の高架が真上を並走する"),
    pytest.param(Segment("U", [(0, 5), (100, 5)], 3, 4), Level(True, "下の道", None), False, id="同じ名前の道の橋は同じ道の続き"),
    pytest.param(Segment("U", [(0, 5), (100, 5)], 1, 4), RAISED, False, id="区間どうしでつながる高架は、線が道を上る所"),
    pytest.param(Segment("U", [(0, 50), (100, 50)], 3, 4), RAISED, False, id="探す半径（40m）より離れた高架は重ならない"),
    pytest.param(Segment("U", [(140, 5), (150, 5)], 3, 4), RAISED, False,
                 id="地面の区間のうち探す半径の中にある長さが、当てる割合（半分）に届かない高架は重ならない"),
    pytest.param(Segment("U", [(0, 5), (100, 5)], 3, 4), Level(True, None, None), True, id="名前の無い高架は別の道とみなす"),
])
def test_stacked_apart_finds_a_structure_and_another_road_on_the_ground_running_together(raised, level, expected):
    ground = Segment("G", [(0, 0), (100, 0)], 1, 2)

    assert stacked_apart([ground, raised], {"G": GROUND, "U": level}, 40, 0.5) is expected


@pytest.mark.parametrize(("ground", "raised", "expected"), [
    pytest.param(Level(False, None, "1"), Level(True, None, "2"), True, id="名前の無い道どうしは、路線番号が違えば別の道"),
    pytest.param(Level(False, None, "1"), Level(True, None, "1"), False, id="名前の無い道どうしは、路線番号が同じなら同じ道"),
    pytest.param(Level(False, "中原街道", "2"), Level(True, "首都高速2号目黒線", "2"), True,
                 id="名前のある道どうしは、路線番号が同じでも名前が違えば別の道"),
])
def test_stacked_apart_tells_roads_apart_by_name_then_by_route_number(ground, raised, expected):
    segments = [Segment("G", [(0, 0), (100, 0)], 1, 2), Segment("U", [(0, 5), (100, 5)], 3, 4)]

    assert stacked_apart(segments, {"G": ground, "U": raised}, 40, 0.5) is expected

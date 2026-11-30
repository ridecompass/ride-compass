"""線を局所の道路網の区間の並びへ写す（`domain/map_matching.py: LocalNetwork.match`）。

道路網は、東西の道 A（0〜100m・100〜200m の2区間）と、A の100m の点から北へ伸びる道 B と、A から離れた東の道 C。
見るのは、線が掛かる区間と長さ（区間の途中で始まる・終わる所は掛かる部分だけ）、曲がる線が交差点で曲がった先の区間を選ぶこと、
つながらない所で並びを切って前後を写すこと、候補の無い線は何も写さないこと。向きを持つ線は、点の並びの向きに、区間を走れる向きにだけ
辿ること。
"""

import pytest

from app.domain.map_matching import LocalNetwork, MatchParams, Segment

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

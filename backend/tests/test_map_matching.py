"""線を局所の道路網の区間の並びへ写す（`domain/map_matching.py: LocalNetwork.match`）。

道路網は、東西の道 A（0〜100m・100〜200m の2区間）と、A の100m の点から北へ伸びる道 B と、A から離れた東の道 C。
見るのは、線が掛かる区間と長さ（区間の途中で始まる・終わる所は掛かる部分だけ）、曲がる線が交差点で曲がった先の区間を選ぶこと、
つながらない所で並びを切って前後を写すこと、候補の無い線は何も写さないこと。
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

    assert {key: round(length) for key, length in match.covered_m.items()} == covered

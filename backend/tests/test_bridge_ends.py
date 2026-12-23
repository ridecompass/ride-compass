"""配信元が標高から取り除く橋の選び方（`bridge_ends.Network.of`）。国土地理院 技術資料 A1-No.310 第38条は、5m以上の道路橋と、
長さの条件の無い横断歩道橋を取り除くとする。捨てる範囲と直した断面は`test_derive_elevation.py`が見る。
"""

import numpy as np
import pytest

from app.batch.bridge_ends import BRIDGE, GROUND, Network


@pytest.mark.parametrize(("lengths", "footway", "removed"), [
    ([4.9], False, False),
    ([5.0], False, True),
    ([3.0, 3.0], False, True),
    ([3.0], True, True),
], ids=["5m未満の道路橋", "5mの道路橋", "つながって5m以上になる道路橋", "5m未満の歩道橋"])
def test_only_the_bridges_the_source_removes_are_treated_as_bridges(lengths, footway, removed):
    """一列に並ぶ橋の先に、地面の道が1本続く。取り除かれない橋は地面の道と同じに扱う。"""
    roads = len(lengths) + 1
    network = Network.of(np.repeat(np.arange(roads + 1), 2)[1:-1], np.zeros(2 * roads), np.array([*lengths, 50.0]), np.ones(roads, np.int32),
                         np.array([BRIDGE] * len(lengths) + [GROUND], np.int8), np.zeros(roads, np.bool_), np.zeros(roads, np.bool_),
                         np.full(roads, footway))
    assert network.kind.tolist() == [BRIDGE if removed else GROUND] * len(lengths) + [GROUND]

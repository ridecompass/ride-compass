"""橋の端の標高の決め方（`batch/bridge_ends.py`）。

断面は5mおきの標高で、先頭が橋の端。橋を取り除いた地面は橋の端で落ちるので、端の点だけが低い。
"""

import math

import numpy as np
import pytest

from app.batch.bridge_ends import BridgeEnds, GroundRoad, Span, step_end

NORTH, EAST, SOUTH, WEST = 0.0, math.pi / 2, math.pi, -math.pi / 2


@pytest.mark.parametrize(("elevation_m", "to_structure", "end_m"), [
    ([6, 10, 10, 10, 10, 10, 10], False, 10.0),
    ([6, 10, 10.5, 11, 11.5, 12, 12.5], False, 9.5),
    ([6, 10, 9.5, 9, 8.5, 8, 7.5], False, 10.5),
    ([10, 11, 12, 13, 14, 15, 16], False, None),
    ([10, 9, 8, 7, 6, 5, 4], False, None),
    ([6, 10, 10], False, 10.0),
    ([6, 8, 10], False, None),
    ([6, 10, 10, 10, 6], True, 10.0),
], ids=["先が平ら", "先も登る", "先は下る", "同じ坂が続く", "端から下る", "短い道で登りが止まる", "短い道で登り続ける", "次の橋の段差がある"])
def test_a_bridge_end_takes_the_grade_of_the_road_beyond_the_step(elevation_m, to_structure, end_m):
    """端の標高は、段差の終わりから外側の道の勾配で延ばした値。段差と本当の坂を分けられない端は決めない。"""
    found = step_end(5.0 * np.arange(len(elevation_m)), np.array(elevation_m, dtype=float), to_structure=to_structure)
    assert (None if found is None else found.at(0)) == pytest.approx(end_m)


def _road(way_id: int, node: int, far: int, elevation_m: list[float], heading: float) -> GroundRoad:
    z = np.array(elevation_m, dtype=float)
    return GroundRoad(edge=(way_id, 0), from_start=True, node=node, far=far, length_m=5.0 * (len(z) - 1), spacing_m=5.0, elevation_m=z,
                      leaving_rad=heading, arriving_rad=heading, steepest=float(np.abs(np.diff(z)).max()) / 5.0, follow=True)


@pytest.mark.parametrize(("bridge_m", "tolerance_m", "raised", "rejected"), [
    (100.0, 0.3, {1: 10.0, 2: 10.0}, 0), (4.0, 0.3, {}, 1), (100.0, 5.0, {}, 0),
], ids=["長い橋", "橋が段差より急になる", "段差が揺れの範囲"])
def test_the_nodes_up_to_the_end_of_the_step_are_raised_unless_the_bridge_becomes_steeper(bridge_m, tolerance_m, raised, rejected):
    """東へ渡った橋の端（頂点1）の先は、段差の途中の交差点（頂点2）をまっすぐ越えて平らになる。端と交差点が同じ高さになり、
    交差点の脇道も、その道の段差の終わりまで引き直す。橋の向こうの端（頂点9。6m）は動かない。"""
    roads = {1: [_road(11, 1, 2, [6, 7], EAST)],
             2: [_road(12, 2, 3, [7, 10, 10, 10, 10, 10, 10], EAST), _road(13, 2, 4, [7, 9, 9, 9, 9, 9, 9], SOUTH)]}
    ends = BridgeEnds(roads=roads, arriving_rad={1: [EAST]}, spans=lambda node: [Span(far=9, length_m=bridge_m, observed_m=6.0, elevation_m=6.0)],
                      structure_nodes=frozenset({1, 9}), replaced={}, ramp_m=50.0, tolerance_m=tolerance_m)

    nodes, ramps, undone = ends.raise_ends()

    assert nodes == pytest.approx(raised)
    assert undone == rejected
    assert ramps == ({((11, 0), True): (5.0, 10.0), ((12, 0), True): (5.0, 10.0), ((13, 0), True): (5.0, 9.0)} if raised else {})

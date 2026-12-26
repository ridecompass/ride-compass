"""`domain/loop_routing.py`——周回の形の測り。

入口は`loop_shape`。出発地を1つの頂点に置いた正多角形の周回では、遠さと囲む面積が正多角形の公式の値になり、同じ道を戻る往復では
何も囲まず、遠さが一番遠い所までの道のりの比になることを、hypothesis で任意の形について確かめる。
値が外れると、生成のログで周回が往復の形からどれだけ離れたかを読み違え、形の族の境の値を誤って決める。

ここで見ないもの:
- 経路の頂点と全長・同じ道を2度走る割合を探索の結果から組むこと → `test_route_generation_behavior.py`等の生成のテスト
"""

import math

import numpy as np
import pytest
from hypothesis import given
from hypothesis import strategies as st

from app.domain.geo import KM_PER_DEGREE_LATITUDE, km_per_degree_longitude
from app.domain.loop_routing import loop_shape

_LAT0, _LON0 = 35.75, 139.74


def _to_degrees(east_km: np.ndarray, north_km: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    return _LAT0 + north_km / KM_PER_DEGREE_LATITUDE, _LON0 + east_km / km_per_degree_longitude(_LAT0)


@given(sides=st.integers(min_value=3, max_value=64), radius_km=st.floats(min_value=0.5, max_value=8.0),
       turn=st.floats(min_value=0.0, max_value=2 * math.pi))
def test_regular_polygon_loop_matches_polygon_formulas(sides, radius_km, turn):
    # 出発地を頂点0に置き、中心のまわりを一周して出発地へ戻る正多角形。
    angles = turn + np.arange(sides + 1) * 2 * math.pi / sides
    east = radius_km * (np.cos(angles) - math.cos(turn))
    north = radius_km * (np.sin(angles) - math.sin(turn))
    perimeter_km = 2 * sides * radius_km * math.sin(math.pi / sides)
    area_km2 = sides * radius_km**2 * math.sin(2 * math.pi / sides) / 2
    farthest_km = 2 * radius_km * math.sin(math.pi * (sides // 2) / sides)

    shape = loop_shape(*_to_degrees(east, north), perimeter_km * 1000, repeated=0.0)

    # 遠さは球面の距離、面積は平面の近似で測るので、1% の差を許す。
    assert shape.reach == pytest.approx(farthest_km / perimeter_km, rel=0.01)
    assert shape.enclosed == pytest.approx(area_km2 / perimeter_km**2, rel=0.01)


@given(steps=st.lists(st.tuples(st.floats(min_value=-3.0, max_value=3.0), st.floats(min_value=-3.0, max_value=3.0)),
                      min_size=1, max_size=12).filter(lambda s: sum(math.hypot(e, n) for e, n in s) > 0.1),
       repeated=st.floats(min_value=0.0, max_value=1.0))
def test_out_and_back_encloses_nothing(steps, repeated):
    # 折れ線を行き、同じ頂点を逆にたどって戻る往復。
    east = np.cumsum([0.0, *(e for e, _ in steps)])
    north = np.cumsum([0.0, *(n for _, n in steps)])
    east, north = np.concatenate([east, east[-2::-1]]), np.concatenate([north, north[-2::-1]])
    length_km = 2 * sum(math.hypot(e, n) for e, n in steps)

    shape = loop_shape(*_to_degrees(east, north), length_km * 1000, repeated=repeated)

    assert shape.repeated == repeated
    assert shape.enclosed == pytest.approx(0.0, abs=1e-9)
    assert shape.reach == pytest.approx(float(np.hypot(east, north).max()) / length_km, rel=0.01)

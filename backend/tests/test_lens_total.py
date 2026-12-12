"""`domain/lens_total.py`——レンズの値の丸め（`round_lens_values`）と、段の境目の切り下げ（`lens_band_edges`）。

ここで見ないもの:
- 軸の物差しから段の境目を求めることと、地図の道が段に入ること → `test_region_lens.py`
- ルートの区間の値を丸める前の秒と長さから求めること → `test_route.py`
"""

from hypothesis import example, given
from hypothesis import strategies as st

from app.domain.lens_total import LENS_VALUE_DECIMALS, lens_band_edges, round_lens_values

STEP = 10.0 ** -LENS_VALUE_DECIMALS


@given(edge=st.floats(0.0, 10_000.0), shortfall=st.floats(-1_000.0, 0.49 * STEP))
@example(edge=12.35, shortfall=12.35 - 12.349999999999998)  # 境目と道の値が x.x5 の両側に割れる浮動小数の差
@example(edge=7.8, shortfall=1e-12)  # 刻みちょうどの境目のわずかに下の値
@example(edge=0.04, shortfall=0.0)  # 刻みの半分に届かない境目
def test_a_value_at_or_a_little_below_an_edge_reaches_the_cut_edge(edge, shortfall):
    """境目以上の値と、境目より刻みの半分足らずだけ小さく求まった値（作った1kmの道と本当の区間の浮動小数の差）は、丸めたあと
    切り下げた境目以上になる（地図はその道をその段以上で塗る）。境目のずれは1刻みより小さい。"""
    [cut] = lens_band_edges([edge]).tolist()

    assert float(round_lens_values(edge - shortfall)) >= cut
    assert abs(edge - cut) < STEP

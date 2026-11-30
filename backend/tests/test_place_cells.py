"""`domain/place_cells.py`——外接矩形の入る場所の升目と、範囲に重なりうる升目の引き方。

ここでは見ないもの:
- 道路網の区間を升目の順に並べること・範囲で切り出すこと → `test_road_network.py`
"""

import numpy as np
from hypothesis import example, given
from hypothesis import strategies as st

from app.domain.place_cells import cells_of, covering_cell_ranges

# 座標の単位（度の1e7倍）。日本の取込範囲ほどの広さと、升目の一番細かい段の1辺より小さい矩形から地方ほどの矩形まで。
lons = st.integers(min_value=1_220_000_000, max_value=1_460_000_000)
lats = st.integers(min_value=240_000_000, max_value=460_000_000)
sizes = st.one_of(st.integers(0, 20_000), st.integers(0, 50_000_000))
boxes = st.tuples(lons, lats, sizes, sizes)


@given(rectangles=st.lists(boxes, min_size=1, max_size=30), query=boxes)
@example(rectangles=[(1_390_000_000, 350_000_000, 0, 0)], query=(1_390_000_000, 350_000_000, 0, 0))  # 点どうしが重なる
# 一番細かい段の升目から東の升目へはみ出した矩形の、はみ出した所だけを読む範囲
@example(rectangles=[(1_390_001_000, 350_000_000, 2_000, 0)], query=(1_390_003_000, 350_000_000, 0, 0))
def test_every_rectangle_overlapping_a_range_is_in_a_cell_the_range_reads(rectangles, query):
    """範囲に重なる外接矩形の升目は、範囲が読む升目のどれか——外れると、範囲の切り出しが重なる区間を取りこぼし、地図の線や
    経路の探索の範囲から道が消える。"""
    min_lon, min_lat, width, height = (np.array(column, dtype=np.int64) for column in zip(*rectangles, strict=True))
    max_lon, max_lat = min_lon + width, min_lat + height
    keys, _ = cells_of(min_lon, min_lat, max_lon, max_lat)
    low_lon, low_lat, query_width, query_height = query
    high_lon, high_lat = low_lon + query_width, low_lat + query_height

    unique = np.unique(keys)
    read = set(unique[covering_cell_ranges(low_lon, low_lat, high_lon, high_lat, unique)].tolist())

    overlapping = (min_lon <= high_lon) & (max_lon >= low_lon) & (min_lat <= high_lat) & (max_lat >= low_lat)
    assert set(keys[overlapping].tolist()) <= read


"""`domain/region.py`——緯度経度の矩形と、XYZタイル（Web Mercator）との行き来。

入口は`BoundingBox`・`bbox_covering_points`・`tile_bounds_lonlat`・`tile_bounds_3857`・
`tiles_covering_bbox`。期待値はWeb Mercatorの公開の定義（WGS84の長半径6378137m・緯度の限界±85.0511度）と、
地球を半径6371kmの球とみなした距離から書き、実装の定数を掛け戻さない。

ここで見ないもの:
- `tile_position`が地点を正しいタイルの位置へ写すこと → 標高の引き方（`test_dem_elevation.py`）
- 矩形の緯度経度の範囲（±90・±180）は`Field`の宣言が持つ
"""

import math

import pytest
from hypothesis import given
from hypothesis import strategies as st
from pydantic import ValidationError

from app.domain.geo import LatLonPoint
from app.domain.region import (
    BoundingBox,
    SearchReach,
    bbox_covering_points,
    tile_bounds_3857,
    tile_bounds_lonlat,
    tiles_covering_bbox,
)

WGS84_SEMI_MAJOR_AXIS_M = 6378137.0
KM_PER_DEGREE_ON_A_6371KM_SPHERE = 2 * math.pi * 6371.0 / 360


def box(min_lat: float, min_lon: float, max_lat: float, max_lon: float) -> BoundingBox:
    return BoundingBox(min_latitude=min_lat, min_longitude=min_lon, max_latitude=max_lat, max_longitude=max_lon)


# --- BoundingBox ---


@pytest.mark.parametrize(
    ("corners", "message"),
    [
        ((35.0, 139.0, 35.0, 139.1), "緯度はmin < maxが必要です"),
        ((35.0, 139.0, 35.1, 139.0), "経度はmin < maxが必要です"),
    ],
)
def test_a_box_with_empty_sides_is_rejected(corners, message):
    with pytest.raises(ValidationError, match=message):
        box(*corners)


# --- SearchReach ---


def test_a_reach_between_two_places_is_the_ellipse_a_route_of_that_length_stays_in():
    """東西に離れた2点の間では、横へは余裕の長さまで、2点の先へはそれより短くしか届かない。矩形の隅は入らない。"""
    west, east = LatLonPoint(35.0, 139.0), LatLonPoint(35.0, 139.2)
    apart_km, beyond_km = 0.2 * KM_PER_DEGREE_ON_A_6371KM_SPHERE * math.cos(math.radians(35.0)), 10.0
    past_km = (math.hypot(2 * beyond_km, apart_km) - apart_km) / 2
    reach = SearchReach.of([west, east], beyond_km)

    def covers(north_km, east_km):
        return bool(reach.covers(35.0 + north_km / KM_PER_DEGREE_ON_A_6371KM_SPHERE, 139.0 + east_km / (apart_km / 0.2)))

    assert covers(beyond_km * 0.98, apart_km / 2) and not covers(beyond_km * 1.02, apart_km / 2)
    assert covers(0.0, -past_km * 0.98) and not covers(0.0, -past_km * 1.02)
    assert not covers(beyond_km * 0.9, -beyond_km * 0.9)


def test_a_reach_holds_the_places_moved_to_the_roads_only_while_the_whole_route_still_fits():
    west, east, moved = LatLonPoint(35.0, 139.0), LatLonPoint(35.0, 139.2), LatLonPoint(35.002, 139.2)
    reach = SearchReach.of([west, east], 10.0)

    assert reach.holds([west, moved], 9.0)
    assert not reach.holds([west, moved], 9.99)


# --- bbox_covering_points ---


def test_the_margin_extends_every_side_by_about_that_many_kilometers_converting_longitude_at_the_mean_latitude():
    covering = bbox_covering_points([LatLonPoint(30.0, 139.0), LatLonPoint(40.0, 140.0)], margin_km=10.0)

    km_per_degree_longitude = KM_PER_DEGREE_ON_A_6371KM_SPHERE * math.cos(math.radians(35.0))
    assert (30.0 - covering.min_latitude) * KM_PER_DEGREE_ON_A_6371KM_SPHERE == pytest.approx(10.0, rel=0.01)
    assert (covering.max_latitude - 40.0) * KM_PER_DEGREE_ON_A_6371KM_SPHERE == pytest.approx(10.0, rel=0.01)
    assert (139.0 - covering.min_longitude) * km_per_degree_longitude == pytest.approx(10.0, rel=0.01)
    assert (covering.max_longitude - 140.0) * km_per_degree_longitude == pytest.approx(10.0, rel=0.01)


# --- tile_bounds_lonlat・tile_bounds_3857 ---


def mercator_m(longitude: float, latitude: float) -> tuple[float, float]:
    """EPSG:3857の順変換（球面メルカトル）。"""
    return (
        WGS84_SEMI_MAJOR_AXIS_M * math.radians(longitude),
        WGS84_SEMI_MAJOR_AXIS_M * math.log(math.tan(math.pi / 4 + math.radians(latitude) / 2)),
    )


def tiles_at(min_zoom: int, max_zoom: int):
    return st.integers(min_value=min_zoom, max_value=max_zoom).flatmap(
        lambda z: st.tuples(st.just(z), st.integers(0, 2**z - 1), st.integers(0, 2**z - 1))
    )


tiles = tiles_at(0, 18)


@given(tile=tiles)
def test_the_lonlat_and_meter_bounds_of_a_tile_are_the_same_area(tile):
    lonlat = tile_bounds_lonlat(*tile)
    west, south, east, north = tile_bounds_3857(*tile)

    assert mercator_m(lonlat.min_longitude, lonlat.min_latitude) == pytest.approx((west, south), abs=1e-3)
    assert mercator_m(lonlat.max_longitude, lonlat.max_latitude) == pytest.approx((east, north), abs=1e-3)


# --- tiles_covering_bbox ---


def test_a_box_reaching_beyond_the_mercator_limits_stops_at_the_edge_of_the_world():
    assert sorted(tiles_covering_bbox(box(-90.0, -180.0, 90.0, 180.0), 1)) == [(0, 0), (0, 1), (1, 0), (1, 1)]


boxes_in_japan = st.tuples(
    st.floats(min_value=20.0, max_value=46.0),
    st.floats(min_value=0.001, max_value=1.0),
    st.floats(min_value=122.0, max_value=154.0),
    st.floats(min_value=0.001, max_value=1.0),
).map(lambda t: box(t[0], t[2], t[0] + t[1], t[2] + t[3]))


@given(bbox=boxes_in_japan, z=st.integers(min_value=8, max_value=15))
def test_the_tiles_are_exactly_the_block_of_tiles_the_box_touches(bbox, z):
    covering = tiles_covering_bbox(bbox, z)

    xs = sorted({x for x, _ in covering})
    ys = sorted({y for _, y in covering})
    assert len(covering) == len(xs) * len(ys)
    assert xs == list(range(xs[0], xs[-1] + 1)) and ys == list(range(ys[0], ys[-1] + 1))
    # 四隅はどれも、覆うタイルのどれかの中（境目を含む）にある。
    for latitude in (bbox.min_latitude, bbox.max_latitude):
        for longitude in (bbox.min_longitude, bbox.max_longitude):
            assert any(tile_bounds_lonlat(z, x, y).contains(LatLonPoint(latitude, longitude)) for x, y in covering)
    # 四方の端の列・行は、どれも矩形に触れている（余分な列・行が無い）。境目の上の点は東・南のタイルに入る。
    north_west, south_east = tile_bounds_lonlat(z, xs[0], ys[0]), tile_bounds_lonlat(z, xs[-1], ys[-1])
    assert north_west.max_longitude > bbox.min_longitude and south_east.min_longitude <= bbox.max_longitude
    assert north_west.min_latitude < bbox.max_latitude and south_east.max_latitude >= bbox.min_latitude

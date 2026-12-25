"""`domain/route.py`——区間（交差点の間）を`SEGMENT_BIN_DISTANCE_KM`ごとのビンへ束ねる`aggregate_segments_into_bins`と、
区間の続く坂の斜度と平均勾配。

入口は`aggregate_segments_into_bins`（ビンの地図のレンズと同じ量も）・`steepest_signed_percent`・`facts_of_edges`（点ごとの勾配）。
応答の型（`RouteCandidate`等）の検証はPydanticが持つ。

ここで見ないもの:
- 区間の値をコスト配列から読んで区間を組み立てること、区間とビンと候補の代償の秒の内訳 → `test_route_generation_segments.py`
"""

from bisect import bisect_right
from functools import partial

import pytest
from hypothesis import given
from hypothesis import strategies as st

from app.domain import route
from app.domain.attributes import ElevationAttribute
from app.domain.graph import LeanEdge
from app.domain.lens_total import lens_band_edges
from app.domain.route import EdgeSegment, RouteSegmentDetail
from app.domain.route_line import concat_edge_geometries

WIDTH = route.SEGMENT_BIN_DISTANCE_KM


def _segments(distances: list[float], **fields_per_segment) -> list[EdgeSegment]:
    """東へ一直線に連なる区間。`fields_per_segment`は名前 → 区間ごとの値の並び。"""
    segments = []
    for i, distance in enumerate(distances):
        segments.append(EdgeSegment(
            start_latitude=35.0, start_longitude=139.0 + i * 0.01,
            end_latitude=35.0, end_longitude=139.0 + (i + 1) * 0.01,
            distance_km=distance,
            **({"length_m": distance * 1000, "geometry": None, "point_distances_m": None, "point_grades_percent": None,
                "sustained_gradient_percent": None, "average_gradient_percent": None, "estimated_arrival_time": "2026-09-22T08:10:00+09:00",
                "axis_seconds": {}, "preferred_seconds": 0.0, "avoided_seconds": 0.0, "ride_band_seconds": 0.0,
                "deciding_row": None,
                "road_classes": {}, "regulations": (), "regulation_margin": False, "stops": {}, "elevation_gain_m": None}
               | {name: values[i] for name, values in fields_per_segment.items()}),
        ))
    return segments


def _binned(segments: list[EdgeSegment]) -> list[RouteSegmentDetail]:
    """区間をビンへ束ねる。"""
    return route.aggregate_segments_into_bins(segments, route.route_bin_slices([s.distance_km for s in segments]))


def test_a_bin_sums_the_length_and_the_seconds_of_the_roads_whose_avoidance_changed_the_cost_per_deciding_row():
    """避け方の倍率が秒を足し引きした道だけを、倍率を決めた行ごとに、ビンで最初に通る順に並べる。倍率が秒を変えない道（行に当たらない・
    足し引きが0）は出さない。"""
    primary, cycleway = ("highway.primary", "slight_avoid"), ("highway.cycleway", "slight_prefer")
    [bin_] = _binned(_segments(
        [0.1, 0.1, 0.1, 0.1, 0.1],
        deciding_row=[primary, None, cycleway, primary, primary],
        avoided_seconds=[10.0, 0.0, 0.0, 5.0, 0.0],
        preferred_seconds=[0.0, 0.0, -3.0, 0.0, 0.0],
    ))

    assert [(s.row_key, s.level, s.distance_km, s.seconds) for s in bin_.avoidance_stretches] == [
        ("highway.primary", "slight_avoid", 0.2, 15.0),
        ("highway.cycleway", "slight_prefer", 0.1, -3.0),
    ]


def test_a_short_road_is_painted_from_its_seconds_and_length_before_rounding():
    """50mの道の線の値（地図のレンズと同じ量）は、丸める前の秒と長さから求める。丸めた秒（0.1秒）と距離（10m）から求めると
    1kmあたり1秒近くずれ、本当の値が境目ちょうどの道が1つ下の色になる。"""
    seconds, length_m = 0.307, 49.6
    [bin_] = _binned(_segments([0.05], length_m=[length_m], axis_seconds=[{"axis_a": seconds}]))

    assert bin_.lens_seconds_per_km is not None
    edges = lens_band_edges([seconds / (length_m / 1000)]).tolist()
    assert bisect_right(edges, bin_.lens_seconds_per_km["axis_a"]) == 1, (bin_.lens_seconds_per_km, edges)


def test_a_bin_closes_as_soon_as_it_reaches_the_width_and_the_rest_stays():
    bins = _binned(_segments([WIDTH / 2, WIDTH / 2, 0.1]))

    assert [b.distance_km for b in bins] == [WIDTH, 0.1]


@given(distances=st.lists(st.floats(min_value=0.001, max_value=1.5), min_size=1, max_size=40))
def test_bins_cover_the_route_without_gaps_or_overlaps(distances):
    segments = _segments(distances)

    bins = _binned(segments)

    # 経路全体の距離が合う（ビンの距離は小数2桁へ丸めるので、1本あたりちょうど0.005まで違いうる。その境目の浮動小数の誤差の分を足す）。
    assert sum(b.distance_km for b in bins) == pytest.approx(sum(distances), abs=0.005 * len(bins) + 1e-9)
    # 最後のビンのほかは幅に届いている。
    assert all(b.distance_km >= WIDTH for b in bins[:-1])
    # ビンは途切れずに連なり、最初と最後は経路の両端。
    assert (bins[0].start_longitude, bins[-1].end_longitude) == (segments[0].start_longitude, segments[-1].end_longitude)
    for before, after in zip(bins, bins[1:]):
        assert (before.end_latitude, before.end_longitude) == (after.start_latitude, after.start_longitude)


@pytest.mark.parametrize(
    ("gain", "loss", "expected"),
    [
        pytest.param(8.0, 12.0, -12.0, id="下りのほうが急なら、登りがあっても下りを負の値で"),
        pytest.param(12.0, 8.0, 12.0, id="登りのほうが急なら登り"),
        pytest.param(0.0, 0.04, 0.0, id="丸めて0になる下りは0（-0にしない）"),
        pytest.param(None, 3.0, None, id="値が無ければ値が無い"),
    ],
)
def test_a_road_shows_the_steeper_of_its_climb_and_descent(gain, loss, expected):
    elevation = ElevationAttribute(edge_id="1:0:f", start_elevation_m=0.0, end_elevation_m=0.0, elevation_gain_m=0.0,
                                   elevation_loss_m=0.0, average_grade=None,
                                   steepest_gain_percent=gain, steepest_loss_percent=loss)

    # 文字の形まで比べる（-0.0は0.0と等しいが、画面に「-0%」と出る）。
    assert repr(route.steepest_signed_percent(elevation)) == repr(expected)


def test_the_grade_before_each_point_is_that_of_the_unrounded_profile_and_drops_what_the_steepest_slope_dropped():
    """区間の小窓の絵はこの値で坂を塗る。断面の間に形の点があっても同じ勾配で、標高の無い間と、道の一番急な坂を求めるときに
    読み違いとして外した間（一番急な坂より急な間）は値を持たない。最初の点に手前は無い。"""
    # 形の点は道の真ん中（位置0.5）と、断面の点の間（位置0.1）。
    edge = LeanEdge(edge_id="1:0:f", from_node_id="n0", to_node_id="n1", distance_m=100.0, osm_way_id=1, segment_index=0,
                    forward=True, geometry=[[0.0, 0.0], [0.0, 0.0001], [0.0, 0.0005], [0.0, 0.001]],
                    profile=((0.0, 10.0), (0.2, 10.66), (0.5, 8.86), (0.7, 20.0), (0.9, 20.04), (1.0, None)))
    attribute = ElevationAttribute(edge_id="1:0:f", start_elevation_m=0.0, end_elevation_m=0.0, elevation_gain_m=0.0,
                                   elevation_loss_m=0.0, average_grade=None, steepest_gain_percent=3.3, steepest_loss_percent=6.0)
    geometry, offsets, distances, grades = concat_edge_geometries([edge])

    [facts] = route.facts_of_edges([edge], (geometry["coordinates"], distances, offsets, grades), [attribute], [{}], [()])

    assert facts.point_distances_m == [0.0, 10.0, 20.0, 50.0, 70.0, 90.0, 100.0]
    assert facts.point_grades_percent == [None, 3.3, 3.3, -6.0, None, 0.2, None]


@pytest.mark.parametrize(
    ("sustained", "expected"),
    [
        pytest.param([12.0, -8.0], 12.0, id="登って下っても打ち消し合わない"),
        pytest.param([3.0, 8.0, -12.0], -12.0, id="下りのほうが急なら、登りがあっても下り"),
        pytest.param([None, 5.0], 5.0, id="値の無い区間は飛ばす"),
        pytest.param([None], None, id="値が無ければ値が無い"),
    ],
)
def test_a_bin_shows_the_steepest_slope_of_its_roads(sustained, expected):
    """区間の小窓の「最大」はこの値を出す。平均では登って下る区間が平坦に見える。ならす幅は道の断面の
    刻みが持つ（`test_elevation_values.py`）。"""
    [bin_] = _binned(_segments([0.1] * len(sustained), sustained_gradient_percent=sustained))

    assert bin_.sustained_gradient_percent == expected


@pytest.mark.parametrize(
    ("distances", "grades", "expected"),
    [
        pytest.param([0.1, 0.3], [4.0, -4.0], -2.0, id="道の距離で重みづける"),
        pytest.param([0.1, 0.1], [None, 3.0], 3.0, id="値の無い道は距離にも数えない"),
        pytest.param([0.1, 0.1], [-0.04, 0.0], 0.0, id="0へ丸まる下りは-0にしない"),
        pytest.param([0.1], [None], None, id="値が無ければ値が無い"),
    ],
)
def test_a_bin_shows_the_average_slope_of_its_roads_weighted_by_distance(distances, grades, expected):
    """区間の小窓の「平均」はこの値を出す。"""
    [bin_] = _binned(_segments(distances, average_gradient_percent=grades))

    assert repr(bin_.average_gradient_percent) == repr(expected)


def test_the_shape_of_a_bin_joins_the_segment_shapes_without_repeating_shared_points():
    """境界の点は経度・緯度で同じなら1つにする（前後の道で標高が違いうる）。点ごとの道のりと勾配も同じ点を落として並べる。"""
    bins = _binned(_segments(
        [0.1, 0.1, 0.1, 0.3],
        geometry=[
            {"type": "LineString", "coordinates": [[0.0, 0.0, 5.0], [1.0, 0.0, 6.0]]},
            None,  # 形の無い区間は飛ばす
            {"type": "LineString", "coordinates": [[1.0, 0.0, 6.5], [2.0, 0.0]]},
            {"type": "LineString", "coordinates": [[3.0, 0.0], [4.0, 0.0]]},  # 前と離れた区間はそのまま続ける
        ],
        point_distances_m=[[0.0, 100.0], None, [100.0, 200.0], [300.0, 600.0]],
        point_grades_percent=[[None, 1.0], None, [None, 2.0], [None, 3.0]],
    ))

    assert bins[0].geometry == {"type": "LineString", "coordinates": [
        [0.0, 0.0, 5.0], [1.0, 0.0, 6.0], [2.0, 0.0], [3.0, 0.0], [4.0, 0.0]]}
    assert bins[0].point_distances_m == [0.0, 100.0, 200.0, 300.0, 600.0]
    assert bins[0].point_grades_percent == [None, 1.0, 2.0, None, 3.0]


def test_a_bin_lists_the_road_classes_of_its_segments_joining_equal_neighbours_and_dropping_empty_ones():
    """道のりのグラフはビンの部分を距離の比で並べて帯を描く。隣どうしの同じ値をつながないと同じ色の帯に境ができ、
    距離0の部分を残すと幅の無い帯が呼び名の行に出る。"""
    stretch = route.RoadClassStretch
    bins = _binned(_segments(
        [0.1, 0.0, 0.2, 0.3],
        road_classes=[{"surface": "paved"}, {"surface": "gravel"}, {"surface": "paved"}, {"surface": None}],
    ))

    assert [b.road_classes for b in bins] == [
        {"surface": [stretch(distance_km=0.3, value="paved"), stretch(distance_km=0.3, value=None)]}]



def test_a_bin_shows_a_one_way_along_its_roads_once_and_each_crossing_regulation_by_its_place():
    """一方通行の道は区間ごとに当たるので、区間の数だけ並べると規制のタブも地図の番号の印も同じ規制で埋まる。間を置いて
    また当たる一方通行は別の道で、まとめるとその道に印も向きも出ない。交差点の規制は、同じ種類でも交差点ごとに地図の別の所を
    指すので別に出す。指す所の無い区間の規制は道の全体に効くので、間を置いてまた当たっても1行（2行並ぶと同じ行が2つ出る）。"""
    note = partial(route.RegulationNote, when="いつも", bearing_deg=90.0, exit_bearing_deg=None, followed=True)
    one_ways = [note(label="一方通行", place="edge", latitude=35.0, longitude=139.005 + i * 0.01) for i in range(5)]
    stops = [note(label="一時停止", place="edge_end", latitude=35.0, longitude=139.01 + i * 0.01) for i in range(2)]
    closed = route.RegulationNote(label="通行止め", when="いつも", place="edge", latitude=None, longitude=None, bearing_deg=None,
                                  exit_bearing_deg=None, followed=True)
    bins = _binned(_segments([0.1] * 5, regulations=[
        (one_ways[0], stops[0], closed), (one_ways[1], stops[1]), (one_ways[2], closed), (), (one_ways[4],)]))

    assert bins[0].regulations == [one_ways[1], stops[0], closed, stops[1], one_ways[4]]


_CLOSURE = route.RegulationNote(label="通行止め", when="いつも", place="edge", latitude=None, longitude=None, bearing_deg=None,
                                exit_bearing_deg=None, followed=True)
_ONE_WAY = partial(route.RegulationNote, label="一方通行", when="いつも", place="edge", latitude=35.0, bearing_deg=90.0,
                   exit_bearing_deg=None)


@pytest.mark.parametrize(("regulations", "expected"), [
    # 同じ規制が、同じ区間にも続く区間にも両方にある。
    ([(_CLOSURE, _CLOSURE.model_copy(update={"followed": False})), ()], [_CLOSURE]),
    ([(_CLOSURE.model_copy(update={"followed": False}),), (_CLOSURE,)], [_CLOSURE]),
    # 指す所の違う一方通行は、続く道に当たっても別の規制。
    ([(_ONE_WAY(longitude=139.005, followed=True),), (_ONE_WAY(longitude=139.015, followed=False),)],
     [_ONE_WAY(longitude=139.005, followed=True), _ONE_WAY(longitude=139.015, followed=False)]),
    # 出どころで当たる区間の範囲がずれても、重なる区間で同じなら1件。
    ([(_ONE_WAY(longitude=139.005, followed=True), _ONE_WAY(longitude=139.005, followed=False)),
      (_ONE_WAY(longitude=139.015, followed=True),), (_ONE_WAY(longitude=139.025, followed=True),)],
     [_ONE_WAY(longitude=139.015, followed=True)]),
    ([(_ONE_WAY(longitude=139.005, followed=False),), (_ONE_WAY(longitude=139.015, followed=False),),
      (_ONE_WAY(longitude=139.025, followed=True), _ONE_WAY(longitude=139.025, followed=False))],
     [_ONE_WAY(longitude=139.025, followed=True)]),
    # 重なる区間で向きが違えば、別の規制。
    ([(_ONE_WAY(longitude=139.005, followed=True), _ONE_WAY(longitude=139.005, bearing_deg=270.0, followed=False)), ()],
     [_ONE_WAY(longitude=139.005, followed=True), _ONE_WAY(longitude=139.005, bearing_deg=270.0, followed=False)]),
], ids=["同じ区間", "続く区間", "指す所が違う", "範囲がずれる", "参考が先に始まる", "向きが違う"])
def test_a_regulation_both_followed_and_referenced_is_one_followed_row(regulations, expected):
    """ルートが従う規制と同じ参考の規制は、ルートが従う1件にまとめる——両方を出すと、同じ規制が参考の札の有り無しで2行に並ぶ。
    同じでない規制は、続く道に当たっても別の行——1つにまとめると、片方の印が消えてルートが参考の規制に従っているように読める。"""
    bins = _binned(_segments([0.1] * len(regulations), regulations=regulations))

    assert bins[0].regulations == expected

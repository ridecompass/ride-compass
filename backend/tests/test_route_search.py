"""探索エンジンが呼ぶ domain の判断のうち、配列だけで確かめられる計算（`domain/route_search.py`と、
`domain/route.py`の形状・標高）。

- 表示値の部品（ジオメトリの連結・標高の集約）
- 候補の並びの鍵（長さの指定があれば1kmあたりの費用、無ければ費用）
- 途中の点の選びが使う長さの帯・並べ方・間隔
- 経路の区間ごとの時刻（`route_passages`）

ここでは見ないもの:

- 道路網から経路を作る一連の振る舞い → `test_route_generation_behavior.py`（公開の入口`RouteGenerator`から、小さな道路網で確かめる）。
  エンジンの途中状態（`RoadGraphContext`等）を手で組むテストはここに置かない——道路網の持ち方や
  組み立てを作り替えるたびに足場ごと書き直すことになり、振る舞いは何も守らない。
- レグごとの費用の配列の合成 → `test_leg_costs.py`。探索 → `test_routing.py`。候補の決まり → `test_route_rules.py`。
"""
import numpy as np
import pytest

from app.domain.graph import LeanEdge
from app.domain.route import elevation_gain
from app.domain.route_line import concat_edge_geometries
from app.domain.route_search import (
    LengthBand,
    PER_KM_QUANTUM,
    candidate_order,
    order_by_cost_per_km,
    reverse_leg_assignment,
    route_passages,
    spaced_in_order,
)
from app.domain.leg_costs import LegCostArrays
from app.domain.geo import KM_PER_DEGREE_LATITUDE
from tests.route_world import evaluated_route


# --------------------------------------------------------------------------------------
# 架空の世界（本物の型を、そのテストが読む値だけ埋めて作る）
# --------------------------------------------------------------------------------------


def lean_edge(edge_id, *, geometry=None, profile=()):
    """探索用グラフの区間と同じく、`geometry`を省くと空のプレースホルダになる。端のNode・長さ・DBの区間の番号は
    ここを通るテストが読まないため、どの区間にも同じ値を入れる。"""
    return LeanEdge(
        edge_id=edge_id, from_node_id="n0", to_node_id="n1",
        geometry=[] if geometry is None else geometry, distance_m=100.0,
        osm_way_id=1, segment_index=0, forward=True, profile=profile,
    )


def draft(distance_km, duration_seconds, cost_seconds):
    """並びの鍵が読む距離・所要時間・費用だけを持つ候補。"""
    return evaluated_route(distance_km=distance_km, estimated_duration_seconds=duration_seconds, cost_seconds=cost_seconds)


# --------------------------------------------------------------------------------------
# ジオメトリの連結と境界点
# --------------------------------------------------------------------------------------


def test_concat_edge_geometries_offsets_slice_back_to_each_edge():
    """隣接Edgeの境界点を二重に持たせない（線が同じ点で折り返して見える）ため、境界の位置は座標列からは
    復元できない。offsetsが各Edgeの形状を切り出せ、点ごとの道のりは手前のEdgeの長さの和から積む。断面の無いEdgeの点は
    標高を持たない（[経度, 緯度]）。"""
    edges = [
        lean_edge("e1", geometry=[[35.0, 139.0], [35.1, 139.1], [35.2, 139.2]]),
        lean_edge("e2", geometry=[[35.2, 139.2], [35.3, 139.3]]),
    ]
    geometry, offsets, distances, _ = concat_edge_geometries(edges)
    coordinates = geometry["coordinates"]

    assert coordinates[offsets[0]:offsets[1] + 1] == [[139.0, 35.0], [139.1, 35.1], [139.2, 35.2]]
    assert coordinates[offsets[1]:offsets[2] + 1] == [[139.2, 35.2], [139.3, 35.3]]
    assert len(distances) == len(coordinates)
    assert (distances[0], distances[offsets[1]], distances[-1]) == (0.0, 100.0, 200.0)


def test_the_profile_points_are_inserted_into_the_line_with_their_elevation():
    """断面の点は線の上の同じ位置へ差し込まれ、標高を持つ（RFC 7946 の3つ目）。形の点の標高は前後の断面の点の間を直線に
    読み、前後のどちらかに標高が無ければ形の点は標高を持たない。道のりは道の中の位置×道の長さ。"""
    edge = lean_edge("e1", geometry=[[35.0, 139.0], [35.0, 139.002]],
                     profile=((0.0, 10.0), (0.25, 12.0), (0.5, None), (1.0, 20.0)))

    geometry, _, distances, _ = concat_edge_geometries([edge])

    assert geometry["coordinates"] == [
        [139.0, 35.0, 10.0], [pytest.approx(139.0005), pytest.approx(35.0), 12.0],
        [pytest.approx(139.001), pytest.approx(35.0)], [139.002, 35.0, 20.0]]
    assert distances == [0.0, 25.0, 50.0, 100.0]


# --------------------------------------------------------------------------------------
# 標高の集約
# --------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("gains", "expected"),
    [
        ([10.0, np.nan, np.nan, 2.0], 12.0),  # 標高の無い区間は集計の母集団から外す
        ([np.nan, np.nan], None),  # 標高が1つも取れなかった経路は、0mではなく「取れなかった」として返す
    ],
)
def test_elevation_gain_sums_only_present_values(gains, expected):
    assert elevation_gain(np.array(gains)) == expected


# --------------------------------------------------------------------------------------
# レグ番号の振り直しと、候補の並び
# --------------------------------------------------------------------------------------


def test_reverse_leg_assignment_renumbers_as_well_as_reverses():
    """並びだけ反転すると、走り始めを帰着時刻の風で評価することになる。"""
    assert reverse_leg_assignment([0, 0, 0, 1, 1]) == [0, 0, 1, 1, 1]


def test_routes_of_a_set_distance_are_ordered_by_the_cost_per_km_and_the_others_by_the_cost():
    """長い周回（20km・費用4000秒）は短い周回（5km・費用1100秒）より費用の総量が多いが、1kmあたりでは少ない。長さの指定が
    あると候補の距離が目標の幅の中でばらつくので、総量で並べると短い候補が先頭に寄る。指定が無ければ費用の総量で並べる。"""
    long_loop, short_loop = draft(20.0, 3600.0, 4000.0), draft(5.0, 900.0, 1100.0)

    assert sorted([short_loop, long_loop], key=lambda c: candidate_order(c, per_km=True)) == [long_loop, short_loop]
    assert sorted([long_loop, short_loop], key=lambda c: candidate_order(c, per_km=False)) == [short_loop, long_loop]


def test_loops_count_the_time_as_well_as_the_penalty():
    """周回は1kmあたりの代償だけでなく、所要時間も入れた1kmあたりの費用で並べる（探索が最小にした費用と同じ考え方）。
    遅い周回（10km・所要時間3000秒・代償100秒）は代償が少ないが、速い周回（10km・1800秒・代償300秒）より費用が多い。"""
    slow, quick = draft(10.0, 3000.0, 3100.0), draft(10.0, 1800.0, 2100.0)

    assert sorted([slow, quick], key=lambda c: candidate_order(c, per_km=True)) == [quick, slow]


def test_a_loop_without_a_duration_goes_last():
    unknown, known = draft(10.0, None, 0.0), draft(10.0, 1800.0, 9000.0)

    assert sorted([unknown, known], key=lambda c: candidate_order(c, per_km=True)) == [known, unknown]


# --------------------------------------------------------------------------------------
# 経路の区間ごとの時刻
# --------------------------------------------------------------------------------------


def test_route_passages_start_each_edge_after_the_ride_and_the_waits_before_it():
    """区間へ入る時刻は、それまでに走った秒と曲がる待ちの和。区間の値は、その区間を走るレグの配列から読む。"""
    legs = [LegCostArrays(cost_lazy=np.array(cost), travel_seconds_lazy=np.array(seconds), forecast_index=None, judgement=None)
            for cost, seconds in (([11.0, 12.0, 13.0], [1.0, 2.0, 3.0]), ([21.0, 22.0, 23.0], [10.0, 20.0, 30.0]))]

    passages = route_passages(legs, [5.0, 7.0], [2, 0, 1], [0, 0, 1])

    assert [(p.elapsed_seconds, p.seconds, p.cost) for p in passages] == [(0.0, 3.0, 13.0), (8.0, 1.0, 11.0), (16.0, 20.0, 22.0)]


# --------------------------------------------------------------------------------------
# 途中の点の選び
# --------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("length_m", "inside"),
    [(18999.0, False), (19000.0, True), (21000.0, True), (21001.0, False), (np.nan, False)],
    ids=["below", "lower_end", "upper_end", "above", "unreachable"],
)
def test_a_length_is_in_the_band_from_the_lower_to_the_upper_end(length_m, inside):
    """目標20km±1km。帯の外の経路を返すと利用者の距離から外れる。届かない点（長さが無い）は帯に入らない。"""
    (got,) = LengthBand.from_km(20.0, 1.0).contains(np.array([length_m]))
    assert bool(got) is inside


def test_cost_per_km_order_treats_differences_below_the_quantum_as_ties():
    """1kmあたりの費用が刻み（`PER_KM_QUANTUM`）より小さく違う点は同点で、番号の順に並ぶ。刻みより大きく違えば費用の順。
    刻みより細かい差で並びが入れ替わると、同じ条件の生成で返る周回が実行ごとに変わる。"""
    length_m = np.array([1000.0, 1000.0, 1000.0])
    cost = np.array([100.0 + PER_KM_QUANTUM * 0.2, 100.0, 100.0 - PER_KM_QUANTUM * 2])
    order = order_by_cost_per_km(np.array([4, 7, 9]), cost, length_m)
    assert np.array([4, 7, 9])[order].tolist() == [9, 4, 7]


def test_points_nearer_than_the_separation_to_one_already_taken_are_skipped():
    """並びの先の点が優先で、飛ばした点の近くにあるだけの点は残る。"""
    north_km = np.array([0.0, 0.9, 1.8, 1.05])

    kept = spaced_in_order(35.0 + north_km / KM_PER_DEGREE_LATITUDE, np.full(4, 139.0), 1.0)

    assert kept.tolist() == [0, 2]

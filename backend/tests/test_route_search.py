"""探索エンジンが呼ぶ domain の判断のうち、配列だけで確かめられる計算（`domain/route_search.py`と、
`domain/route.py`の形状・標高、`domain/routing.py`の繋ぎ目の候補）。

対象は、入力を配列や値で直接与えられるもの。

- 表示値の部品（ジオメトリの連結・標高の集約と逆回りの付け替え・周回の向きの比較）
- 候補の並びの鍵（目的地の費用・周回の1kmあたりの代償の秒）
- 探索の部品（繋ぎ目の候補・中継点の帯と並べ方）
- 経路の区間ごとの時刻（`route_passages`）を、探索の木が同じ経路へ付けた所要時間と突き合わせる

ここでは見ないもの:

- 道路網から経路を作る一連の振る舞い（スナップ・周回・目的地・経由地・候補の選び方・区間の表示）
  → `test_route_generation_behavior.py`（公開の入口`RouteGenerator`から、小さな道路網で確かめる）。
  エンジンの途中状態（`RoadGraphContext`等）を手で組むテストはここに置かない——道路網の持ち方や
  組み立てを作り替えるたびに足場ごと書き直すことになり、振る舞いは何も守らない。
- 起点・終点の状態の引き方（CSR／遷移構造からの索引）→ 周回・目的地の経路が起点に戻る・目的地へ着くことで
  `test_route_generation_behavior.py`が通す。
- 標高属性の逆向き（`ElevationAttribute.reversed_as`）→ `test_attributes.py`。
- レグごとのコスト配列の合成（`domain/leg_costs.py`）→ `test_leg_costs.py`。
- 探索カーネル（`domain/routing.py`）・費用の合成（`domain/leg_costs.py`）・走行モデル
  （`domain/cycling_speed.py`）・風（`domain/wind.py`）・0次フィルタ（`domain/hard_filters.py`）
  → それぞれの持ち主のテストが持つ。

このファイルが組み立てて渡し、読むデータ型（探索構造・`EvaluatedRoute`等）は本物で作る——代役にしても
何も切り離せず、本物が変わったときに黙ってずれるだけになる。
"""


from dataclasses import replace

import numpy as np
import pytest

from app.domain.attributes import ElevationAttribute
from app.domain.graph import LeanEdge
from app.domain.route import (
    concat_edge_geometries,
    reverse_elevation_by_edge,
    elevation_gain,
)
from app.domain.route_search import (
    alternative_via_nodes,
    candidate_order,
    leg_of_edge_by_half,
    order_by_cost_per_km,
    PER_KM_QUANTUM,
    prefers_reverse,
    rank_by_pareto_layers,
    relay_band,
    retrace_penalized,
    return_length_ratios,
    distance_tolerance_km,
    reverse_leg_assignment,
    route_passages,
    transition_values_along,
    turnaround_band,
    turnaround_ring_m,
    turnaround_separation,
    two_relay_first_range_m,
    two_relay_firsts,
    two_relay_seconds,
    LengthBand,
)
from app.domain.leg_costs import LegCostArrays
from app.domain.routing import TurnExpandedTree, build_turn_expanded_tree
from app.domain.tree_paths import NodeJunction, add_terminal_candidate
from app.domain.geo import KM_PER_DEGREE_LATITUDE
from tests.tuning_fixture import TUNED, TUNING
from tests.route_world import evaluated_route
from tests.search_graph_world import LINE_EDGES, LINE_NODES, build_all, make_graph, state_index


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


def elevation(edge_id, **fields):
    """テストが名指さない欄は、端の標高と獲得・喪失標高は0m、勾配は値が取れなかった（None）として埋める。"""
    ends = {"start_elevation_m": 0.0, "end_elevation_m": 0.0, "elevation_gain_m": 0.0, "elevation_loss_m": 0.0}
    grades = dict.fromkeys(ElevationAttribute.model_fields.keys() - {"edge_id"} - ends.keys())
    return ElevationAttribute(edge_id=edge_id, **{**ends, **grades, **fields})


def turn_tree(state_count, *, node_cost, node_length_m, node_seconds, node_best_state):
    """一対全木。エンジンが読むのはNode側だけで、状態側を辿る経路の復元は各テストが差し替えるため、
    状態側はどの状態にも届いていない値（inf・NaN・-1）で埋める。"""
    return TurnExpandedTree(
        state_cost=np.full(state_count, np.inf),
        state_length_m=np.full(state_count, np.nan), state_seconds=np.full(state_count, np.nan),
        node_cost=np.asarray(node_cost, dtype=float), node_best_state=np.asarray(node_best_state, dtype=np.int64),
        node_length_m=np.asarray(node_length_m, dtype=float), node_seconds=np.asarray(node_seconds, dtype=float),
        predecessor=np.full(state_count, -1, dtype=np.int64),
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
    geometry, offsets, distances = concat_edge_geometries(edges)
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

    geometry, _, distances = concat_edge_geometries([edge])

    assert geometry["coordinates"] == [
        [139.0, 35.0, 10.0], [pytest.approx(139.0005), pytest.approx(35.0), 12.0],
        [pytest.approx(139.001), pytest.approx(35.0)], [139.002, 35.0, 20.0]]
    assert distances == [0.0, 25.0, 50.0, 100.0]


# --------------------------------------------------------------------------------------
# 標高の集約と、逆回りの区間への付け替え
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


def test_reverse_elevation_by_edge_pairs_the_path_in_reverse_order():
    """逆方向Edgeの並びは順方向の逆。対応がずれると別の坂の値が付く。"""
    forward_edges = [lean_edge("f1"), lean_edge("f2")]
    reverse_edges = [lean_edge("r2"), lean_edge("r1")]
    attributes = {"f2": elevation("f2", elevation_gain_m=1.0, elevation_loss_m=9.0)}

    result = reverse_elevation_by_edge(forward_edges, reverse_edges, attributes)

    assert set(result) == {"r2"}
    assert result["r2"].elevation_gain_m == 9.0


# --------------------------------------------------------------------------------------
# レグ番号の振り直しと、順方向／逆回りの採否
# --------------------------------------------------------------------------------------


def test_reverse_leg_assignment_renumbers_as_well_as_reverses():
    """並びだけ反転すると、走り始めを帰着時刻の風で評価することになる。"""
    assert reverse_leg_assignment([0, 0, 0, 1, 1]) == [0, 0, 1, 1, 1]


@pytest.mark.parametrize(
    ("weights", "expected"),
    [
        ([1.0, 1.0, 1.0, 1.0], [0, 0, 1, 1]),  # 半分ちょうどから始まる区間は復路
        ([1.0, 2.0, 1.0], [0, 0, 1]),  # 半分をまたぐ区間は往路
    ],
)
def test_leg_of_edge_by_half_switches_where_the_accumulated_weight_reaches_half(weights, expected):
    """境目がずれると、帰りの時刻の風で評価する区間が変わる。"""
    assert leg_of_edge_by_half(weights) == expected


@pytest.mark.parametrize(
    ("forward_cost", "reverse_cost", "picked"),
    [(500.0, 300.0, "reverse"), (400.0, 400.0, "forward")],
)
def test_prefers_reverse_takes_the_lower_cost(forward_cost, reverse_cost, picked):
    reverse = prefers_reverse(forward_cost, reverse_cost)

    assert ("reverse" if reverse else "forward") == picked


def test_retracing_a_preferred_road_is_penalized_as_much_as_a_plain_road_of_the_same_duration():
    """帰りに走り直す罰が、好む道（費用が所要時間の半分）で好まない道より小さいと、帰りが好む道を往復する。"""
    travel = np.array([60.0, 60.0])
    costs = np.array([60.0, 30.0])

    added = retrace_penalized(costs, travel, TUNED) - costs

    assert added[0] == added[1] > 0


def test_loops_are_ordered_by_the_cost_per_km_and_destinations_by_the_cost():
    """長い周回（20km・費用4000秒）は短い周回（5km・費用1100秒）より費用の総量が多いが、1kmあたりでは少ない。周回の一覧は
    距離の違う候補を並べるので、総量で並べると短い周回が常に先頭になる。目的地は同じ所へ着く候補どうしなので費用で並べる。"""
    long_loop, short_loop = draft(20.0, 3600.0, 4000.0), draft(5.0, 900.0, 1100.0)

    assert sorted([short_loop, long_loop], key=lambda c: candidate_order(c, loop=True)) == [long_loop, short_loop]
    assert sorted([long_loop, short_loop], key=lambda c: candidate_order(c, loop=False)) == [short_loop, long_loop]


def test_loops_count_the_time_as_well_as_the_penalty():
    """周回は1kmあたりの代償だけでなく、所要時間も入れた1kmあたりの費用で並べる（探索が最小にした費用と同じ考え方）。
    遅い周回（10km・所要時間3000秒・代償100秒）は代償が少ないが、速い周回（10km・1800秒・代償300秒）より費用が多い。"""
    slow, quick = draft(10.0, 3000.0, 3100.0), draft(10.0, 1800.0, 2100.0)

    assert sorted([slow, quick], key=lambda c: candidate_order(c, loop=True)) == [quick, slow]


def test_a_loop_without_a_duration_goes_last():
    unknown, known = draft(10.0, None, 0.0), draft(10.0, 1800.0, 9000.0)

    assert sorted([unknown, known], key=lambda c: candidate_order(c, loop=True)) == [known, unknown]


# --------------------------------------------------------------------------------------
# 経路の区間ごとの時刻
# --------------------------------------------------------------------------------------


def time_binned_leg(travel_bins, bin_seconds):
    """`route_passages`が読む秒の列とビンの幅だけを持つレグ。ほかの列は区間の表示が読むもので、ここでは空。"""
    travel_bins = np.asarray(travel_bins, dtype=float)
    return LegCostArrays(
        cost_lazy=travel_bins[0], travel_seconds_lazy=travel_bins[0],
        cost_bins_lazy=travel_bins, travel_bins_lazy=travel_bins, bin_seconds=bin_seconds,
        bin_times=(),
    )


def test_route_passages_reads_each_edge_in_the_time_bin_the_search_used():
    """曲がる待ちで次のビンへ押し出された時刻で区間の秒を引くと、表示の所要時間と風が、探索がその経路を
    選んだ根拠とずれる。"""
    lazy, statics, structure = build_all(make_graph(LINE_NODES, LINE_EDGES))
    structure = replace(structure, turn_seconds=np.full_like(structure.turn_seconds, 20.0))
    states = state_index(lazy)
    travel_bins = np.full((4, structure.state_count), 10.0)
    # 1つ目の区間を抜けるのは10秒（ビン0）で、曲がる待ちを足すと30秒（ビン2）になる。
    travel_bins[:, states["BC"]] = [10.0, 40.0, 70.0, 100.0]
    leg = time_binned_leg(travel_bins, bin_seconds=15.0)
    path = [states["AB"], states["BC"]]
    tree = build_turn_expanded_tree(
        structure, travel_bins, statics.edge_length_m, np.array([states["AB"]], dtype=np.int64),
        lazy.node_count, edge_seconds=travel_bins, bin_seconds=leg.bin_seconds, transition_cost=structure.turn_seconds
    )

    passages = route_passages(
        [leg], transition_values_along(structure.turn_seconds, structure.entries_along(path)), path, [0, 0]
    )

    assert passages[-1].elapsed_seconds + passages[-1].seconds == pytest.approx(tree.state_seconds[states["BC"]])


# --------------------------------------------------------------------------------------
# 目的地そのものを経由Nodeとする候補
# --------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("node_best_state", "expected"),
    [
        # 1つでも繋ぎ目側の値が残ると、1kmあたりの費用が別経路のコストと長さで求まる
        (3, (5.0, 60.0, 3, -1)),
        # 前向きの木が着いていなければ、繋ぎ目の値に触れない
        (-1, (999.0, 111.0, -1, 42)),
    ],
)
def test_add_terminal_candidate_copies_every_field_from_the_forward_tree(node_best_state, expected):
    junction = NodeJunction(
        cost=np.array([np.inf, 999.0]), length_m=np.array([0.0, 111.0]),
        forward_state=np.array([-1, -1], dtype=np.int64), backward_state=np.array([-1, 42], dtype=np.int64),
    )
    forward = turn_tree(
        4, node_cost=[0.0, 5.0], node_length_m=[0.0, 60.0], node_seconds=[0.0, 4.0],
        node_best_state=[-1, node_best_state],
    )

    add_terminal_candidate(junction, forward, 1)

    assert (junction.cost[1], junction.length_m[1], junction.forward_state[1], junction.backward_state[1]) == expected


# --------------------------------------------------------------------------------------
# 候補の並べ方と、折返し点を探す範囲
# --------------------------------------------------------------------------------------


def _ranked_ids(ids, distance, cost_per_km):
    """どの候補も道のり2kmで、1kmあたりの費用（所要時間と代償の和）が`cost_per_km`秒。"""
    order = rank_by_pareto_layers(
        np.array(ids), np.array(distance, dtype=float), 2 * np.array(cost_per_km, dtype=float),
        np.full(len(ids), 2000.0), max_items=10, max_examined=10, tuning=TUNED
    )
    return np.array(ids)[order].tolist()


def test_rank_puts_the_pareto_layer_before_the_cost():
    """遠回りして負荷を避けた候補（7）だけが上位を占めず、近くて負荷を通る候補（5）も一覧に残る。
    両方に負ける候補（9）は費用が真ん中でも後ろへ回る。"""
    assert _ranked_ids([5, 7, 9], [0.0, 2000.0, 2000.0], [50.0, 10.0, 30.0]) == [7, 5, 9]


def test_rank_treats_distances_within_the_calibrated_quantum_as_the_same():
    """距離の差が較正値の粒度に満たない候補は同じ距離とみなされ、費用だけで並ぶ。"""
    near = 0.4 * TUNING["search.pareto_distance_quantum_m"]

    assert _ranked_ids([5, 7, 9], [0.0, near, near], [50.0, 10.0, 30.0]) == [7, 9, 5]


def test_alternative_routes_are_at_most_the_calibrated_stretch_of_the_cost_of_the_best():
    """目的地への代わりの道は、最良路（費用1000秒）の費用の較正値の倍まで（ちょうどを含む）を候補にする。伸び率を長さで測ると、
    最良路と同じ長さでも費用のずっと高い道（避ける道・負荷の大きい道）が候補に残り、遠い道でも費用の近い道が落ちる。届かない
    経由Nodeは候補にしない。"""
    highest = 1000.0 * TUNING["search.alternative_max_cost_stretch"]

    best, alternatives = alternative_via_nodes(
        np.array([1000.0, highest, highest + 1.0, 1100.0]), np.array([True, True, True, False]), TUNED)
    assert (best, alternatives.tolist()) == (0, [0, 1])


def test_a_turnaround_closer_than_the_calibrated_separation_to_an_accepted_one_is_skipped():
    """採用済みの折返し点から較正値の間隔より近い点は採らず、離れた点は採る（近い点ばかり採ると、同じ方面の周回が並ぶ）。"""
    separation_km = TUNING["search.min_turnaround_separation_km"]
    lat = 35.0 + np.array([0.0, separation_km - 0.01, separation_km + 0.01]) / KM_PER_DEGREE_LATITUDE
    far_enough = turnaround_separation([1, 2, 3], lat, np.full(3, 139.0), 35.0, TUNED)

    assert (far_enough(2, [1]), far_enough(3, [1])) == (False, True)


def test_turnaround_ring_is_made_for_every_target_with_the_default_tolerance_and_estimate():
    """既定の許容の割合と周回の全長の見込みで、リングのどの往路から見込んだ全長も目標±許容に収まる。範囲が反転すると
    往路が見込みで全長を外れ、継いだ周回が距離の判定で落ちる。許容もリングも目標に比例するので、目標は1つで足りる。"""
    distance_km = 20.0
    return_min, return_max = return_length_ratios(TUNED)
    tolerance_km = distance_tolerance_km(distance_km, TUNED)

    lower_m, upper_m = turnaround_ring_m(distance_km, tolerance_km, TUNED)
    assert lower_m < upper_m
    assert lower_m * (1.0 + return_min) >= (distance_km - tolerance_km) * 1000.0 - 1e-6
    assert upper_m * (1.0 + return_max) <= (distance_km + tolerance_km) * 1000.0 + 1e-6


def test_turnaround_ring_is_centered_on_the_target_when_the_tolerance_is_too_narrow():
    """許容が見込みの幅より狭いと`[(目標-許容)/MIN, (目標+許容)/MAX]`が逆転し、折返し点が1つも見つからない。置き直す
    先は見込みの中央で割った目標±許容で、見込みの下限で割ると往路が長い側に偏り、周回のほとんどが長すぎて落ちる。
    既定の見込み1.8〜2.2で目標10km±0.1kmの往路は、9.9km÷2.0〜10.1km÷2.0。"""
    assert turnaround_ring_m(10.0, 0.1, TUNED) == pytest.approx((4950.0, 5050.0))


@pytest.mark.parametrize(("return_m", "in_band"), [(5000.0, True), (np.inf, False)], ids=["returns", "cannot_return"])
def test_a_turnaround_from_which_the_end_cannot_be_reached_is_not_in_the_band(return_m, in_band):
    """往路がリングに入っても、終点へ帰れない（一方通行の先等）点は帯に入らない。入ると、周回の見込みが求まらないまま
    見込みの順の先頭に並んでプールを埋め、組み立てがどれも帰りの道が無いで落ちて、周回が返らない。"""
    outbound_m = sum(turnaround_ring_m(10.0, 1.0, TUNED)) / 2

    (inside,) = turnaround_band(np.array([outbound_m]), np.array([return_m]), 10.0, 1.0, TUNED)
    assert bool(inside) is in_band


@pytest.mark.parametrize(
    ("outbound_m", "shortest_m", "in_band"),
    [
        (13900.0, 4000.0, True),  # 見込み19.1〜20.7km
        (13700.0, 4000.0, False),  # 下端18.9kmが目標−許容より短い
        (14100.0, 4000.0, True),  # 見込み19.3〜20.9km
        (14300.0, 4000.0, False),  # 上端21.1kmが目標＋許容より長い
        # 見込みの幅（帰り6km×0.4）が許容の幅より広いので、全長を見込みの中央（帰り×1.0）の1点で見る。
        # 中央20.5kmは入る（幅のままだと上端21.7kmで外れる）。中央21.5kmは、下端の20.3kmが入っても外れる
        (12500.0, 6000.0, True),
        (13500.0, 6000.0, False),
        (3000.0, np.nan, False),  # 終点へ届かない中継点
    ],
)
def test_relay_band_takes_relays_whose_whole_estimate_of_the_route_fits_the_distance(outbound_m, shortest_m, in_band):
    """目標20km±1km、前段2km。テストの較正値の周回の見込み1.8〜2.2で、全長の見込みは前段＋往路＋帰りの最短×0.8〜1.2。
    帯から外れた中継点を選ぶと、帰りを探したあとの距離フィルタで落ち、候補が減る。"""
    (inside,) = relay_band(2000.0, np.array([outbound_m]), np.array([shortest_m]), 20.0, 1.0, TUNED)
    assert bool(inside) is in_band


def test_cost_per_km_order_treats_differences_below_the_quantum_as_ties():
    """1kmあたりの費用が刻み（`PER_KM_QUANTUM`）より小さく違う点は同点で、番号の順に並ぶ。刻みより大きく違えば費用の順。
    刻みより細かい差で並びが入れ替わると、同じ条件の生成で返る周回が実行ごとに変わる。"""
    length_m = np.array([1000.0, 1000.0, 1000.0])
    cost = np.array([100.0 + PER_KM_QUANTUM * 0.2, 100.0, 100.0 - PER_KM_QUANTUM * 2])
    order = order_by_cost_per_km(np.array([4, 7, 9]), cost, length_m)
    assert np.array([4, 7, 9])[order].tolist() == [9, 4, 7]


@pytest.mark.parametrize(("outbound_side", "chosen"), [("below", False), ("lower", True), ("upper", True), ("above", False)])
def test_a_first_relay_of_two_is_taken_only_within_the_calibrated_range_of_the_target(outbound_side, chosen):
    """中継点2つの周回の1つ目は、往路の実距離が目標の較正値の割合の範囲（両端を含む）に入る点。外の点から組むと、
    3つの区間を継いだ全長が目標に届かないか越える。"""
    lower_m, upper_m = two_relay_first_range_m(20.0, TUNED)
    outbound_m = {"below": lower_m - 1.0, "lower": lower_m, "upper": upper_m, "above": upper_m + 1.0}[outbound_side]
    firsts = two_relay_firsts(
        np.array([3]), np.array([1000.0]), np.array([10000.0]), np.array([outbound_m]), np.array([35.0]),
        np.array([139.0]), 20.0, TUNED,
    )
    assert (firsts == [3]) is chosen


def test_first_relays_of_two_go_in_the_order_of_the_estimate_skipping_those_near_one_already_taken():
    """1つ目は見込みの1kmあたりの費用の安い順に並び、先に並べた点から直線で目標×較正値の割合より近い点は飛ばす。
    近い1つ目から組んだ周回は、同じ周回の変種にしかならない。"""
    distance_km = 20.0
    separation_km = distance_km * TUNING["search.two_relay_first_separation_ratio"]
    north_km = np.array([separation_km - 0.1, separation_km + 0.1, 0.0])
    outbound_m = np.full(3, sum(two_relay_first_range_m(distance_km, TUNED)) / 2)
    firsts = two_relay_firsts(
        np.array([1, 2, 3]), np.array([2000.0, 3000.0, 1000.0]), np.full(3, 10000.0), outbound_m,
        35.0 + north_km / KM_PER_DEGREE_LATITUDE, np.full(3, 139.0), distance_km, TUNED,
    )
    assert firsts == [3, 2]


def test_second_relays_go_in_the_order_of_the_estimate_of_the_three_legs_within_the_band():
    """2つ目は、往路・1つ目から2つ目・帰りの見込みの長さの和が帯（両端を含む）に入る点を、費用の和の1kmあたりの安い順に
    並べる。帯を外れる組・どこかの区間が届かない組を組み立てると、距離の判定で落ちるか探索が無駄になる。"""
    band = LengthBand.from_km(20.0, 1.0)
    ids = np.array([1, 2, 3, 4])
    middle_length_m = np.array([7000.0, band.lower_m - 13000.0, band.upper_m - 13000.0 + 1.0, 7000.0])
    seconds = two_relay_seconds(
        ids, 1000.0, 6000.0, np.array([1000.0, 500.0, 500.0, np.inf]), middle_length_m,
        np.full(4, 1000.0), np.full(4, 7000.0), band,
    )
    assert seconds.tolist() == [2, 1]

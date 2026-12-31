"""ルート生成のJITを、イメージの組み立てで焼く。"""

from types import SimpleNamespace
from typing import cast

import numpy as np

from app.domain.dead_ends import beyond_one_road
from app.domain.leg_costs import compile_leg_cost_kernels
from app.domain.road_costs import ClosedAhead, RoadCosts
from app.domain.road_network import RoadNetwork, transposed_rows
from app.domain.road_shapes import RoadShapes
from app.domain.route_finding import RoadMap, RouteSearch
from app.domain.route_rules import RouteRules
from app.domain.search_graph import build_lazy_road_graph, build_search_graph_statics
from app.domain.shortcut_costs import shortcuts_within
from app.domain.shortcut_shape import shortcut_columns
from app.domain.tuning import TUNING_PARAMETERS_BY_ID, Tuning
from app.domain.turn_structure import build_turn_expanded_structure, turn_cost

#: 焼く時に走らせる格子の、1辺の交差点の数と、区画の長さ（m）。焼いた結果はどちらの値にも依らない。周回が作れれば足りる。
_SIDE, _BLOCK_M = 13, 250.0


def compile_route_kernels() -> None:
    """ルート生成のJITを、小さな格子の街でルートを探してコンパイルする。

    `@njit(cache=True)`の結果はJITを定義したファイルの隣の`__pycache__`に残り、別のプロセスはそこから読む。イメージの組み立て
    （`backend/Dockerfile`）で呼び、入れ替えたコンテナの最初のルート生成がコンパイルを待たないようにする。コンパイルは引数の型だけを見て、
    値は結果に効かない。組み立てではDBの較正値を読めないので、宣言の全idに仮の値（1）を置いた束を渡す。
    """
    tuning = Tuning(dict.fromkeys(TUNING_PARAMETERS_BY_ID, 1.0))
    compile_leg_cost_kernels(tuning)
    # 道路網の配列は読むだけのメモリマップで、JITは読むだけの配列を別の型として焼く。
    for dtype in (np.float32, np.int16):
        matrix = np.zeros((2, 1), dtype=dtype)
        matrix.setflags(write=False)
        transposed_rows(matrix, np.array([0]))
    nodes = np.arange(_SIDE**2).reshape(_SIDE, _SIDE)
    start, end = (np.concatenate([some.ravel() for some in pair]) for pair in ((nodes[:, :-1], nodes[:-1]), (nodes[:, 1:], nodes[1:])))
    both, count = np.tile(np.arange(len(start)), 2), _SIDE**2
    graph = build_lazy_road_graph(np.concatenate([start, end]), np.concatenate([end, start]), count)
    edges, road = len(both), both[graph.edge_rows]
    x, y = np.arange(count) % _SIDE * _BLOCK_M, np.arange(count) // _SIDE * _BLOCK_M
    statics = build_search_graph_statics(graph, np.full(edges, _BLOCK_M), both)
    turns = build_turn_expanded_structure(
        statics, graph, np.zeros(edges), np.zeros(edges), np.zeros(edges, dtype=np.int64), turn_cost(tuning),
        np.full(count, -1, dtype=np.int32), np.zeros(count, dtype=np.int64), np.ones(count, dtype=np.int16), np.zeros(edges, dtype=np.bool_))
    cost = 1 + np.random.default_rng(0).random((1, edges))
    costs = RoadCosts(
        indptr=turns.indptr, target_state=turns.target_state, edge_from=turns.edge_from, edge_to=turns.edge_to, length_m=statics.edge_length_m,
        reverse_edge=statics.reverse_edge, cost=cost, seconds=cost, burden=cost, turn_cost=np.zeros((1, len(turns.target_state))),
        turn_seconds=turns.turn_seconds, turn_burden=turns.turn_seconds[None], momentum_seconds=np.zeros((1, len(turns.target_state))), uturn_cost=1.0, step_ends=np.zeros(0),
        closed=ClosedAhead.never())
    columns = shortcut_columns(graph.edge_from, graph.edge_to, road, x, y)
    for column in columns.values():
        column.setflags(write=False)
    network = cast(RoadNetwork, SimpleNamespace(**columns))
    ends = np.stack([graph.edge_from, graph.edge_to], axis=1).ravel()
    shapes = RoadShapes(x[ends], y[ends], np.arange(edges + 1) * 2)
    shapes.away_m(0.0, 0.0)
    begin, stop, goal = int(nodes[4, 4]), int(nodes[4, 7]), int(nodes[8, 8])
    dead = beyond_one_road(graph.edge_from, graph.edge_to, road, np.ones(edges, dtype=np.bool_), np.zeros(count, dtype=np.bool_), [begin])
    roads = RoadMap(shapes, lambda: shortcuts_within(network, np.arange(edges)), None, dead)
    for stops, target_m in (([begin, begin], 4000.0), ([begin, stop, begin], 4000.0), ([begin, goal], None)):
        RouteSearch(costs, roads, RouteRules(0.15, 80.0, 0.01), stops=stops, count=2, finish_gap=0.0, workers=2, stopped=lambda: False, showable=lambda count: None).routes(target_m)

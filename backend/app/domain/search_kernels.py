"""探索のJITを、イメージの組み立てで焼く。"""
from types import SimpleNamespace
from typing import cast

import numpy as np
from app.domain.connectivity import largest_strongly_connected_nodes, nodes_reached_without_retracing
from app.domain.geo import LatLonPoint
from app.domain.leg_costs import compile_leg_cost_kernels
from app.domain.road_network import RoadNetwork, transposed_rows
from app.domain.route_halves import LinkCells, LoopCandidate, LoopQueue
from app.domain.route_joining import join_at_nodes, well_travelled_nodes
from app.domain.route_rules import RoadUse, RouteRules
from app.domain.route_search import LengthBand
from app.domain.routing import Entries, PathSearch, Transitions, build_tree, shortest_lengths_to
from app.domain.search_graph import CsrGraphStructure, build_lazy_road_graph, build_search_graph_statics
from app.domain.shortcut_shape import shortcut_columns
from app.domain.shortcut_table import LightestCosts, ShortcutTable, links_between
from app.domain.tuning import TUNING_PARAMETERS_BY_ID, Tuning
from app.domain.turn_structure import build_turn_expanded_structure, turn_cost


def compile_search_kernels() -> None:
    """探索のJITを、最小の道路網で1回ずつ呼んでコンパイルする。
    探索が読む費用を組み立てるJIT（`domain/leg_costs.py: compile_leg_cost_kernels`）も併せて焼く。

    `@njit(cache=True)`の結果はJITを定義したファイルの隣の`__pycache__`に残り、別のプロセスはそこから読む。
    イメージの組み立て（`backend/Dockerfile`）で呼び、入れ替えたコンテナの最初のルート生成が
    コンパイルを待たないようにする。探索の入口が引数の型を揃える（`domain/search_graph.py: kernel_array`）ため、ここで
    作る入力は形が合えばよい。焼くのはここがPythonから呼ぶJITだけなので、本番の経路がPythonから呼ぶJITも
    ここで呼ぶものに限る（部品は探索の中へ展開し、Pythonからは素の関数を呼ぶ）。

    コンパイルは引数の型だけを見て、値は結果に効かない。イメージの組み立てではDBの較正値を読めないので、宣言の全idに仮の値
    （1）を置いた束を渡す。
    """
    tuning = Tuning(dict.fromkeys(TUNING_PARAMETERS_BY_ID, 1.0))
    lazy_graph = build_lazy_road_graph(np.array([0, 1]), np.array([1, 0]), 2)
    statics = build_search_graph_statics(lazy_graph, np.ones(2))
    largest_strongly_connected_nodes(statics.csr, np.ones(2, dtype=bool))
    nodes_reached_without_retracing(statics.csr, np.ones(2, dtype=bool), np.ones(2, dtype=bool), [0])
    structure = build_turn_expanded_structure(
        statics.csr, lazy_graph, np.zeros(2), np.zeros(2), np.zeros(2, dtype=np.int64), turn_cost(tuning),
        np.full(2, -1, dtype=np.int32), np.zeros(2, dtype=np.int64), np.ones(2, dtype=np.int16), np.zeros(2, dtype=np.bool_),
    )
    cost = np.ones(2)
    length_m = statics.edge_length_m
    edge_from, edge_to, node_count = lazy_graph.edge_from, lazy_graph.edge_to, lazy_graph.node_count
    every = Transitions.of(structure.indptr, structure.target_state, structure.turn_seconds)
    every.costs_along(np.array([0, 1]))
    slim = every.without_returning(edge_from, edge_to, statics.reverse_edge, np.ones(2, dtype=bool))
    entries = Entries.of(np.array([0]))
    before = build_tree(slim, cost, length_m, entries, edge_to, node_count)
    after = build_tree(slim.reversed, cost, length_m, Entries.of(np.array([1])), edge_from, node_count)
    before.path_to(0)
    shortest_lengths_to(statics.csr.arriving, edge_from, length_m, np.ones(2, dtype=bool), 0, 10.0)
    PathSearch(np.zeros(2), np.zeros(2), edge_to).shortest(every, cost, entries, 1, 0.0, bound=(np.zeros(2), 0.0), onward=(every, 1))
    join_at_nodes(np.array([1]), slim, edge_from, edge_to, length_m, 1.0, before, after)
    well_travelled_nodes(before, after, edge_from, edge_to, np.zeros(2), np.zeros(2), np.arange(2))
    _compile_loop_kernels(slim, statics.csr, edge_from, edge_to, length_m, cost)
    use = RoadUse.of(np.array([0.0, 0.01]), np.zeros(2), np.zeros(2), LatLonPoint(0.0, 0.0), 100.0)
    use.overlap_ratio(use)
    # 道路網の材料の行列は読むだけのメモリマップで、JITは読むだけの配列を別の型として焼く。
    for dtype in (np.float32, np.int16):
        matrix = np.zeros((2, 1), dtype=dtype)
        matrix.setflags(write=False)
        transposed_rows(matrix, np.array([0]))
    compile_leg_cost_kernels(tuning)


def _compile_loop_kernels(
    transitions: Transitions, csr: CsrGraphStructure, edge_from: np.ndarray, edge_to: np.ndarray, length_m: np.ndarray, cost: np.ndarray,
) -> None:
    """目標の長さの道を組むJIT（`domain/shortcut_table.py`・`domain/route_halves.py`）を、1度ずつ呼ぶ。"""
    place = np.array([0.0, 1.0]), np.zeros(2)
    every = np.arange(len(cost))
    network = cast(RoadNetwork, SimpleNamespace(**shortcut_columns(edge_from, edge_to, *place)))
    table = ShortcutTable.of(network, every, np.ones(len(cost), dtype=bool), transitions, cost, cost)
    links = links_between(table, transitions, np.array([0, 1]), csr, edge_from, length_m, cost, cost, place, place, 10.0, 10.0)
    LightestCosts(table, csr).to(Entries.of(np.array([0])), 1, None, edge_cost=cost, inbound=False)
    cells = LinkCells(np.zeros(len(links.start_point) + 1, dtype=np.int64), np.zeros(1, dtype=np.int32), 1.0)
    queue = LoopQueue(links, transitions, (cost, cost), length_m, np.zeros(len(cost)), 0, cells, LengthBand(5.0, 5.0), 0.0,
                      RouteRules(1.0, 0.5, 1.0, 1.0, 0.5, 1.0), 1, edge_from, edge_to, new_ground=True)
    queue.next()
    queue.reject(LoopCandidate(1.0, np.array([0]), 1, np.array([0]), np.array([0]), 1, 0), 0, 0, None)

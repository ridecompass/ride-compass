"""`app/domain/search_graph.py`——探索用グラフとCSRの組み立て。

見るもの: 同じ2点を結ぶ道を全部残すこと、区間の番号順の距離、CSRの行の並び、両端のノードから区間を引くこと。

ここで見ないもの:
- ターンの遷移と秒 → `test_turn_structure.py`
- 道路網全体の配列の作り方・範囲の切り出し → `test_road_network*.py`
- 区間が0本の探索用グラフ → 本番では作らない（道の無い範囲は`services/road_graph_engine.py`が組む前に返す）
"""
import numpy as np

from app.domain import search_graph
from tests.search_graph_world import (
    PLUS_EDGES,
    PLUS_NODES,
    lazy_of,
    make_graph,
)

# --- build_lazy_road_graph ---


def test_every_road_between_the_same_two_places_is_kept_in_row_order():
    """同じ2点を結ぶ道は、どれも別の道として残す。捨てると、残した道が通れない時に、通れるほうの道も使えなくなる。"""
    graph = make_graph(
        {"a": (35.0, 139.0), "b": (35.0, 139.01)},
        {"first": ("a", "b"), "back": ("b", "a"), "second": ("a", "b"), "third": ("a", "b")},
    )
    assert lazy_of(graph).edge_ids == ["first", "second", "third", "back"]


# --- build_search_graph_statics ---


def test_statics_hold_the_outgoing_edges_of_each_node_in_ascending_order_and_their_lengths_in_edge_number_order():
    """CSRの行は「そのNodeから出る区間」で、エントリの位置が区間の番号。行内の遷移先Nodeは昇順（探索の隣接走査がこの並びを
    前提にする）。区間の長さも区間の番号順に並ぶ（区間ごとに長さを変えて、並びの取り違えを見分ける）。"""
    edges = {edge_id: (tail, head, 100.0 + 10.0 * i, bearing)
             for i, (edge_id, (tail, head, _, bearing)) in enumerate(PLUS_EDGES.items())}
    graph = make_graph(PLUS_NODES, edges)
    lazy = lazy_of(graph)
    statics = search_graph.build_search_graph_statics(lazy.graph, graph.distance_m, np.arange(len(edges)))
    csr = statics.csr
    assert list(statics.edge_length_m) == [graph.edges[edge_id].distance_m for edge_id in lazy.edge_ids]
    for node_id, node_index in lazy.node_id_to_index.items():
        start, end = int(csr.indptr[node_index]), int(csr.indptr[node_index + 1])
        row = [(int(csr.indices[k]), lazy.edge_ids[k]) for k in range(start, end)]
        assert [to_index for to_index, _ in row] == sorted(to_index for to_index, _ in row)
        recovered = {
            (lazy.index_to_node_id[to_index], edge_id) for to_index, edge_id in row
        }
        expected = {
            (edge.to_node_id, edge_id)
            for edge_id, edge in graph.edges.items()
            if edge.from_node_id == node_id
        }
        assert recovered == expected


# --- reverse_edge_indices ---


def test_reverse_edge_is_the_same_road_in_the_other_direction_or_none_for_one_way():
    """同じ2点を結ぶ道が2本あっても、逆向きは同じ道のもの。一方通行は-1。"""
    graph = make_graph(
        {"a": (35.0, 139.0), "b": (35.0, 139.01)},
        {"river": ("a", "b"), "street": ("a", "b"), "street_back": ("b", "a"), "river_back": ("b", "a"), "one_way": ("a", "b")},
    )
    lazy = lazy_of(graph)

    reverse = search_graph.build_search_graph_statics(lazy.graph, graph.distance_m, np.array([1, 2, 2, 1, 3])).reverse_edge

    assert {edge: lazy.edge_ids[back] if back >= 0 else None for edge, back in zip(lazy.edge_ids, reverse.tolist())} == {
        "river": "river_back", "river_back": "river", "street": "street_back", "street_back": "street", "one_way": None}

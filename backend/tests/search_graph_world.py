"""探索用グラフ・ターンの遷移・最近傍のノード・探索のテストが共有する、名前を付けた小さな道路網。

**対象の入力は番号の配列だが、テストは名前で書く。** `make_graph`がノードと区間に名前を付けた
小さな道路網を配列へ直し（区間の行は渡した順）、`lazy_of`・`build_all`が探索用グラフの区間の番号と
名前を結ぶ。値は探索用グラフと遷移が読む列（位置・端点・距離・方位）だけを指定する。

使う側: `test_search_graph.py`・`test_turn_structure.py`・`test_node_spatial_index.py`・`test_routing.py`・`test_tree_paths.py`・`test_connectivity.py`・`test_search_kernels.py`。
"""
import dataclasses
import math
from typing import NamedTuple

import numpy as np

from app.domain.road_network_build import filled_bearings, node_max_ranks
from app.domain import search_graph, stop_events, turn_structure
from app.domain.traffic import NO_EVENT, StopEvent


class EdgeSpec(NamedTuple):
    from_node_id: str
    to_node_id: str
    distance_m: float


@dataclasses.dataclass
class Net:
    """名前付きの小さな道路網と、それを直した配列（区間の行は渡した順）。"""
    node_ids: list[str]
    node_id_to_index: dict[str, int]
    # 行の順の区間の名前。
    edge_ids: list[str]
    edges: dict[str, EdgeSpec]
    latitude: np.ndarray
    longitude: np.ndarray
    edge_from: np.ndarray
    edge_to: np.ndarray
    distance_m: np.ndarray
    # 始点のそば・終点のそばの方位。方位を持たない区間はNaN。
    start_bearing_deg: np.ndarray
    end_bearing_deg: np.ndarray


def make_graph(nodes, edges):
    """`nodes`は`{node_id: (緯度, 経度)}`、`edges`は`{edge_id: (始点, 終点[, 距離m[, 方位]])}`。

    方位は1つの値（まっすぐな区間）か、`(始点のそばの方位, 終点のそばの方位)`の組（途中で向きが変わる区間）。
    """
    node_ids = list(nodes)
    index = {node_id: i for i, node_id in enumerate(node_ids)}
    specs = {edge_id: _edge(*spec) for edge_id, spec in edges.items()}
    ends = [_bearing_ends(spec[3]) for spec in specs.values()]
    return Net(
        node_ids=node_ids,
        node_id_to_index=index,
        edge_ids=list(edges),
        edges={edge_id: EdgeSpec(*spec[:3]) for edge_id, spec in specs.items()},
        latitude=np.array([lat for lat, _ in nodes.values()], dtype=float),
        longitude=np.array([lon for _, lon in nodes.values()], dtype=float),
        edge_from=np.array([index[spec[0]] for spec in specs.values()], dtype=np.int64),
        edge_to=np.array([index[spec[1]] for spec in specs.values()], dtype=np.int64),
        distance_m=np.array([spec[2] for spec in specs.values()], dtype=float),
        start_bearing_deg=np.array([start for start, _ in ends], dtype=float),
        end_bearing_deg=np.array([end for _, end in ends], dtype=float),
    )


def _edge(from_node_id, to_node_id, distance_m=100.0, bearing_deg=None):
    return (from_node_id, to_node_id, distance_m, bearing_deg)


def _bearing_ends(bearing_deg):
    if bearing_deg is None:
        return (math.nan, math.nan)
    if isinstance(bearing_deg, tuple):
        return bearing_deg
    return (bearing_deg, bearing_deg)


@dataclasses.dataclass
class NamedLazy:
    """探索用グラフと、その区間の番号順の名前。"""

    graph: search_graph.LazyRoadGraph
    edge_ids: list[str]
    node_id_to_index: dict[str, int]
    index_to_node_id: list[str]

    @property
    def node_count(self):
        return self.graph.node_count


def branch_counts(edge_from, edge_to, node_count):
    """点ごとの、そこに集まる道の本数（本番は派生の`node_branches.branch_count`が持つ）。有向の区間を向きを問わない
    端点の組へ畳み、組の端として点が現れる回数を数える——一方通行の区間も1本の道に数える。同じ2点を結ぶ区間が
    2本ある網は、本番の数え方（区間の端の数）と違って1本に数えるので、この足場では作らない。"""
    pairs = np.unique(np.sort(np.column_stack([edge_from, edge_to]), axis=1), axis=0)
    return np.bincount(pairs.ravel(), minlength=node_count).astype(np.int16)


def lazy_of(net):
    graph = search_graph.build_lazy_road_graph(net.edge_from, net.edge_to, len(net.node_ids))
    return NamedLazy(
        graph=graph,
        edge_ids=[net.edge_ids[row] for row in graph.edge_rows.tolist()],
        node_id_to_index=net.node_id_to_index,
        index_to_node_id=net.node_ids,
    )


def _event(wait_seconds: float, kickoffs: float = 1.0) -> StopEvent:
    """いつも止まる出来事（減速だけなら漕ぎ出しは`kickoffs`回ぶん）。時間は待ちそのもの。"""
    return StopEvent(share=1.0, wait_seconds=wait_seconds, kickoffs=kickoffs)


def _waits(seconds):
    """待ちの表の全部の升（`seconds`に無い升は何も起きない）。"""
    return {passage: _event(seconds[passage]) if passage in seconds else NO_EVENT
            for passage in (*stop_events.REFERENCE_PASSAGES, *stop_events.WAIT_PASSAGES)}


# ターンの費用をすべて0にする仕様（ターン以外の挙動を見るとき用）。
FLAT_SPEC = turn_structure.TurnCostSpec(
    slow_left=_event(0.0), slow_right=_event(0.0), uturn=_event(0.0), dismount=_event(0.0), straight_max_deg=180.0,
    waits=_waits({}),
)
# ターンの種別と待ちの表の升が全部違う値になる仕様。信号なしで上位の道を渡らない升は0（曲がりの減速だけ）。
TURN_SPEC = turn_structure.TurnCostSpec(
    slow_left=_event(5.0, kickoffs=0.75), slow_right=_event(3.0), uturn=_event(20.0), dismount=_event(43.0),
    straight_max_deg=30.0,
    waits=_waits({
        ("unsignalized", "large", "yield", "straight"): 7.0, ("unsignalized", "large", "yield", "left"): 11.0,
        ("unsignalized", "large", "yield", "right"): 13.0, ("unsignalized", "small", "yield", "straight"): 1.0,
        ("unsignalized", "small", "yield", "left"): 1.5, ("unsignalized", "small", "yield", "right"): 2.5,
        ("signal", "large", "priority", "left"): 2.0, ("signal", "large", "priority", "right"): 19.0,
        ("signal", "large", "yield", "straight"): 17.0, ("signal", "large", "yield", "left"): 29.0,
        ("signal", "large", "yield", "right"): 23.0, ("signal", "small", "priority", "left"): 3.0,
        ("signal", "small", "priority", "right"): 4.0, ("signal", "small", "yield", "straight"): 31.0,
        ("signal", "small", "yield", "left"): 37.0, ("signal", "small", "yield", "right"): 41.0,
    }),
)


def build_all(graph, spec=FLAT_SPEC, edge_rank=None, node_signal_place=None, node_rank=None, on_foot=frozenset()):
    """lazy graph・静的派生物・ターン展開構造を一度に組む。

    ターンの費用に要る列は`None`を渡せない（渡し忘れが「上位の道の横断に待ちが付かない」
    構造を黙って作るため）。省略したときは、待ちが付かない値——階級0・どの頂点も信号の交差点に入らない・自転車を降りて進む
    区間（`on_foot`。区間のidの集まり）が無い——で埋める。
    集まる道の本数は、渡した区間から数える。頂点の階級（省略したとき）と、向きの無い区間の端のそばの向きは、渡した区間から
    道路網の配列と同じ決まりで求める（`domain/road_network_build.py: node_max_ranks`・`filled_bearings`）。
    """
    lazy = lazy_of(graph)
    statics = search_graph.build_search_graph_statics(lazy.graph, graph.distance_m)
    rows = lazy.graph.edge_rows
    node_count = lazy.node_count
    edge_rank = np.zeros(len(lazy.edge_ids), dtype=np.int64) if edge_rank is None else edge_rank
    structure = turn_structure.build_turn_expanded_structure(
        statics.csr, lazy.graph, *(
            filled_bearings(np.asarray(bearing, dtype=float)[rows], graph.latitude, graph.longitude,
                            lazy.graph.edge_from, lazy.graph.edge_to)
            for bearing in (graph.start_bearing_deg, graph.end_bearing_deg)), edge_rank,
        spec,
        np.full(node_count, -1, dtype=np.int32) if node_signal_place is None else node_signal_place,
        node_max_ranks(node_count, lazy.graph.edge_from, lazy.graph.edge_to, edge_rank) if node_rank is None else node_rank,
        branch_counts(graph.edge_from, graph.edge_to, node_count),
        np.array([edge_id in on_foot for edge_id in lazy.edge_ids], dtype=np.bool_),
    )
    return lazy, statics, structure


def state_index(lazy):
    return {edge_id: i for i, edge_id in enumerate(lazy.edge_ids)}


# 十字路。中心Cへ東向き（方位90）で入る状態`WC`から、直進・左折・右折・Uターンが1つずつ出る。
PLUS_NODES = {
    "C": (35.00, 139.00),
    "N": (35.01, 139.00),
    "S": (34.99, 139.00),
    "E": (35.00, 139.01),
    "W": (35.00, 138.99),
}
PLUS_EDGES = {
    "WC": ("W", "C", 100.0, 90.0),
    "CW": ("C", "W", 100.0, 270.0),
    "CE": ("C", "E", 100.0, 90.0),
    "EC": ("E", "C", 100.0, 270.0),
    "CN": ("C", "N", 100.0, 0.0),
    "NC": ("N", "C", 100.0, 180.0),
    "CS": ("C", "S", 100.0, 180.0),
    "SC": ("S", "C", 100.0, 0.0),
}

# 直線 A-B-C（＋どのEdgeにも繋がらない孤立Node Z）。
LINE_NODES = {"A": (35.0, 139.0), "B": (35.0, 139.01), "C": (35.0, 139.02), "Z": (35.0, 139.03)}
LINE_EDGES = {
    "AB": ("A", "B", 100.0, 90.0),
    "BA": ("B", "A", 100.0, 270.0),
    "BC": ("B", "C", 100.0, 90.0),
    "CB": ("C", "B", 100.0, 270.0),
}

ONE_WAY_NODES = {k: PLUS_NODES[k] for k in ("C", "N", "E", "W")}
# `CN`だけが一方通行の幹線（Cから出るのみ）。Cへ「入る」区間だけを見ると階級が拾えない。
ONE_WAY_EDGES = {k: PLUS_EDGES[k] for k in ("WC", "CW", "CE", "EC", "CN")}


def make_grid(size, cell=0.01, base_lat=35.0, base_lon=139.0):
    """`size`×`size`の格子。全Edgeが双方向・距離100m。"""
    nodes = {}
    edges = {}
    for row in range(size):
        for col in range(size):
            nodes[f"n{row}_{col}"] = (base_lat + row * cell, base_lon + col * cell)
    for row in range(size):
        for col in range(size):
            here = f"n{row}_{col}"
            if col + 1 < size:
                east = f"n{row}_{col + 1}"
                edges[f"{here}>{east}"] = (here, east, 100.0, 90.0)
                edges[f"{east}>{here}"] = (east, here, 100.0, 270.0)
            if row + 1 < size:
                north = f"n{row + 1}_{col}"
                edges[f"{here}>{north}"] = (here, north, 100.0, 0.0)
                edges[f"{north}>{here}"] = (north, here, 100.0, 180.0)
    return make_graph(nodes, edges)


def out_states(lazy, node_id):
    node_index = lazy.node_id_to_index[node_id]
    return np.flatnonzero(lazy.graph.edge_from == node_index).astype(np.int64)

"""1回のルート生成の間、探索のエンジン（`services/road_graph_engine.py`）と、その仕上げ・候補の組み立てが共有する状態と、
そこから区間・ノードを引く部品。

区間は探索用グラフの番号（`LazyRoadGraph`の区間）、ノードは探索範囲の切り出しの番号で持ち、
区間の文字列の鍵（`edge_id_of`）は経路の区間の分だけ作る。
"""

import logging
from collections.abc import Sequence
from dataclasses import dataclass, field
from functools import cached_property
from itertools import accumulate
from typing import NoReturn

import numpy as np

from app.domain.errors import RoutingError
from app.domain.stopwatch import add_elapsed_ms, start_timer
from app.domain.leg_costs import LegCostArrays, LegCostComposer
from app.domain.graph import LeanEdge, node_key, parse_edge_id
from app.domain.road_network import RoadSlice, edge_row_of, lean_edge_at
from app.domain.route import (
    Coordinates,
    DISTANCE_KM_DECIMALS,
)
from app.domain.routing import (
    TurnExpandedTree,
    build_turn_expanded_tree,
    RelaxedGraph,
    TreeCostTable,
    cost_lower_bounds_to,
    relaxed_graph,
    tree_cost_table,
    turn_expanded_shortest_path,
)
from app.domain.route_search import (
    heuristic_seconds,
    median_detour_ratio,
    retrace_penalized,
    straight_distances_m,
)
from app.domain.search_graph import LazyRoadGraph, SearchGraphStatics
from app.domain.node_spatial_index import NodeSpatialIndex, snap_to_accessible_node
from app.domain.tuning import SNAP_CORRECTION_ID, Tuning
from app.domain.turn_structure import TurnCostSpec, TurnExpandedStructure, turn_search_seconds
from app.domain.route_diversity import lengths_by_physical_segment

logger = logging.getLogger("ridecompass.graph")


@dataclass
class RoadGraphContext:
    """`road_graph_engine.py: RoadGraphEngine.prepare`で構築し、1回の生成の前段・仕上げ・評価（`road_graph_candidates.py: evaluate_routes`）で共有するリクエスト単位の状態。"""

    # 探索範囲の切り出し。ノードの番号・区間の元の行はこれが決める。
    road: RoadSlice
    # 起点のノード番号（`road`の切り出しの番号）。
    origin_node: int
    # 1リクエスト内で繰り返す最寄りNodeの探索（prepareの起点・前段の
    # 各経由地・仕上げの目的地）を都度線形探索せず使い回すための索引。
    node_index: NodeSpatialIndex
    # 置いた点を寄せてよいNode（ノード番号順の真偽。`domain/connectivity.py: largest_strongly_connected_nodes`）。
    # 起点・経由地・目的地をどれもこの中へ寄せるので、置いた点どうしは互いに行き来できる。
    accessible: np.ndarray
    # 探索で通れる区間（区間の番号順の真偽。探索から除く区間でないもの）。
    passable: np.ndarray
    # 探索用グラフ（区間は番号、domain/search_graph.py: LazyRoadGraph参照）。
    lazy_graph: LazyRoadGraph
    # レグごとのコスト配列を合成する部品と、合成済みのレグ配列（前段の区間ごとのレグのあとに、仕上げの往路[最後の
    # 固定点から離れるレグ]と帰り[終点へ向かうレグ]。経由地が無ければ0=往路・1=帰り）。
    # `TracedLoop.leg_of_edge`がこの添字を指す。
    composer: LegCostComposer
    legs: list[LegCostArrays]
    # 周回の復路レグ・目的地ルートの後ろ向き木の基準点に使う起点座標。
    origin: Coordinates
    # A*のヒューリスティック（`straight_distances_m`）を、レグごとの目的地に対して
    # numpyで1回だけベクトル計算するための、ノード番号順の緯度・経度配列。
    node_lat: np.ndarray
    node_lon: np.ndarray
    # 一対全最短経路木用のCSR構造＋Edge実距離配列（domain/search_graph.py: SearchGraphStatics参照）。
    statics: SearchGraphStatics
    # 状態＝有向Edge・辺＝ターンの遷移構造（`statics.csr`から導く。起点にもコストにも
    # 依存しないためリクエスト内で共有する）。
    turn_structure: TurnExpandedStructure
    # 曲がる所の出来事（`turn_structure`を組んだのと同じもの）。罰の曲がりの罰の秒を、遷移の費用を組む所が種類から足す。
    turn_spec: TurnCostSpec
    # 遷移ごとの曲がる所の費用（秒、`turn_structure`の遷移の並び）。区間の費用と同じく利用者ごとに変わりうる値なので、
    # 構造ではなく文脈が持ち、探索・木の費用の上界・繋ぎ目へ値で渡す。時間に罰と漕ぎ出しの代償を足したもの。
    transition_cost: np.ndarray
    # 較正値（`composer`を組んだのと同じもの）。探索の選び方の値を読む。
    tuning: Tuning
    # A*のヒューリスティック（(向かうノード番号, 費用の最小の倍率)→各Nodeからの費用の下界[秒]）。向かう先（置いた点・終点）は
    # 1回の生成で固定のため、向かう先と倍率（費用で探すか所要時間で探すか）ごとに初回だけ計算し、区間の探索・最速の経路・
    # 全候補の帰りの探索で共有する。
    heuristics: dict[tuple[int, float], np.ndarray] = field(default_factory=dict)
    # 下界を求める緩めた道路網（`cost_lower_bound_to`。組んだレグと道路網の組）。行き先に依らないので、レグごとに1回だけ組む
    # （周回の組み立ては往路と帰りのレグで交互に下界を求める）。
    relaxed: list[tuple[LegCostArrays, RelaxedGraph]] = field(default_factory=list)
    # 罰を置かないレグの費用で木の費用の上界を見積もる表（`leg_cost_table`。組んだレグと表の組）。罰の置き方と出発に依らないので、
    # レグごとに1回だけ作る（足りない長さを頼まれたときだけ作り直す）。
    cost_tables: list[tuple[LegCostArrays, TreeCostTable]] = field(default_factory=list)
    # 最後に持った帰りの下界（`cost_lower_bound_to`。求めたレグ・向かうノード番号・各Nodeからの下界[秒]）。全候補の帰りの探索が
    # 同じレグで同じ終点へ向かうので、レグか終点が替わったときだけ求め直す。
    leg_lower_bound: tuple[LegCostArrays, int, np.ndarray] | None = None
    # 評価（`road_graph_candidates.py: evaluate_routes`と候補単位へのまとめ）の段ごとの所要時間（段の名前→ミリ秒、
    # 候補をまたいだ和）。生成器が評価の時間と一緒にログの行へ出す。
    evaluate_steps_ms: dict[str, int] = field(default_factory=dict)
    # 周回の候補をたどる探索（`road_graph_engine.py: RoadGraphEngine.trace_loops_from_turnaround`）の段ごとの所要時間（段の名前→
    # ミリ秒、候補をまたいだ和）。中継点1つの帰り・中継点どうしの下界と探索・中継点2つの帰りに分ける。生成器がたどる段の時間と一緒にログの行へ出す。
    trace_steps_ms: dict[str, int] = field(default_factory=dict)
    # 交通規制の判定の鍵（`RegulationJudgement.key`）→ 通らない禁止の曲がりの遷移の位置。同じ判定のレグで使い回す。
    turn_transitions: dict[bytes, np.ndarray] = field(default_factory=dict)
    # 探索の種類（木・A*・下界）ごとの回数と所要時間の和（ミリ秒）。生成器が生成のログの行へ出す。
    search_counts: dict[str, int] = field(default_factory=dict)
    search_ms: dict[str, int] = field(default_factory=dict)


def _count_search(context: RoadGraphContext, kind: str, started: float) -> None:
    context.search_counts[kind] = context.search_counts.get(kind, 0) + 1
    add_elapsed_ms(context.search_ms, kind, started)




@dataclass(frozen=True)
class FixedLegs:
    """前段（`road_graph_engine.py: RoadGraphEngine.trace_fixed_points`）の結果: 出発地から置いた経由地を置いた順に、区間ごとの最短でつないだ道と、
    仕上げが向かう終点。

    仕上げの戦略はここから続ける。戦略層はここから終点が出発地か（`closes`）だけを読み（置いた経由地の有無は要求の点から読む）、
    ほかは受け取ったまま仕上げへ渡す。
    """

    # 区間（出発地→1つ目の経由地、…）ごとの、探索用グラフの区間の番号列。添字が`RoadGraphContext.legs`の添字になる。
    segments: list[list[int]]
    # 出発地と置いた経由地のノード番号（置いた順）。最後が最後の固定点。
    nodes: list[int]
    # 前段の道の実距離（m）。
    length_m: float
    # 終点（目的地を寄せたNode。目的地が無ければ出発地のNode）のノード番号と、終点へ向かう帰りのレグの基準点。
    end_node: int
    end_point: Coordinates

    @property
    def last_node(self) -> int:
        return self.nodes[-1]

    @property
    def closes(self) -> bool:
        """終点が出発地か（周回）。目的地を置かない要求と、目的地が出発地と同じNodeへ寄った要求を同じに扱うため、
        置いた点の有無ではなくNodeで決める。周回だけが、経由地の無いときの近道（リング）・方位の名前・逆回り・種類`loop`を持つ。"""
        return self.end_node == self.nodes[0]

    @cached_property
    def edges(self) -> list[int]:
        """前段の道の区間の番号列（区間をつないだもの）。"""
        return [index for segment in self.segments for index in segment]

    @property
    def last_step(self) -> "LastStep | None":
        """前段の道の最後の区間と、それを走ったレグ（前段の道が無ければNone）。"""
        return last_step(self.segments)

    @cached_property
    def leg_of_edge(self) -> list[int]:
        return [leg_index for leg_index, segment in enumerate(self.segments) for _ in segment]

    @cached_property
    def waypoint_offsets(self) -> list[int]:
        """置いた経由地を通る所（`TracedLoop.waypoint_offsets`）。経由地は各区間の終わりにある。"""
        return list(accumulate(len(segment) for segment in self.segments))

    def joined(self, outbound: list[int], inbound: list[int]) -> tuple[list[int], list[int]]:
        """前段の道に仕上げの往路と帰りを継いだ区間の番号列と、区間ごとのレグの添字（`TracedLoop.leg_of_edge`）。"""
        leg_index = len(self.segments)
        return (
            [*self.edges, *outbound, *inbound],
            [*self.leg_of_edge, *[leg_index] * len(outbound), *[leg_index + 1] * len(inbound)],
        )

    @property
    def reversible(self) -> bool:
        """逆に回った経路も作って比べてよいか: 出発地へ戻り、逆に回っても置いた経由地を置いた順に通る（経由地が1つ以下）。"""
        return self.closes and len(self.segments) <= 1




def slice_row_of(context: RoadGraphContext, index: int) -> int:
    """区間の番号→切り出した区間の行（探索の材料の表・表示用配列の行）。"""
    return int(context.lazy_graph.edge_rows[index])


def network_row_of(context: RoadGraphContext, index: int) -> int:
    """区間の番号→道路網全体の区間の行。"""
    return int(context.road.rows[context.lazy_graph.edge_rows[index]])


def node_key_of(road: RoadSlice, node: int) -> str:
    return node_key(int(road.network.node_osm_id[road.nodes[node]]))


def node_label(context: RoadGraphContext, node: int) -> str:
    """常時のログに書くノードの地点。小数2桁の緯度経度で、OSMのidは書かない（logging.md 基本原則4）。"""
    return f"({float(context.node_lat[node]):.2f},{float(context.node_lon[node]):.2f})"


def refuse_at_nodes(context: RoadGraphContext, message: str, **nodes: int) -> NoReturn:
    """経路の形を断る。例外の文は常時のログへ載るため地点は`node_label`で書き、OSMのidはDEBUGにだけ出す。"""
    logger.debug("%s %s", message, " ".join(f"{name}={node_key_of(context.road, n)}" for name, n in nodes.items()))
    raise RoutingError(f"{message} " + " ".join(f"{name}={node_label(context, n)}" for name, n in nodes.items()))


def node_coordinates(context: RoadGraphContext, node: int) -> Coordinates:
    return Coordinates(latitude=float(context.node_lat[node]), longitude=float(context.node_lon[node]))


def snap_point(context: RoadGraphContext, point: Coordinates) -> tuple[int, bool] | None:
    """置いた点を、起点と同じく出て戻れるNodeへ寄せる（`domain/node_spatial_index.py: snap_to_accessible_node`）。"""
    return snap_to_accessible_node(context.node_index, context.accessible, point, context.tuning.value(SNAP_CORRECTION_ID))


@dataclass(frozen=True)
class ResolvedEnd:
    """仕上げの終点（`resolve_end`）。生成と乗り換えのどちらも、終点をここで決める。"""

    # 終点のノード番号と、終点へ向かう帰りのレグの基準点。
    node: int
    point: Coordinates
    # 目的地を一番近いNodeでなく出て戻れる最寄りNodeへ寄せ直したときの、そのNodeの座標（利用者のピンを動かす）。
    # 寄せ直さなければNone。
    corrected_destination: Coordinates | None = None


def resolve_end(context: RoadGraphContext, destination: Coordinates | None) -> ResolvedEnd | None:
    """仕上げの終点。目的地が無いか、目的地が出発地のNodeへ寄ったら出発地（周回。基準点も置いた出発地に揃え、目的地を
    置かない周回と同じ候補を作る）、ほかは寄せたNodeと寄せたあとの地点。目的地を寄せられなければNone。"""
    if destination is None:
        return ResolvedEnd(node=context.origin_node, point=context.origin)
    snapped = snap_point(context, destination)
    if snapped is None:
        logger.warning("destination has no accessible node nearby")
        return None
    node, moved = snapped
    corrected = node_coordinates(context, node) if moved else None
    if corrected is not None:
        logger.warning(
            "corrected destination to nearest accessible node lat=%.2f lon=%.2f", corrected.latitude, corrected.longitude,
        )
    point = context.origin if node == context.origin_node else corrected or destination
    return ResolvedEnd(node=node, point=point, corrected_destination=corrected)


def leg_name(leg_index: int) -> str:
    """最後の固定点から離れるレグの名前。経由地が無ければ出発地からの往路。"""
    return "outbound" if leg_index == 0 else f"leg{leg_index}"


def leg_anchor(context: RoadGraphContext, leg_index: int, node: int) -> Coordinates:
    """`node`から離れるレグの基準点。最初のレグは置いた出発地そのもの（寄せたNodeではない）。"""
    return context.origin if leg_index == 0 else node_coordinates(context, node)


def path_km(context: RoadGraphContext, path: list[int]) -> float:
    return round(float(context.statics.edge_length_m[path].sum()) / 1000, DISTANCE_KM_DECIMALS)


def lean_edge(context: RoadGraphContext, index: int) -> LeanEdge:
    """区間の番号から`LeanEdge`を作る（`domain/road_network.py: lean_edge_at`）。"""
    return lean_edge_at(context.road.network, network_row_of(context, index))


def lazy_index_of(context: RoadGraphContext, edge_id: str) -> int | None:
    """区間の文字列の鍵→区間の番号。道路網に無い・探索用グラフに載らない（並行区間の採られなかった側）区間はNone。

    道路網にあるのに探索範囲の外の区間は`RuntimeError`——範囲は送られた区間を覆って作るので、外にあるのは範囲を作る側の誤りで、
    利用者への理由（つながっていない等）にすると原因を誤って伝える。"""
    parsed = parse_edge_id(edge_id)
    if parsed is None:
        return None
    network_row = edge_row_of(context.road.network, *parsed)
    if network_row is None:
        return None
    rows = context.road.rows
    position = int(np.searchsorted(rows, network_row))
    if position >= len(rows) or rows[position] != network_row:
        raise RuntimeError("道路網にある区間が探索範囲の外にある")
    index = int(context.composer.lazy_rows(np.array([position]))[0])
    return index if index >= 0 else None


def origin_states(statics: SearchGraphStatics, node_index: int) -> np.ndarray:
    """`node_index`から出る有向Edge（＝辺基準の木の始点となる状態）。"""
    csr = statics.csr
    return csr.entry_edge_index[csr.indptr[node_index]:csr.indptr[node_index + 1]].astype(np.int64)



def destination_states(structure: TurnExpandedStructure, node_index: int) -> np.ndarray:
    """`node_index`へ入る有向Edge（＝逆向きの辺基準木の始点となる状態）。"""
    return np.flatnonzero(structure.edge_to == node_index)


def measured_detour_ratio(
    context: RoadGraphContext, start_node: int, node_indices: np.ndarray, length_m: np.ndarray,
) -> float:
    """木の根`start_node`から`node_indices`（ノード番号）への道なり距離`length_m`と直線距離の比の中央値（`median_detour_ratio`）。"""
    return median_detour_ratio(
        node_coordinates(context, start_node),
        context.node_lat[node_indices], context.node_lon[node_indices], length_m,
    )


def heuristic_to(context: RoadGraphContext, node: int) -> np.ndarray:
    """`node`へ向かうA*のヒューリスティック（各Nodeからの直線距離を費用の下界[秒]へ直したもの、`heuristic_seconds`。
    好む側の段の区間で費用が下がる分を`LegCostComposer.min_cost_scale`で緩め、所要時間で探すときも同じ値を使う）。"""
    # 倍率はレグの交通規制の判定で下がりうるので、下がる前に求めた見込みを使い回さない（下界でなくなる）。
    key = (node, context.composer.min_cost_scale)
    heuristic = context.heuristics.get(key)
    if heuristic is None:
        heuristic = context.heuristics[key] = heuristic_seconds(
            straight_distances_m(context.node_lat, context.node_lon, node), context.composer.speed_kmh,
            context.composer.min_cost_scale, context.tuning,
        )
    return heuristic


def cost_lower_bound_to(context: RoadGraphContext, leg_index: int, node: int, *, start: int | None = None) -> np.ndarray:
    """`leg_index`番のレグの費用で`node`へ向かうA*のヒューリスティック（`domain/routing.py: cost_lower_bounds_to`）。
    直線距離からの下界（`heuristic_to`）より締まる。`start`（探索の出発）を渡すと、下界を求める探索をそこで打ち切り、求めた下界を
    持たない（行き先と出発が探すたびに違うとき）。渡さなければ道路網の全体をたどって持ち、同じレグで同じ所へ向かう次の探索で使い回す。"""
    leg = context.legs[leg_index]
    cached = context.leg_lower_bound
    if start is None and cached is not None and cached[0] is leg and cached[1] == node:
        return cached[2]
    graph = next((built for owner, built in context.relaxed if owner is leg), None)
    if graph is None:
        lazy_graph = context.lazy_graph
        graph = relaxed_graph(lazy_graph.edge_from, lazy_graph.edge_to, leg.cost_bins_lazy, lazy_graph.node_count)
        context.relaxed.append((leg, graph))
    started = start_timer()
    if start is not None:
        bound = cost_lower_bounds_to(graph, node, start)
    else:
        bound = cost_lower_bounds_to(graph, node)
        context.leg_lower_bound = (leg, node, bound)
    _count_search(context, "bound", started)
    return bound


def leg_cost_table(context: RoadGraphContext, leg_index: int, length_m: float) -> TreeCostTable:
    """`leg_index`番のレグの、罰を置かない費用とそのレグの禁止の曲がりを効かせた遷移の費用の`TreeCostTable`（`length_m`まで並べる）。
    罰（`retrace_penalized`）は区間の費用を増やすだけなので、罰を置いた同じレグの`tree_cost_bound`は、この表の`fractional_at`以上になる。"""
    leg = context.legs[leg_index]
    held = next((index for index, (owner, _) in enumerate(context.cost_tables) if owner is leg), None)
    if held is not None and context.cost_tables[held][1].covers(length_m):
        return context.cost_tables[held][1]
    table = tree_cost_table(
        context.turn_structure, leg.cost_bins_lazy, context.statics.edge_length_m, length_m,
        transition_cost=_transition_cost(context, [leg], context.transition_cost),
    )
    if held is None:
        context.cost_tables.append((leg, table))
    else:
        context.cost_tables[held] = (leg, table)
    return table


_NO_TURNS = np.zeros(0, dtype=np.int64)


def leg_turns(context: RoadGraphContext, leg: LegCostArrays) -> np.ndarray:
    """レグ`leg`の交通規制の判定が通らない禁止の曲がりの遷移の位置。並行区間を解いて探索に載らなかった区間の曲がりと、遷移の無い
    曲がりは落とす——経路はその区間を走らず、同じノードの組を結ぶ残った区間を走るので、効くのは残った区間の曲がりの禁止で、
    落とした区間の禁止を残った区間へ写すと、残った区間が通れる腕のときに通れる曲がりを塞ぐ。"""
    judgement = leg.judgement
    if judgement is None or len(judgement.turns) == 0:
        return _NO_TURNS
    turns = context.turn_transitions.get(judgement.key)
    if turns is None:
        states = context.composer.lazy_rows(judgement.turns)
        kept = (states >= 0).all(axis=1)
        found = context.turn_structure.transitions_between(states[kept, 0], states[kept, 1])
        turns = context.turn_transitions[judgement.key] = found[found >= 0]
    return turns


def _excluded_by_any(context: RoadGraphContext, legs: Sequence[LegCostArrays]) -> np.ndarray:
    """`legs`のどれかの判定が通らない禁止の曲がりの遷移の位置（重なりあり）。"""
    return np.concatenate([_NO_TURNS, *(leg_turns(context, leg) for leg in legs)])


def _transition_cost(context: RoadGraphContext, legs: Sequence[LegCostArrays], base: np.ndarray) -> np.ndarray:
    """遷移の費用`base`の、`legs`のどれかの判定が通らない禁止の曲がりを無限大にしたもの（禁止の曲がりが無ければ`base`そのもの）。"""
    excluded = _excluded_by_any(context, legs)
    if len(excluded) == 0:
        return base
    cost = base.copy()
    cost[excluded] = np.inf
    return cost


@dataclass(frozen=True)
class LastStep:
    """つなぎ目の手前で最後に走った区間と、それを走ったレグ（`context.legs`の添字）。"""

    edge: int
    leg_index: int


def last_step(segments: Sequence[Sequence[int]]) -> LastStep | None:
    """レグごとの区間の番号列`segments`（添字がレグ）で最後に走った区間（空のレグは飛ばす）。どのレグも空ならNone。"""
    return next((LastStep(segment[-1], leg_index) for leg_index, segment in reversed(list(enumerate(segments))) if segment), None)


def _origin_states_after(context: RoadGraphContext, node: int, previous: LastStep | None, leg_index: int) -> np.ndarray:
    """`leg_index`番のレグが走り出すつなぎ目`node`から出る区間のうち、手前で最後に走った区間`previous`から、それを走ったレグか
    このレグの判定が禁止した曲がりで入るものを除いたもの。手前に走った区間が無ければ（`previous`がNone）全部。"""
    states = origin_states(context.statics, node)
    if previous is None:
        return states
    structure = context.turn_structure
    prohibited = _excluded_by_any(context, [context.legs[previous.leg_index], context.legs[leg_index]])
    edge = previous.edge
    leaving = prohibited[(prohibited >= structure.indptr[edge]) & (prohibited < structure.indptr[edge + 1])]
    return states[~np.isin(states, structure.target_state[leaving])]


def _legs_from(context: RoadGraphContext, leg_index: int, count: int) -> list[LegCostArrays]:
    """`context.legs`の`leg_index`番から続く`count`本のレグ。足りなければ落とす（足りない組で探すと、無いレグの禁止を黙って落とす）。"""
    if leg_index + count > len(context.legs):
        raise IndexError(f"legs {leg_index}..{leg_index + count - 1} are not composed (have {len(context.legs)})")
    return context.legs[leg_index:leg_index + count]


@dataclass(frozen=True)
class LegSearch:
    """`context.legs`のレグ（探した経路を続くレグと割るなら、その組）から作った1回の探索の入力。

    遷移の費用は組のどのレグの判定が禁止した曲がりも通らないようにし（`_transition_cost`）、前向きの探索はつなぎ目で、
    手前で最後に走った区間から禁止の曲がりで入る区間からは走り出さない。どのレグの禁止を効かせるかは作る口（`forward_search`・`backward_search`）がレグの添字から決め、
    探索はこの入力だけを受け取る——呼ぶ側がレグを選ぶと、選び損ねた所で禁止の曲がりを通る経路が出る。
    """

    edge_cost: np.ndarray
    edge_seconds: np.ndarray
    bin_seconds: float
    transition_cost: np.ndarray
    # 前向きなら走り出す区間、後ろ向きなら着く区間。
    start_states: np.ndarray
    reverse: bool

    def tree(
        self, context: RoadGraphContext, *, cost_limit: float = np.inf, node_lower_bound: np.ndarray | None = None,
    ) -> TurnExpandedTree:
        """この入力の一対全の木（`build_turn_expanded_tree`）。"""
        started = start_timer()
        tree = build_turn_expanded_tree(
            context.turn_structure, self.edge_cost, context.statics.edge_length_m, self.start_states,
            context.statics.csr.node_count, reverse=self.reverse, cost_limit=cost_limit, node_lower_bound=node_lower_bound,
            edge_seconds=self.edge_seconds, bin_seconds=self.bin_seconds, transition_cost=self.transition_cost,
        )
        _count_search(context, "tree", started)
        return tree

    def shortest_path(
        self, context: RoadGraphContext, goal_node: int, heuristic: np.ndarray | None = None,
    ) -> list[int] | None:
        """走り出す区間から`goal_node`までのA*の経路（`turn_expanded_shortest_path`）。前向きの入力だけが使える。
        見込み`heuristic`はこの入力の費用の下界で、無ければ直線距離からの下界（`heuristic_to`）を使う。"""
        if self.reverse:
            raise ValueError("shortest_path needs a forward LegSearch")
        if heuristic is None:
            heuristic = heuristic_to(context, goal_node)
        started = start_timer()
        path = turn_expanded_shortest_path(
            context.turn_structure, self.edge_cost, heuristic, self.start_states, goal_node,
            self.edge_seconds, self.bin_seconds, transition_cost=self.transition_cost,
        )
        _count_search(context, "astar", started)
        return path


def forward_search(
    context: RoadGraphContext, leg_index: int, node: int, previous: LastStep | None, *,
    traveled: np.ndarray | None = None, split_with_next: bool = False, by_seconds: bool = False,
) -> LegSearch:
    """`leg_index`番のレグで、つなぎ目`node`から前向きに探す入力。`previous`は手前で最後に走った区間（無ければNone）。
    `traveled`の区間には走った道を避ける罰を置く。`split_with_next`なら探した経路を次のレグと割るので、次のレグの禁止も効かせる。
    `by_seconds`なら所要時間で選ぶ（区間の費用に所要時間、遷移の費用に探索の重み`turn_search_seconds`を使う）。"""
    legs = _legs_from(context, leg_index, 2 if split_with_next else 1)
    leg = legs[0]
    if by_seconds:
        edge_cost, base = leg.travel_bins_lazy, turn_search_seconds(context.turn_structure, context.turn_spec)
    else:
        edge_cost, base = leg.cost_bins_lazy, context.transition_cost
    if traveled is not None:
        edge_cost = avoiding_traveled(edge_cost, leg.travel_bins_lazy, traveled, context.tuning)
    return LegSearch(
        edge_cost=edge_cost, edge_seconds=leg.travel_bins_lazy, bin_seconds=leg.bin_seconds,
        transition_cost=_transition_cost(context, legs, base),
        start_states=_origin_states_after(context, node, previous, leg_index), reverse=False,
    )


def backward_search(context: RoadGraphContext, leg_index: int, node: int, *, traveled: np.ndarray) -> LegSearch:
    """`leg_index`番のレグで、`node`へ着く経路を後ろ向きに探す入力（時刻ビンを使わない）。`traveled`の区間には走った道を避ける罰を置く。"""
    leg = _legs_from(context, leg_index, 1)[0]
    return LegSearch(
        edge_cost=avoiding_traveled(leg.cost_lazy, leg.travel_seconds_lazy, traveled, context.tuning),
        edge_seconds=leg.travel_seconds_lazy, bin_seconds=np.inf,
        transition_cost=_transition_cost(context, [leg], context.transition_cost),
        start_states=destination_states(context.turn_structure, node), reverse=True,
    )


def junction_transition_cost(context: RoadGraphContext, leg_index: int) -> np.ndarray:
    """`leg_index`番のレグの前向きの木と、次のレグの後ろ向きの木を継ぐ所の遷移の費用（どちらのレグの禁止も効く）。"""
    return _transition_cost(context, _legs_from(context, leg_index, 2), context.transition_cost)


def prohibited_turns_along(context: RoadGraphContext, path: Sequence[int], leg_of_edge: Sequence[int]) -> np.ndarray:
    """経路`path`の隣り合う区間の曲がりごとに、前後の区間を通るレグ（`leg_of_edge`）の判定が禁止した曲がりか（区間の数−1個）。
    探索の遷移の費用（`_transition_cost`）が無限大にする曲がりと同じ。"""
    entries = context.turn_structure.transitions_between(path[:-1], path[1:])
    legs = np.asarray(leg_of_edge, dtype=np.int64)
    prohibited = np.zeros(len(entries), dtype=bool)
    for leg_index in np.unique(legs).tolist():
        touches = (legs[:-1] == leg_index) | (legs[1:] == leg_index)
        prohibited |= touches & np.isin(entries, leg_turns(context, context.legs[leg_index]))
    return prohibited


def reverse_edge_index(context: RoadGraphContext, index: int) -> int | None:
    """区間と同じNode対を逆に向かう区間の番号。一方通行で逆向きが無ければNone。"""
    reverse = int(context.statics.reverse_edge[index])
    return None if reverse < 0 else reverse


def traveled_columns(context: RoadGraphContext, edges: Sequence[int]) -> np.ndarray:
    """走った区間と、同じNode対の逆向きの区間の番号（重複なし）。走った道を避ける罰を置く列。"""
    ridden = np.asarray(edges, dtype=np.int64)
    reverse = context.statics.reverse_edge[ridden]
    return np.unique(np.concatenate([ridden, reverse[reverse >= 0]]))


def avoiding_traveled(costs: np.ndarray, travel_seconds: np.ndarray, columns: np.ndarray, tuning: Tuning) -> np.ndarray:
    """`costs`（区間が最後の軸）の`columns`の区間へ、走った道を避ける罰（`retrace_penalized`。`travel_seconds`は`costs`と
    同じ形の所要時間）を置いた配列。罰が要れば写しを作り、元の配列は変えない——同じ配列を区間の表示と、ほかのレグの探索も読む。"""
    if len(columns) == 0:
        return costs
    penalized = costs.copy()
    penalized[..., columns] = retrace_penalized(costs[..., columns], travel_seconds[..., columns], tuning)
    return penalized


def physical_segments(context: RoadGraphContext, path: list[int]) -> dict[frozenset[int], float]:
    """区間の番号列（`TracedLoop.data`）を物理区間キー→距離(m)へ（`lengths_by_physical_segment`）。"""
    return lengths_by_physical_segment(
        context.lazy_graph.edge_from, context.lazy_graph.edge_to, context.statics.edge_length_m, path
    )



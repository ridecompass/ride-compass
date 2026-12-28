"""1回のルート生成の間、探索のエンジン（`services/road_graph_engine.py`）と、道の選び・候補の組み立てが共有する状態と、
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
from app.domain.leg_costs import LegCostArrays, LegCostComposer
from app.domain.graph import LeanEdge, node_key, parse_edge_id
from app.domain.road_network import RoadSlice, edge_row_of, lean_edge_at, shape_along
from app.domain.route import (
    Coordinates,
    DISTANCE_KM_DECIMALS,
)
from app.domain.routing import Entries, PathSearch, Transitions
from app.domain.route_search import heuristic_seconds_per_m
from app.domain.search_graph import LazyRoadGraph, SearchGraphStatics
from app.domain.node_spatial_index import NodeSpatialIndex, snap_to_accessible_node
from app.domain.wind import ROUTE_DETOUR_RATIO, cruise_hours, straight_line_hours
from app.domain.tuning import SNAP_CORRECTION_ID, Tuning
from app.domain.turn_structure import TurnCostSpec, TurnExpandedStructure, turn_search_seconds

logger = logging.getLogger("ridecompass.graph")


@dataclass
class RoadGraphContext:
    """`road_graph_engine.py: RoadGraphEngine.prepare`で構築し、1回の生成の前段・道の選び・評価（`road_graph_candidates.py: evaluate_routes`）で共有するリクエスト単位の状態。"""

    # 探索範囲の切り出し。ノードの番号・区間の元の行はこれが決める。
    road: RoadSlice
    # 起点のノード番号（`road`の切り出しの番号）。
    origin_node: int
    # 1リクエスト内で繰り返す最寄りNodeの探索（prepareの起点・前段の
    # 各経由地・目的地）を都度線形探索せず使い回すための索引。
    node_index: NodeSpatialIndex
    # 置いた点を寄せてよいNode（ノード番号順の真偽。`domain/connectivity.py: largest_strongly_connected_nodes`）。
    # 起点・経由地・目的地をどれもこの中へ寄せるので、置いた点どうしは互いに行き来できる。
    accessible: np.ndarray
    # 探索で通れる区間（区間の番号順の真偽。探索から除く区間でないもの）。
    passable: np.ndarray
    # 探索用グラフ（区間は番号、domain/search_graph.py: LazyRoadGraph参照）。
    lazy_graph: LazyRoadGraph
    # レグごとのコスト配列を合成する部品と、合成済みのレグ配列（前段の区間ごとのレグのあとに、道を選ぶ部分のレグ）。
    # `TracedLoop.leg_of_edge`がこの添字を指す。
    composer: LegCostComposer
    legs: list[LegCostArrays]
    # 置いた出発地の座標（周回では、終点へ着くレグの基準点にも使う）。
    origin: Coordinates
    # ノード番号順の緯度・経度。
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
    # 構造ではなく文脈が持ち、探索へ値で渡す。時間に罰と漕ぎ出しの代償を足したもの。
    transition_cost: np.ndarray
    # 較正値（`composer`を組んだのと同じもの）。探索の選び方の値を読む。
    tuning: Tuning
    # 2点間の探索。
    search: PathSearch
    # 遷移の表（`leg_transitions`。効かせる判定の鍵の組と、所要時間で選ぶか→表）。
    transitions: dict[tuple[tuple[bytes, ...], bool], Transitions] = field(default_factory=dict)
    # 評価（`road_graph_candidates.py: evaluate_routes`と候補単位へのまとめ）の段ごとの所要時間（段の名前→ミリ秒、
    # 候補をまたいだ和）。生成器が評価の時間と一緒にログの行へ出す。
    evaluate_steps_ms: dict[str, int] = field(default_factory=dict)
    # 交通規制の判定の鍵（`RegulationJudgement.key`）→ 通らない禁止の曲がりの遷移の位置。同じ判定のレグで使い回す。
    turn_transitions: dict[bytes, np.ndarray] = field(default_factory=dict)


@dataclass(frozen=True)
class FixedLegs:
    """前段（`road_graph_engine.py: RoadGraphEngine.trace_fixed_points`）の結果: 出発地から置いた経由地を置いた順に、区間ごとの最短でつないだ道と、
    道の選びが向かう終点。

    戦略層はここから終点が出発地か（`closes`）だけを読み（置いた経由地の有無は要求の点から読む）、
    ほかは受け取ったまま道の選びへ渡す。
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
        置いた点の有無ではなくNodeで決める。周回だけが、方位の名前と種類`loop`を持ち、逆に回れる。"""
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


def slice_row_of(context: RoadGraphContext, index: int) -> int:
    """区間の番号→切り出した区間の行（探索の材料の表・表示用配列の行）。"""
    return int(context.lazy_graph.edge_rows[index])


def shape_of_path(context: RoadGraphContext, indices: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """区間の番号の列を順に走る道の形と標高（`domain/road_network.py: shape_along`）。"""
    return shape_along(context.road.network, context.road.rows[context.lazy_graph.edge_rows[indices]])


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
    """道の選びの終点（`resolve_end`）。生成とつないだ経路の評価のどちらも、終点をここで決める。"""

    # 終点のノード番号と、終点へ向かう帰りのレグの基準点。
    node: int
    point: Coordinates
    # 目的地を一番近いNodeでなく出て戻れる最寄りNodeへ寄せ直したときの、そのNodeの座標（利用者のピンを動かす）。
    # 寄せ直さなければNone。
    corrected_destination: Coordinates | None = None


def resolve_end(context: RoadGraphContext, destination: Coordinates | None) -> ResolvedEnd | None:
    """道の選びの終点。目的地が無いか、目的地が出発地のNodeへ寄ったら出発地（周回。基準点も置いた出発地に揃え、目的地を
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
    """最後に置いた点から離れるレグの名前。経由地が無ければ出発地から離れるレグ。"""
    return "outbound" if leg_index == 0 else f"leg{leg_index}"


def leg_anchor(context: RoadGraphContext, leg_index: int, node: int) -> Coordinates:
    """`node`から離れるレグの基準点。最初のレグは置いた出発地そのもの（寄せたNodeではない）。"""
    return context.origin if leg_index == 0 else node_coordinates(context, node)


def leg_between(context: RoadGraphContext, leg_index: int, from_node: int, to_node: int, travelled_m: float) -> LegCostArrays:
    """`from_node`から`to_node`へ向かうレグ: それまでに走った`travelled_m`ぶんの時刻に`from_node`を出る。交通規制は、両端の
    直線距離×迂回率を巡航速度で走る間で判定する。"""
    composer = context.composer
    leaves = cruise_hours(travelled_m / 1000, composer.speed_kmh)
    reach = straight_line_hours(node_coordinates(context, from_node), node_coordinates(context, to_node), composer.speed_kmh,
                                ROUTE_DETOUR_RATIO)
    return composer.compose(leg_name(leg_index), leg_anchor(context, leg_index, from_node), leaves, +1, (leaves, leaves + reach))


def legs_of_length(
    context: RoadGraphContext, leg_index: int, from_node: int, end_point: Coordinates, travelled_m: float, distance_km: float,
    *, judged_by_half: bool = False,
) -> list[LegCostArrays]:
    """`from_node`から終点`end_point`まで、全長`distance_km`になるよう回って行くレグの2つ: `from_node`から離れるレグと、全長ぶんの時刻に
    終点へ着くレグ。

    交通規制は、どちらのレグも残りの時間の全部で判定する——2つのレグが替わる所は道を選ぶまで決まらず、時間の半分とは限らない。替わる所が
    半分と決まっている経路なら、`judged_by_half`で前半と後半に分けて判定する。"""
    composer = context.composer
    leaves = cruise_hours(travelled_m / 1000, composer.speed_kmh)
    arrives = max(cruise_hours(distance_km, composer.speed_kmh), leaves)
    halfway = (leaves + arrives) / 2
    first, second = ((leaves, halfway), (halfway, arrives)) if judged_by_half else ((leaves, arrives), (leaves, arrives))
    return [
        composer.compose(leg_name(leg_index), leg_anchor(context, leg_index, from_node), leaves, +1, first),
        composer.compose("inbound", end_point, arrives, -1, second),
    ]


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
    return np.arange(csr.indptr[node_index], csr.indptr[node_index + 1], dtype=np.int64)



def destination_states(statics: SearchGraphStatics, node_index: int) -> np.ndarray:
    """`node_index`へ入る有向Edge（＝逆向きの辺基準木の始点となる状態）。"""
    begin, edges = statics.csr.arriving
    return edges[begin[node_index]:begin[node_index + 1]].astype(np.int64)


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


@dataclass(frozen=True)
class LastStep:
    """つなぎ目の手前で最後に走った区間と、それを走ったレグ（`context.legs`の添字）。"""

    edge: int
    leg_index: int


def last_step(segments: Sequence[Sequence[int]]) -> LastStep | None:
    """レグごとの区間の番号列`segments`（添字がレグ）で最後に走った区間（空のレグは飛ばす）。どのレグも空ならNone。"""
    return next((LastStep(segment[-1], leg_index) for leg_index, segment in reversed(list(enumerate(segments))) if segment), None)


def leg_transitions(context: RoadGraphContext, leg_indexes: Sequence[int], *, by_seconds: bool = False) -> Transitions:
    """`context.legs`の`leg_indexes`番のレグの、どの判定が禁止した曲がりも通れない遷移の表。`by_seconds`なら、所要時間で選ぶ探索の
    重み（`turn_search_seconds`）を遷移の費用にする。"""
    legs = [context.legs[index] for index in dict.fromkeys(leg_indexes)]
    turns = {leg.judgement.key: leg_turns(context, leg) for leg in legs if leg.judgement is not None}
    key = (tuple(sorted(name for name, found in turns.items() if len(found))), by_seconds)
    table = context.transitions.get(key)
    if table is None:
        cost = turn_search_seconds(context.turn_structure, context.turn_spec) if by_seconds else context.transition_cost
        if key[0]:
            cost = cost.copy()
            cost[np.concatenate([turns[name] for name in key[0]])] = np.inf
        table = context.transitions[key] = Transitions.of(context.turn_structure.indptr, context.turn_structure.target_state, cost)
    return table


def leg_entries(context: RoadGraphContext, node: int, previous: LastStep | None, leg_index: int, *, by_seconds: bool = False) -> Entries:
    """`leg_index`番のレグが、つなぎ目`node`から走り出す区間と、手前で最後に走った区間`previous`からそこへ曲がる費用。手前を走ったレグか
    このレグの判定が禁止した曲がりでは走り出さない。手前に走った区間が無ければ（`previous`がNone）、`node`から出る全部の区間。"""
    if previous is None:
        return Entries.of(origin_states(context.statics, node))
    return Entries.of(*leg_transitions(context, [previous.leg_index, leg_index], by_seconds=by_seconds).leaving(previous.edge))


def seconds_per_m(context: RoadGraphContext) -> float:
    """直線距離1mあたりの費用の下界（`domain/route_search.py: heuristic_seconds_per_m`）。"""
    return heuristic_seconds_per_m(context.composer.speed_kmh, context.composer.min_cost_scale, context.tuning)


def shortest_edges(
    context: RoadGraphContext, leg_index: int, node: int, goal: int, previous: LastStep | None, *, by_seconds: bool = False,
) -> list[int] | None:
    """`leg_index`番のレグで`node`から`goal`まで、費用（`by_seconds`なら所要時間）が最小の道の区間の番号。道が無ければNone。"""
    leg = context.legs[leg_index]
    found = context.search.shortest(
        leg_transitions(context, [leg_index], by_seconds=by_seconds), leg.travel_seconds_lazy if by_seconds else leg.cost_lazy,
        leg_entries(context, node, previous, leg_index, by_seconds=by_seconds), goal, seconds_per_m(context),
    )
    return None if found is None else found[0].tolist()


def prohibited_turns_along(context: RoadGraphContext, path: Sequence[int], leg_of_edge: Sequence[int]) -> np.ndarray:
    """経路`path`の隣り合う区間の曲がりごとに、前後の区間を通るレグ（`leg_of_edge`）の判定が禁止した曲がりか（区間の数−1個）。
    探索の遷移の費用（`leg_transitions`）が無限大にする曲がりと同じ。"""
    entries = context.turn_structure.transitions_between(path[:-1], path[1:])
    legs = np.asarray(leg_of_edge, dtype=np.int64)
    prohibited = np.zeros(len(entries), dtype=bool)
    for leg_index in np.unique(legs).tolist():
        touches = (legs[:-1] == leg_index) | (legs[1:] == leg_index)
        prohibited |= touches & np.isin(entries, leg_turns(context, context.legs[leg_index]))
    return prohibited

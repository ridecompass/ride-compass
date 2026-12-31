"""1回のルート生成の間、探索のエンジン（`services/road_graph_engine.py`）と、道の選び・候補の組み立てが共有する状態と、
そこから区間・ノードを引く部品。

区間は探索用グラフの番号（`LazyRoadGraph`の区間）、ノードは探索範囲の切り出しの番号で持ち、
区間の文字列の鍵（`edge_id_of`）は経路の区間の分だけ作る。
"""

import logging
from bisect import bisect_right
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import NoReturn

import numpy as np
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import connected_components

from app.domain.errors import RoutingError, SearchAreaTooSmallError
from app.domain.geo import plane_m
from app.domain.leg_costs import LegCostArrays, LegCostComposer
from app.domain.graph import LeanEdge, node_key, parse_edge_id
from app.domain.region import BoundingBox, SearchDisc
from app.domain.road_network import RoadSlice, edge_row_of, lean_edge_at
from app.domain.route import (
    Coordinates,
    DISTANCE_KM_DECIMALS,
)
from app.domain.road_shapes import RoadShapes
from app.domain.search_graph import LazyRoadGraph, SearchGraphStatics
from app.domain.tuning import Tuning
from app.domain.turn_structure import TurnExpandedStructure
from app.infrastructure.debug_log import masked_point

logger = logging.getLogger("ridecompass.graph")


@dataclass
class RoadGraphContext:
    """`road_graph_engine.py: RoadGraphEngine.prepare`で構築し、1回の生成の前段・道の選び・評価（`road_graph_candidates.py: evaluate_routes`）で共有するリクエスト単位の状態。"""

    # 探索範囲の切り出し。ノードの番号・区間の元の行はこれが決める。
    road: RoadSlice
    # 起点のノード番号（`road`の切り出しの番号）。
    origin_node: int
    # 区間の線（区間の番号順。出発地を原点にした平面のm）。
    shapes: RoadShapes
    # 置いた点を寄せてよいNode（ノード番号順の真偽。`mutually_reachable`）。
    # 起点・経由地・目的地をどれもこの中へ寄せるので、置いた点どうしは互いに行き来できる。
    accessible: np.ndarray
    # 時刻に依らず通れる区間（区間の番号順の真偽）。
    passable: np.ndarray
    # 範囲の外にあるNode（ノード番号順の真偽）。範囲に掛かる区間の端だけが切り出しに入り、その先の区間は入っていない。
    outside: np.ndarray
    # 切り出した範囲。
    area: BoundingBox | SearchDisc
    # 探索用グラフ（区間は番号、domain/search_graph.py: LazyRoadGraph参照）。
    lazy_graph: LazyRoadGraph
    # 区間の値を合成する部品と、出発からの時間の順の、合成済みの値（値の変わらない時間ごと。`cover_hours`が足す）。
    # `TracedLoop.leg_of_edge`がこの添字を指す。
    composer: LegCostComposer
    legs: list[LegCostArrays]
    # 置いた出発地の座標。
    origin: Coordinates
    # ノード番号順の緯度・経度。
    node_lat: np.ndarray
    node_lon: np.ndarray
    # 一対全最短経路木用のCSR構造＋Edge実距離配列（domain/search_graph.py: SearchGraphStatics参照）。
    statics: SearchGraphStatics
    # 状態＝有向Edge・辺＝ターンの遷移構造（`statics.csr`から導く。起点にもコストにも
    # 依存しないためリクエスト内で共有する）。
    turn_structure: TurnExpandedStructure
    # 遷移ごとの曲がる所の費用（秒、`turn_structure`の遷移の並び）。区間の費用と同じく利用者ごとに変わりうる値なので、
    # 構造ではなく文脈が持ち、探索へ値で渡す。時間に漕ぎ出しの代償を足したもの。
    transition_cost: np.ndarray
    # 較正値（`composer`を組んだのと同じもの）。探索の選び方の値を読む。
    tuning: Tuning
    # `legs`のそれぞれが終わる時刻（出発からの時間）。
    leg_ends: list[float] = field(default_factory=list)
    # 評価（`road_graph_candidates.py: evaluate_routes`と候補単位へのまとめ）の段ごとの所要時間（段の名前→ミリ秒、
    # 候補をまたいだ和）。生成器が評価の時間と一緒にログの行へ出す。
    evaluate_steps_ms: dict[str, int] = field(default_factory=dict)
    # 交通規制の判定の鍵（`RegulationJudgement.key`）→ 通らない禁止の曲がりの遷移の位置。同じ判定のレグで使い回す。
    turn_transitions: dict[bytes, np.ndarray] = field(default_factory=dict)


@dataclass(frozen=True)
class PlacedRoad:
    """経由地の道（`domain/route.py: RoadWaypoint`）を道へ寄せたもの。"""

    # 道の始まりの交差点の、`PlacedStops.nodes`での位置。終わりの交差点はその次。
    at: int
    # 押した点を寄せた交差点（押した順）。
    pressed: tuple[int, ...]
    # 画面に見せた線（引いた向きの順）。
    line: tuple[Coordinates, ...]


@dataclass(frozen=True)
class PlacedStops:
    """道の選びが順に通る交差点（`road_graph_engine.py: RoadGraphEngine.place_stops`）。"""

    # 出発地と、置いた順の経由地。経由地の道は、始まりと終わりの2つの交差点。
    nodes: list[int]
    # 終点（目的地。無ければ出発地）。
    end_node: int
    # 出発地からもう決まっている道の区間の番号列。道を選ぶのは、その先から。
    ridden: tuple[int, ...] = ()
    # 経由地の道（置いた順）。
    roads: tuple[PlacedRoad, ...] = ()

    @property
    def waypoint_nodes(self) -> list[int]:
        """経由地ごとの交差点（置いた順。道は始まりの交差点）。"""
        ends = {road.at + 1 for road in self.roads}
        return [node for index, node in enumerate(self.nodes) if index and index not in ends]

    @property
    def closes(self) -> bool:
        """終点が出発地か（周回）。目的地を置かない要求と、目的地が出発地と同じNodeへ寄った要求を同じに扱うため、
        置いた点の有無ではなくNodeで決める。周回だけが、方位の名前と種類`loop`を持つ。"""
        return self.end_node == self.nodes[0]


def slice_row_of(context: RoadGraphContext, index: int) -> int:
    """区間の番号→切り出した区間の行（探索の材料の表・表示用配列の行）。"""
    return int(context.lazy_graph.edge_rows[index])


def network_row_of(context: RoadGraphContext, index: int) -> int:
    """区間の番号→道路網全体の区間の行。"""
    return int(context.road.rows[context.lazy_graph.edge_rows[index]])


def node_key_of(road: RoadSlice, node: int) -> str:
    return node_key(int(road.network.node_osm_id[road.nodes[node]]))


def node_label(context: RoadGraphContext, node: int) -> str:
    """常時のログに書くノードの地点。OSMのidは書かない（logging.md 基本原則4）。"""
    return masked_point(float(context.node_lat[node]), float(context.node_lon[node]))


def refuse_at_nodes(context: RoadGraphContext, message: str, **nodes: int) -> NoReturn:
    """経路の形を断る。例外の文は常時のログへ載るため地点は`node_label`で書き、OSMのidはDEBUGにだけ出す。"""
    logger.debug("%s %s", message, " ".join(f"{name}={node_key_of(context.road, n)}" for name, n in nodes.items()))
    raise RoutingError(f"{message} " + " ".join(f"{name}={node_label(context, n)}" for name, n in nodes.items()))


def node_coordinates(context: RoadGraphContext, node: int) -> Coordinates:
    return Coordinates(latitude=float(context.node_lat[node]), longitude=float(context.node_lon[node]))


def mutually_reachable(context: RoadGraphContext) -> np.ndarray:
    """互いに行き来できるNodeの、一番大きい集まり（ノード番号順の真偽）。範囲の外へ出た道は、外でつながっているとみなす。"""
    graph, count = context.lazy_graph, len(context.node_lat)
    outside, usable = np.flatnonzero(context.outside), np.flatnonzero(context.passable)
    beyond = np.full(len(outside), count)
    start = np.concatenate([graph.edge_from[usable], outside, beyond])
    end = np.concatenate([graph.edge_to[usable], beyond, outside])
    _, group = connected_components(csr_matrix((np.ones(len(start), dtype=np.int8), (start, end)), shape=(count + 1, count + 1)), connection="strong")
    return (group == np.bincount(group[:count]).argmax())[:count]


def snap_point(context: RoadGraphContext, point: Coordinates, open_then: np.ndarray | None = None) -> tuple[int, bool] | None:
    """置いた点を、一番近い行き来できる道（通れて、両端が`accessible`の区間）へ寄せ、その道の近いほうの端のNodeを返す。2つ目の値は、一番近い
    通れる道が行き来できず、ほかの道へ寄せたか。道が無いか、道路網のある範囲の外の点ならNone。範囲の外にもっと近い道がありうるなら
    `SearchAreaTooSmallError`。`open_then`は、点に居る時刻に通れる区間（区間の番号順の真偽。時刻で変わる規制を見ない時は渡さない）。"""
    road, area, graph = context.road, context.area, context.lazy_graph
    if not road.network.reaches(point):
        return None
    x, y = (float(at[0]) for at in plane_m(np.array([point.latitude]), np.array([point.longitude]), context.origin))
    away_m = np.where(context.passable if open_then is None else open_then, context.shapes.away_m(x, y), np.inf)
    reachable = np.where(context.accessible[graph.edge_from] & context.accessible[graph.edge_to], away_m, np.inf)
    edge = int(np.argmin(reachable))
    if not road.network.within(area) and reachable[edge] / 1000 > area.clear_km(point):
        raise SearchAreaTooSmallError
    if not np.isfinite(reachable[edge]):
        return None
    line = slice(context.shapes.start[edge], context.shapes.start[edge + 1])
    ends = np.hypot(context.shapes.x[line][[0, -1]] - x, context.shapes.y[line][[0, -1]] - y)
    return int((graph.edge_from if ends[0] <= ends[1] else graph.edge_to)[edge]), bool(away_m.min() < reachable[edge])


def require_reach(context: RoadGraphContext, nodes: list[int], reach_km: float) -> None:
    """通るNode`nodes`のどれからも`reach_km`先までが範囲に入っていなければ`SearchAreaTooSmallError`。"""
    if not context.road.network.within(context.area) and min(
            context.area.clear_km(node_coordinates(context, node)) for node in nodes) < reach_km:
        raise SearchAreaTooSmallError


@dataclass(frozen=True)
class ResolvedEnd:
    """道の選びの終点（`resolve_end`）。生成とルート編集のどちらも、終点をここで決める。"""

    # 終点のノード番号。
    node: int
    # 目的地を一番近いNodeでなく出て戻れる最寄りNodeへ寄せ直したときの、そのNodeの座標（利用者のピンを動かす）。
    # 寄せ直さなければNone。
    corrected_destination: Coordinates | None = None


def resolve_end(context: RoadGraphContext, destination: Coordinates | None) -> ResolvedEnd | None:
    """道の選びの終点。目的地が無いか、目的地が出発地のNodeへ寄ったら出発地（周回）、ほかは寄せたNode。目的地を寄せられなければNone。"""
    if destination is None:
        return ResolvedEnd(node=context.origin_node)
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
    return ResolvedEnd(node=node, corrected_destination=corrected)


def cover_hours(context: RoadGraphContext, hours: float) -> None:
    """出発から`hours`時間後までの区間の値を、値の変わらない時間ごとに`context.legs`へ足す（もうある分は作らない）。"""
    if context.leg_ends and context.leg_ends[-1] > hours:
        return
    # 予報は1時間おきなので、1時間先まで見れば`hours`の入る間の終わりが分かる。無ければ、予報の最後の時刻が続く。
    for end in [*context.composer.step_ends(hours + 1.0), np.inf][len(context.legs):]:
        begin = context.leg_ends[-1] if context.leg_ends else 0.0
        context.legs.append(context.composer.compose(begin, end if np.isfinite(end) else max(begin, hours), context.turn_structure))
        context.leg_ends.append(end)
        if end > hours:
            return


def legs_along(context: RoadGraphContext, path: Sequence[int]) -> tuple[list[int], list[float], float]:
    """経路`path`の区間ごとの、走り始める時刻の値（`context.legs`の添字）と、その時刻（出発からの時間）と、走り終える時刻。時刻は、この経路を
    実際に走った時間で決まる。"""
    turns = context.turn_structure
    entries = turns.transitions_between(path[:-1], path[1:])
    waits = [*turns.turn_seconds[entries].tolist(), 0.0]
    elapsed, legs, hours = 0.0, [], []
    for edge, wait, entry in zip(path, waits, [-1, *entries.tolist()], strict=True):
        hours.append(elapsed / 3600)
        cover_hours(context, hours[-1])
        legs.append(bisect_right(context.leg_ends, hours[-1]))
        leg = context.legs[legs[-1]]
        seconds = float(leg.travel_seconds_lazy[edge]) + (float(leg.momentum_seconds[entry]) if entry >= 0 else 0.0)
        # 通れない区間は、所要時間が無限大。
        elapsed += (seconds if np.isfinite(seconds) else 0.0) + wait
    return legs, hours, elapsed / 3600


def path_km(context: RoadGraphContext, path: list[int]) -> float:
    return round(float(context.statics.edge_length_m[path].sum()) / 1000, DISTANCE_KM_DECIMALS)


def lean_edge(context: RoadGraphContext, index: int) -> LeanEdge:
    """区間の番号から`LeanEdge`を作る（`domain/road_network.py: lean_edge_at`）。"""
    return lean_edge_at(context.road.network, network_row_of(context, index))


def lazy_index_of(context: RoadGraphContext, edge_id: str) -> int | None:
    """区間の文字列の鍵→区間の番号。道路網に無い区間はNone。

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
    return int(context.composer.lazy_rows(np.array([position]))[0])


_NO_TURNS = np.zeros(0, dtype=np.int64)


def leg_turns(context: RoadGraphContext, leg: LegCostArrays) -> np.ndarray:
    """レグ`leg`の交通規制の判定が通らない禁止の曲がりの遷移の位置。"""
    judgement = leg.judgement
    if judgement is None or len(judgement.turns) == 0:
        return _NO_TURNS
    turns = context.turn_transitions.get(judgement.key)
    if turns is None:
        states = context.composer.lazy_rows(judgement.turns)
        found = context.turn_structure.transitions_between(states[:, 0], states[:, 1])
        turns = context.turn_transitions[judgement.key] = found[found >= 0]
    return turns

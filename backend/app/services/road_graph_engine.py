"""Road Graph + 辺基準グラフ探索（A*/一対全Dijkstra、lazy評価）の自前ルーティングエンジン。

`RouteGenerator`が探索を委譲する先。構造と各段の役割は
docs/modules/backend/routing-engine.mdが持つ。ここには、このファイルを変更するときに
破ってはいけないことだけを書く。

- **Road Graphの取得は1リクエストにつき1回だけ。** 候補ごとにbboxで問い合わせず、
  `prepare`が取った1つのグラフを全候補で共有する。
- **Edgeコストはbbox全体ぶんを1回だけnumpyで合成し、探索へは配列のまま渡す。**
  探索中にPythonのコールバックもEdgeごとのオブジェクトも作らない。
- **候補ごとの探索は直列に実行する。** 候補の帰りの探索は、帰りの下界（`road_graph_context.py: cost_lower_bound_to`）を
  `RoadGraphContext`の欄へ書いて候補どうしで使い回す。

割り切り: 同一Node間の並行Edgeは`build_lazy_road_graph`が元の行の小さい1本へ解消する
（トポロジはリクエストごとに変わるコストに依らず決める）。そのため並行Edgeの一方だけが0次
フィルタで除外されると、許可される側ではなく行の小さい側が残り、そのNode対が到達不能になりうる。曲がる所の禁止も残った側の
曲がりのものだけが効くので、残った側が禁止の腕で落ちた側が通れる腕なら、その入る区間からはそのNode対へ曲がれない。
"""

import logging
from collections import deque
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import datetime

import numpy as np

from app.services.generation_slots import run_step
from app.domain.stopwatch import add_elapsed_ms, elapsed_ms, start_timer, steps_note
from app.domain.time_zone import as_series_time
from app.domain.model_settings import ModelSettings
from app.domain.tuning import SNAP_CORRECTION_ID
from app.domain.errors import RoutingError
from app.domain.attributes import EdgeMaterialColumns
from app.domain.search_materials import ColumnsOrEmpty, SearchMaterials, build_search_materials
from app.domain.timed_regulations import TimedRegulations
from app.domain.hard_filters import compute_routable_nodes, compute_search_exclusion
from app.domain.leg_costs import LegCostArrays, LegCostComposer
from app.domain.map_marks import RideBandMark, RideBandRows, ride_band_cost_multiplier
from app.domain.cost_axes import burden_material_ids
from app.domain.cost_preference import CostPreference
from app.domain.ledger_costs import ledger_parameters
from app.domain.road_avoidance import AvoidanceLevel, level_multipliers
from app.domain.region import BoundingBox, SearchDisc
from app.domain.road_network import MaterialFills, RoadSlice, material_arrays_of
from app.domain.route import (
    Coordinates,
    EvaluatedRoute,
    DISTANCE_KM_DECIMALS,
    seconds_per_km,
)
from app.domain.route_search import (
    LengthBand,
    corridor_overlap_ratios,
    leg_duration_hours,
    leg_of_edge_by_half,
    loop_bearing,
    loop_max_overlap_ratio,
    order_by_cost_per_km,
    relay_band,
    turnaround_band,
    turnaround_ring_m,
    turnaround_separation,
    two_relay_first_range_m,
    two_relay_firsts,
    two_relay_seconds,
)
from app.domain.search_graph import LazyRoadGraph, SearchGraphStatics, build_lazy_road_graph, build_search_graph_statics
from app.domain.node_spatial_index import NodeSpatialIndex, build_node_spatial_index, snap_to_accessible_node
from app.domain.turn_structure import (
    turn_cost,
    TurnExpandedStructure,
    build_turn_expanded_structure,
    turn_search_seconds,
)
from app.domain.connectivity import largest_strongly_connected_nodes, nodes_reached_without_retracing
from app.domain.routing import TurnExpandedTree, tree_cost_bound
from app.domain.tree_paths import TreePathOverlap, backward_path_edge_indices, turn_expanded_path_edge_indices
from app.domain.route_diversity import physical_overlap_ratio, select_diverse_by_overlap
from app.domain.wind import (
    ROUTE_DETOUR_RATIO,
    cruise_hours,
    straight_line_hours,
)
from app.services.graph_service import GraphService, network_burden_fills
from app.domain.loop_routing import (
    LoopShape, LoopTurnaround, LoopTurnarounds, PairStage, TracedLoop, loop_shape, waypoint_offsets_along,
)
from app.services.weather_service import WeatherService
from app.services import road_graph_via_routes
from app.services.road_graph_candidates import evaluate_routes, traced_cost_seconds
from app.services.road_graph_context import (
    RoadGraphContext,
    FixedLegs,
    refuse_at_nodes,
    node_coordinates,
    snap_point,
    ResolvedEnd,
    resolve_end,
    leg_name,
    backward_search,
    forward_search,
    path_km,
    cost_lower_bound_to,
    leg_cost_table,
    lazy_index_of,
    last_step,
    LastStep,
    prohibited_turns_along,
    traveled_columns,
    physical_segments,
)


# Road Graphを取得するbboxは、起点と置いた点の外接矩形に、自由に選ぶ部分の半径とこのマージンを足したもの。
# 実際の道なりは直線距離の外接矩形からはみ出ることが多い（川・線路等を迂回する等）ため、
# 探索が失敗しない程度の余裕を持たせる。半径に比例させつつ、最低値を設ける。
_BBOX_MARGIN_RATIO = 0.3
_BBOX_MARGIN_MIN_KM = 2.0

logger = logging.getLogger("ridecompass.graph")


@dataclass
class _SearchGraph:
    """`prepare`が組む「bboxに対する探索用グラフ＋材料一式」。
    0次ハードフィルタ等の探索コスト算出の組み立ては`_build_search_graph`1箇所にある。
    """

    road: RoadSlice
    lazy_graph: LazyRoadGraph
    # `road_graph_context.py: RoadGraphContext`と同じ意味（フィールドdocstring参照）。`outbound`は基準点（起点側の
    # 座標）から離れていくレグとして合成済みの配列。
    composer: LegCostComposer
    outbound: LegCostArrays
    node_lat: np.ndarray
    node_lon: np.ndarray
    # 往路の時間帯に探索から除く区間（`domain/hard_filters.py: compute_search_exclusion`に、その時間帯に効く交通規制の除外を
    # 重ねたもの。切り出した区間の順。往路のcost_arrayをinfにするのに使ったのと同じ）。routable Node判定にこの配列を使い回す。
    excluded: np.ndarray


@dataclass(frozen=True)
class _TurnaroundData:
    """`LoopTurnaround.data`（本エンジン固有）: 中継点（折返し点）のノード番号と、最後の固定点からの一対全木上の
    往路と、終点への逆向きの木の上の帰り（どちらも区間の番号列）。`trace_loops_from_turnaround`が2通りの組み立てに使う。
    2つ目の中継点`second_node`があれば、中継点とそこを通って帰る。`middle_edge_indices`は、2つ目の並びを作った1つ目からの木の上の
    中継点→2つ目の道（取り置いていなければNone）。"""

    node: int
    outbound_edge_indices: list[int]
    return_edge_indices: list[int]
    second_node: int | None = None
    middle_edge_indices: list[int] | None = None


@dataclass(frozen=True)
class _TurnaroundSelection:
    """`RoadGraphEngine.select_loop_turnarounds`が木のあとの処理をスレッドの先で流した結果。`ring_nodes`は中継点1つの周回の
    帯の点の数、`reached_nodes`は往路の木が届いた点の数。"""

    ring_nodes: int
    turnarounds: LoopTurnarounds
    reached_nodes: int


@dataclass
class _PairPlan:
    """`LoopTurnarounds.pairs`（本エンジン固有）: 中継点2つの周回の組を段ごとに引き出すための材料。`tree`は往路の一対全木、
    `return_tree`は終点への逆向きの木、`candidates`は2つ目に置ける点の真偽、`firsts`は1つ目を試す順に並べたもの。
    `seconds`は1つ目ごとに作った2つ目の並び、`middles`は1つ目ごとに、並びを作った段で組む2つ目へのその木の上の道
    （2つ目→区間の番号列。`select_pair_turnarounds`が書き足す）。木そのものは1生成の間持つと切り出した道路網と同じ桁の
    記憶を使うので、道だけを持つ。"""

    tree: TurnExpandedTree
    return_tree: TurnExpandedTree
    candidates: np.ndarray
    firsts: list[int]
    band: LengthBand
    seconds: dict[int, np.ndarray] = field(default_factory=dict)
    middles: dict[int, dict[int, list[int]]] = field(default_factory=dict)
    # 1つ目ごとの、2つ目の並び（`seconds`）と同じ並びの周回の見込み（全長m・費用の秒）。
    estimates: dict[int, tuple[np.ndarray, np.ndarray]] = field(default_factory=dict)


def _turnaround(
    context: RoadGraphContext, tree: TurnExpandedTree, return_tree: TurnExpandedTree, node: int, second_node: int | None,
    estimate: tuple[float, float], middle: list[int] | None = None,
) -> LoopTurnaround | None:
    """往路の木`tree`で`node`へ着く道を往路に、終点への逆向きの木`return_tree`で`node`から出る道を帰りにした候補。
    どちらかの木に道が無ければNone。`estimate`は周回の見込み（全長m・費用の秒）、`middle`は`_TurnaroundData.middle_edge_indices`。"""
    edges = turn_expanded_path_edge_indices(tree, node)
    returning = backward_path_edge_indices(return_tree, node)
    if not edges or not returning:
        return None
    second = None if second_node is None else node_coordinates(context, second_node)
    return LoopTurnaround(
        bearing=loop_bearing(node_coordinates(context, context.origin_node), node_coordinates(context, node), second),
        data=_TurnaroundData(
            node=node, outbound_edge_indices=edges, return_edge_indices=returning, second_node=second_node,
            middle_edge_indices=middle,
        ),
        estimated_m=estimate[0], estimated_cost=estimate[1],
    )


def _pair_seconds(
    context: RoadGraphContext, fixed: FixedLegs, pairs: _PairPlan, first: int, per_km_cap: float, second_count: int,
) -> tuple[np.ndarray, dict[int, list[int]], tuple[np.ndarray, np.ndarray]]:
    """1つ目`first`に対する2つ目を試す順に並べたものと、その先頭`second_count`点への、並べるのに作った木の上の道
    （`RoadGraphEngine.select_pair_turnarounds`）。木は行きを先に決める組み立ての1つ目→2つ目の探索と同じレグ・走り出し・罰で作るので、
    その道は同じ探索で探した道と同じ費用になる。"""
    tree = pairs.tree
    first_cost = float(tree.node_cost[first])
    first_length_m = float(tree.node_length_m[first])
    cost_cap = per_km_cap * pairs.band.upper_m / 1000 - first_cost
    outbound_edges = turn_expanded_path_edge_indices(tree, first)
    if cost_cap <= 0 or not outbound_edges:
        return np.zeros(0, dtype=np.int64), {}, (np.zeros(0), np.zeros(0))
    leg_index = len(fixed.segments)
    search = forward_search(
        context, leg_index + 1, first, last_step([*fixed.segments, outbound_edges]),
        traveled=traveled_columns(context, [*fixed.edges, *outbound_edges]),
    )
    limit_m = pairs.band.upper_m - first_length_m

    def length_limit() -> float:
        return tree_cost_bound(
            context.turn_structure, search.edge_cost, context.statics.edge_length_m, limit_m,
            transition_cost=search.transition_cost,
        )

    if np.isfinite(cost_cap):
        # 状態の費用＋そこから終点への下界が打ち切りを超える状態から先は、どの2つ目の見込みも打ち切りを超える（下界は一貫し、
        # 見込みの帰りの費用以下）。長さの上界を超える状態は、下界を「打ち切り−長さの上界」で底上げすると同じ判定で落ちる。
        # 罰を置かない費用を分数で詰めた最大が打ち切り以上なら、長さの上界も打ち切り以上で、底上げは0以下の下界を変えないので作らない。
        bound = cost_lower_bound_to(context, leg_index + 1, fixed.end_node)
        if leg_cost_table(context, leg_index + 1, pairs.band.upper_m).fractional_at(limit_m) < cost_cap:
            bound = np.maximum(bound, cost_cap - length_limit())
        middle = search.tree(context, cost_limit=cost_cap, node_lower_bound=bound)
    else:
        middle = search.tree(context, cost_limit=length_limit())
    candidates = pairs.candidates.copy()
    candidates[first] = False
    ids = np.flatnonzero(candidates & np.isfinite(middle.node_cost))
    seconds = two_relay_seconds(
        ids, first_cost, first_length_m, middle.node_cost[ids], middle.node_length_m[ids],
        pairs.return_tree.node_cost[ids], pairs.return_tree.node_length_m[ids], pairs.band,
    )
    paths = ((second, turn_expanded_path_edge_indices(middle, second)) for second in seconds[:second_count].tolist())
    estimates = (
        first_length_m + middle.node_length_m[seconds] + pairs.return_tree.node_length_m[seconds],
        first_cost + middle.node_cost[seconds] + pairs.return_tree.node_cost[seconds],
    )
    return seconds, {second: path for second, path in paths if path}, estimates


async def _outbound_first(context: RoadGraphContext, fixed: FixedLegs, turnaround: LoopTurnaround) -> TracedLoop:
    """行きを先に決める組み立て（`RoadGraphEngine.trace_loops_from_turnaround`の1）。"""
    data: _TurnaroundData = turnaround.data
    leg_index = len(fixed.segments)
    ridden = [*fixed.edges, *data.outbound_edge_indices]
    # 2つ目の中継点があれば、中継点からそこまでも走った道を避けて探す（2つ目の並びを作った木の道を取り置いていれば、それを使う）。
    # 直線距離からの下界では広く探すので、2つ目の中継点への締まった下界を、中継点から届く所まで候補ごとに求めて探す。
    middle: list[int] = []
    second_node = data.second_node
    if data.middle_edge_indices is not None:
        middle = data.middle_edge_indices
        ridden = [*ridden, *middle]
    elif second_node is not None:
        bound_started = start_timer()
        middle_bound = await run_step(cost_lower_bound_to, context, leg_index + 1, second_node, start=data.node)
        add_elapsed_ms(context.trace_steps_ms, "pair_bound", bound_started)
        middle_started = start_timer()
        found = await run_step(
            lambda: forward_search(
                context, leg_index + 1, data.node, last_step([*fixed.segments, data.outbound_edge_indices]),
                traveled=traveled_columns(context, ridden),
            ).shortest_path(context, second_node, middle_bound)
        )
        add_elapsed_ms(context.trace_steps_ms, "pair_middle", middle_started)
        if not found:
            raise RoutingError("outbound first: no path between the relays")
        middle = found
        ridden = [*ridden, *middle]
    return_started = start_timer()
    returning = await run_step(
        lambda: forward_search(
            context, leg_index + 1, data.node if second_node is None else second_node,
            last_step([*fixed.segments, data.outbound_edge_indices, middle]),
            traveled=traveled_columns(context, ridden),
        ).shortest_path(context, fixed.end_node, cost_lower_bound_to(context, leg_index + 1, fixed.end_node))
    )
    add_elapsed_ms(context.trace_steps_ms, "single_return" if second_node is None else "pair_return", return_started)
    if not returning:
        raise RoutingError("outbound first: no return path found")
    return _traced_loop(context, fixed, turnaround, data.outbound_edge_indices, [*middle, *returning], "outbound_first")


async def _return_first(context: RoadGraphContext, fixed: FixedLegs, turnaround: LoopTurnaround) -> TracedLoop:
    """帰りを先に決める組み立て（`RoadGraphEngine.trace_loops_from_turnaround`の2）。"""
    data: _TurnaroundData = turnaround.data
    leg_index = len(fixed.segments)
    returning = data.return_edge_indices
    ridden = [*fixed.edges, *returning]
    middle: list[int] = []
    stop = data.node
    if data.second_node is not None:
        stop = data.second_node
        middle_started = start_timer()
        # 手前の区間はまだ決まっていないので、走り出しの曲がりは行きを探したあと継ぎ目で確かめる。
        found = await run_step(
            lambda: forward_search(
                context, leg_index + 1, stop, None, traveled=traveled_columns(context, ridden),
            ).shortest_path(context, data.node, cost_lower_bound_to(context, leg_index + 1, data.node, start=stop))
        )
        add_elapsed_ms(context.trace_steps_ms, "return_first_middle", middle_started)
        if not found:
            raise RoutingError("return first: no path between the relays")
        middle = found
        ridden = [*ridden, *middle]
    outbound_started = start_timer()
    outbound = await run_step(
        lambda: forward_search(
            context, leg_index, fixed.last_node, fixed.last_step, traveled=traveled_columns(context, ridden),
        ).shortest_path(context, stop, cost_lower_bound_to(context, leg_index, stop, start=fixed.last_node))
    )
    add_elapsed_ms(context.trace_steps_ms, "return_first_outbound", outbound_started)
    if not outbound:
        raise RoutingError("return first: no outbound path found")
    inbound = [*middle, *returning]
    joints = [(outbound[-1], inbound[0], leg_index, leg_index + 1)]
    if middle:
        joints.append((middle[-1], returning[0], leg_index + 1, leg_index + 1))
    if not all(_turnable(context, *joint) for joint in joints):
        raise RoutingError("return first: cannot turn where the searched path meets the return")
    return _traced_loop(context, fixed, turnaround, outbound, inbound, "return_first")


def _turnable(context: RoadGraphContext, edge: int, then: int, leg: int, then_leg: int) -> bool:
    """区間`edge`（`leg`番のレグ）から区間`then`（`then_leg`番のレグ）へ、遷移があり、どちらのレグも禁止しない曲がりで
    進めるか。探索の外で継いだ所に使う（探索の中の曲がりは遷移の費用が決める）。"""
    if context.turn_structure.transitions_between([edge], [then])[0] < 0:
        return False
    return not prohibited_turns_along(context, [edge, then], [leg, then_leg]).any()


def _shortcut_relays(context: RoadGraphContext, fixed: FixedLegs, data: _TurnaroundData, loop: TracedLoop) -> TracedLoop:
    """`RoadGraphEngine.shortcut_relays`の本体。区間の境の位置は、経路の先頭からその境までの区間の数で持つ。"""
    path = list(loop.data)
    legs = list(loop.leg_of_edge)
    fixed_count = len(fixed.edges)
    lengths = context.statics.edge_length_m
    window_m = context.tuning.value("search.relay_shortcut_window_ratio") * float(lengths[path].sum())
    depth = int(context.tuning.value("search.relay_shortcut_depth"))
    nodes = context.lazy_graph.edge_from[path].tolist()
    relays = [relay for relay in (data.node, data.second_node) if relay is not None and relay in nodes[fixed_count + 1:]]
    pending = deque((nodes.index(relay, fixed_count + 1), 1) for relay in relays)
    # 中継点の位置が違っても窓の両端が同じになることがあり、経路が変わるまでは同じ窓の探し直しは同じ道を返す。
    searched: set[tuple[int, int]] = set()
    while pending:
        position, level = pending.popleft()
        if level > depth:
            continue
        cumulative = np.concatenate([[0.0], np.cumsum(lengths[path])])
        x = max(fixed_count, min(position, int(np.searchsorted(cumulative, cumulative[position] - window_m, "right")) - 1))
        y = min(len(path), max(position, int(np.searchsorted(cumulative, cumulative[position] + window_m, "left"))))
        if x >= y or (x, y) in searched:
            continue
        searched.add((x, y))
        replacement = _window_replacement(context, path, legs, x, y)
        if replacement is None or replacement == path[x:y]:
            continue
        shift = len(replacement) - (y - x)
        legs[x:y] = [legs[x]] * len(replacement)
        path[x:y] = replacement
        searched.clear()
        # 窓の中の中継点は道ごと置き換わったので落とし、先の中継点は置き換えで増減した区間の数だけずらす。
        moved = [(p if p <= x else p + shift, at) for p, at in pending if p <= x or p >= y]
        levels: dict[int, int] = {}
        for p, at in [*moved, (x, level + 1), (x + len(replacement), level + 1)]:
            levels[p] = min(at, levels.get(p, at))
        pending = deque(levels.items())
    if path == loop.data:
        return loop
    return replace(loop, data=path, leg_of_edge=legs, distance_km=path_km(context, path))


def _window_replacement(context: RoadGraphContext, path: list[int], legs: list[int], x: int, y: int) -> list[int] | None:
    """経路`path`の区間の境`x`から`y`までを、窓の外の区間に走った道を避ける罰を置いて`x`の区間のレグで探し直した道。両端が
    同じ交差点なら空の道（窓の輪を切り落とす）。窓の先の区間へ曲がれない・道が無いならNone。"""
    lazy_graph = context.lazy_graph
    start, goal = int(lazy_graph.edge_from[path[x]]), int(lazy_graph.edge_to[path[y - 1]])
    leg = legs[x]
    if start == goal:
        if x == 0 or y == len(path):
            return None
        found: list[int] = []
        last, last_leg = path[x - 1], legs[x - 1]
    else:
        previous = LastStep(path[x - 1], legs[x - 1]) if x > 0 else None
        searched = forward_search(
            context, leg, start, previous, traveled=traveled_columns(context, [*path[:x], *path[y:]]),
        ).shortest_path(context, goal, cost_lower_bound_to(context, leg, goal, start=start))
        if not searched:
            return None
        found = searched
        last, last_leg = found[-1], leg
    if y < len(path) and not _turnable(context, last, path[y], last_leg, legs[y]):
        return None
    return found


def _traced_loop(
    context: RoadGraphContext, fixed: FixedLegs, turnaround: LoopTurnaround, outbound: list[int], inbound: list[int],
    composition: str,
) -> TracedLoop:
    """前段の道に仕上げの往路`outbound`と帰り`inbound`を継いだ周回。"""
    path, leg_of_edge = fixed.joined(outbound, inbound)
    distance_km = path_km(context, path)
    logger.debug(
        "trace_loops_from_turnaround composition=%s bearing=%d relays=%d loop_km=%.1f",
        composition, turnaround.bearing, 1 if turnaround.data.second_node is None else 2, distance_km,
    )
    return TracedLoop(
        bearing=turnaround.bearing if fixed.closes else None, distance_km=distance_km, data=path,
        leg_of_edge=leg_of_edge, waypoint_offsets=fixed.waypoint_offsets,
        reversible=fixed.reversible and bool(fixed.segments),
    )


class RoadGraphEngine:
    """評価条件は解決済みの値だけを受け取る（既定を持たない）。組み立ては
    `services/route_generation_setup.py: assemble_route_generation_setup`だけが行う。"""

    def __init__(
        self,
        graph_service: GraphService,
        weather_service: WeatherService,
        *,
        cost_preference: CostPreference,
        road_avoidance: Mapping[str, AvoidanceLevel],
        ride_bands: Sequence[RideBandMark],
        assumed_speed_kmh: float,
        settings: ModelSettings,
    ):
        self._graph_service = graph_service
        # 仮定巡航速度（km/h、リクエスト単位で上書き可）。各Edgeの通過予定時刻・区間の
        # 到達予想時刻・所要時間の算出に使う。
        self._assumed_speed_kmh = assumed_speed_kmh
        self._weather_service = weather_service
        # 費目の帳簿の式の利用者の値（つまみと費用の軸ごとの倍率）。較正値を読んで帳簿の係数にするのは組み立てるとき。
        self._cost_preference = cost_preference
        # 道のレイヤの行→避け方の段。
        self._road_avoidance = road_avoidance
        # 較正値・道の区分・費用の軸の定義。1回の生成の間は、管理APIが全体を差し替えてもこの写しを読む。
        self._settings = settings
        # 避け方の段→区間の費用の倍率。
        self._avoidance_multipliers = level_multipliers(settings.tuning)
        # 地図に描いた走りたい帯（要求の印の並び）と、帯に沿う区間の費用の倍率。
        self._ride_bands = ride_bands
        self._ride_band_multiplier = ride_band_cost_multiplier(settings.tuning)
        # 交差点でのターンの費用（秒）。
        self._turn_cost = turn_cost(settings.tuning)
        self._cost_axes = settings.cost_axes

    @property
    def settings(self) -> ModelSettings:
        return self._settings

    async def _build_search_graph(
        self, bbox: BoundingBox, disc: SearchDisc | None, origin: Coordinates, now: datetime, first_point: Coordinates | None,
        radius_km: float,
    ) -> _SearchGraph | None:
        """bboxに対する探索用グラフ（lazy_graph）＋bbox全体ぶんのコスト配列を構築する。円`disc`があれば、区間はその円で切り出す。
        風の時別予報が無いときの風（出発時点の値）は`origin`（起点）の地点で決める。時別予報は`bbox`を覆う格子点ごとに引く。
        準備の往路の交通規制は、`first_point`（最初の置いた点。無ければ`radius_km`の先）へ着く見込みまでの時間帯で判定する。

        `GraphService.get_search_slice`が切り出した区間の材料から探索の材料の表（`SearchMaterials`）を組み、費目の帳簿の式
        （`domain/ledger_costs.py`）でコスト配列を**bbox全体ぶん1回だけ**numpyで合成する。探索本体へは合成済みのnumpy配列を
        そのまま渡すだけにする。
        """
        stage_started = start_timer()
        road = await self._graph_service.get_search_slice(bbox, disc, self._settings.road_classes)
        slice_ms = elapsed_ms(stage_started)
        if road.edge_count == 0:
            return None

        weather_started = start_timer()
        # 探索範囲を覆う格子点ごとの時別の風と気温の予報（MSMのローカルファイルから読む。外部API呼び出しは無い）。
        weather_series = await run_step(self._weather_service.get_weather_forecast_lattice, bbox)
        weather_ms = elapsed_ms(weather_started)

        materials_started = start_timer()
        materials_steps_ms: dict[str, int] = {}
        cost_material_ids = burden_material_ids(self._cost_axes)

        def search_materials() -> tuple[EdgeMaterialColumns, SearchMaterials]:
            # 切り出した区間の材料は、探索の材料の表と時刻で変わる交通規制の両方が読む（列の切り出しを1回で済ませる）。
            arrays = material_arrays_of(road, self._settings.tuning)
            return arrays, build_search_materials(arrays, materials_steps_ms, cost_material_ids, self._settings.road_classes)

        material_arrays, materials = await run_step(search_materials)
        materials_ms = elapsed_ms(materials_started)
        # 通過予定時刻の基準（出発時刻）。
        start = as_series_time(now)

        graph_started = start_timer()
        lazy_graph = await run_step(build_lazy_road_graph, road.edge_from, road.edge_to, road.node_count)
        graph_ms = elapsed_ms(graph_started)

        # --- bbox全体ぶんのコスト配列の合成（レグごと。まず起点から離れる往路レグ） ---
        cost_started = start_timer()
        def compose_outbound() -> tuple[np.ndarray, LegCostComposer, LegCostArrays]:
            search_masks = compute_search_exclusion(materials, self._road_avoidance, self._avoidance_multipliers)
            regulations = TimedRegulations(
                road.network, road.rows,
                ColumnsOrEmpty(material_arrays.columns, road.edge_count, self._settings.road_classes),
                search_masks, self._settings.road_classes, self._road_avoidance, self._avoidance_multipliers)
            composer = LegCostComposer(
                materials, search_masks,
                weather_series, start, self._assumed_speed_kmh, lazy_graph.edge_rows,
                material_fills=MaterialFills(numeric_means=road.network.numeric_means),
                burden_fills=network_burden_fills(road.network, self._settings),
                settings=self._settings,
                parameters=ledger_parameters(self._cost_preference, self._settings.tuning),
                ride_bands=RideBandRows.of(self._ride_bands, road.edge_ends(), self._ride_band_multiplier),
                regulations=regulations,
            )
            # 準備の往路は所要の見込みを持たない（届く先が決まらない）ので、規制は最初の置いた点（無ければ届く見込みの半径）までの
            # 直線距離×迂回率÷巡航速度の時間帯で判定する。
            reach_hours = (straight_line_hours(origin, first_point, composer.speed_kmh, ROUTE_DETOUR_RATIO)
                           if first_point is not None else cruise_hours(radius_km * ROUTE_DETOUR_RATIO, composer.speed_kmh))
            # 置いた点を寄せてよいノードは、この時間帯に除く区間（時刻で変わる交通規制を含む）から求める。
            return (composer.excluded_during((0.0, reach_hours)), composer,
                    composer.compose("outbound", 0.0, +1, regulation_hours=(0.0, reach_hours)))

        excluded, composer, outbound = await run_step(compose_outbound)
        cost_ms = elapsed_ms(cost_started)

        total_ms = elapsed_ms(stage_started)
        logger.info(
            "_build_search_graph edges=%d nodes=%d slice_ms=%d weather_ms=%d materials_ms=%d (%s) "
            "cost_ms=%d graph_ms=%d total_ms=%d speed_kmh=%.1f",
            road.edge_count, road.node_count, slice_ms, weather_ms, materials_ms, steps_note(materials_steps_ms),
            cost_ms, graph_ms, total_ms,
            self._assumed_speed_kmh,
        )

        return _SearchGraph(
            road=road,
            lazy_graph=lazy_graph,
            composer=composer,
            outbound=outbound,
            node_lat=road.node_lat,
            node_lon=road.node_lon,
            excluded=excluded,
        )

    async def _build_search_structures(
        self, search: _SearchGraph
    ) -> tuple[NodeSpatialIndex, np.ndarray, np.ndarray, SearchGraphStatics, TurnExpandedStructure]:
        """最寄りNodeの索引・置いた点を寄せてよいNode・通れる区間（区間の番号順）・CSR・ターン構造を組む。

        索引の候補は実際に経路探索可能な（Hard Constraint通過後も区間が1本以上残る）Nodeに
        絞る。絞らないと、幹線道路（highway=trunk等）にしか接続していない地理的最近傍Node
        （駅前が国道の交差点に直接面する場所が実例）が選ばれ、そこがHard Constraint除外後の
        グラフ上では孤立点になるため、すべての折返し点・経由地への探索が"no path found"で失敗する。
        区間が残っていても出て戻れないNode（孤立した小さな塊・一方通行の袋）は、置いた点を寄せるときに
        外す（`domain/node_spatial_index.py: snap_to_accessible_node`）。
        """
        started = start_timer()
        road = search.road
        routable = await run_step(
            compute_routable_nodes, road.edge_from, road.edge_to, search.excluded, road.node_count,
        )
        node_index = await run_step(build_node_spatial_index, search.node_lat, search.node_lon, routable)
        statics = await run_step(build_search_graph_statics, search.lazy_graph, search.composer.distance_m)
        passable = ~search.excluded[search.lazy_graph.edge_rows]
        accessible = await run_step(largest_strongly_connected_nodes, statics.csr, passable)
        index_ms = elapsed_ms(started)
        turn_started = start_timer()
        turn_structure = await run_step(self._build_turn_structure, search, statics)
        logger.info(
            "prepare structures edges=%d states=%d transitions=%d index_ms=%d turn_ms=%d",
            road.edge_count, turn_structure.state_count, len(turn_structure.target_state),
            index_ms, elapsed_ms(turn_started),
        )
        return node_index, accessible, passable, statics, turn_structure

    def _build_turn_structure(self, search: _SearchGraph, statics: SearchGraphStatics) -> TurnExpandedStructure:
        """状態＝有向区間の遷移構造。区間と頂点の階級・端のそばの向き・信号の交差点は道路網の配列の欄を読む。"""
        road, lazy_graph = search.road, search.lazy_graph
        network = road.network
        rows = road.rows[lazy_graph.edge_rows]
        return build_turn_expanded_structure(
            statics.csr, lazy_graph, np.asarray(network.edge_start_bearing_deg[rows], dtype=np.float64),
            np.asarray(network.edge_end_bearing_deg[rows], dtype=np.float64),
            np.asarray(network.edge_rank[rows], dtype=np.int64), self._turn_cost,
            np.asarray(network.node_signal_place[road.nodes], dtype=np.int32),
            np.asarray(network.node_max_rank[road.nodes], dtype=np.int64),
            np.asarray(network.node_branch_count[road.nodes], dtype=np.int16),
            search.composer.on_foot[lazy_graph.edge_rows],
        )

    async def prepare(
        self,
        origin: Coordinates,
        points: list[Coordinates],
        radius_km: float,
        now: datetime,
        *,
        covering_edge_ids: Sequence[str],
    ) -> RoadGraphContext | None:
        """`points`は置いた点（経由地・目的地）、`radius_km`は自由に選ぶ部分が届く見込みの半径（置いた点だけを
        つなぐなら0）。出発地と置いた点を覆う矩形をこの半径とマージンだけ広げるので、中継点がどの方位に選ばれても
        この1回の取得で足りる。`covering_edge_ids`は範囲に必ず入れる区間（送られた確定済みの経路）で、
        道路網から引いた両端の地点も矩形に含める。

        起点は出て戻れるNodeへ寄せ（`domain/node_spatial_index.py: snap_to_accessible_node`）、寄せられなければ`RoutingError`。"""
        # nowは出発時刻。区間ごとの通過時刻（風・昼夜）はここからの経過で決まる。
        margin_km = max(_BBOX_MARGIN_MIN_KM, radius_km * _BBOX_MARGIN_RATIO)
        bbox = self._graph_service.bbox_covering([origin, *points], covering_edge_ids, radius_km + margin_km)
        # 置いた点も範囲に入れる区間も無ければ、届く先は出発地からどの方位にも同じ半径なので、矩形の隅を切り出さない。
        disc = SearchDisc(origin, radius_km + margin_km) if not points and not covering_edge_ids else None

        search = await self._build_search_graph(bbox, disc, origin, now, points[0] if points else None, radius_km)
        if search is None:
            return None
        node_index, accessible, passable, statics, turn_structure = await self._build_search_structures(search)
        snapped = snap_to_accessible_node(node_index, accessible, origin, self._settings.tuning.value(SNAP_CORRECTION_ID))
        if snapped is None:
            raise RoutingError("no accessible node near origin")
        origin_node, moved = snapped
        if moved:
            logger.warning(
                "prepare moved origin to nearest accessible node lat=%.2f lon=%.2f",
                float(search.node_lat[origin_node]), float(search.node_lon[origin_node]),
            )

        return RoadGraphContext(
            road=search.road,
            origin_node=origin_node,
            node_index=node_index,
            accessible=accessible,
            passable=passable,
            lazy_graph=search.lazy_graph,
            composer=search.composer,
            legs=[search.outbound],
            origin=origin,
            node_lat=search.node_lat,
            node_lon=search.node_lon,
            statics=statics,
            turn_structure=turn_structure,
            turn_spec=self._turn_cost,
            transition_cost=search.composer.transition_costs(turn_search_seconds(turn_structure, self._turn_cost),
                                                             turn_structure.turn_kickoffs),
            tuning=self._settings.tuning,
        )

    def _trace_leg(
        self, context: RoadGraphContext, leg_index: int, from_node: int, to_node: int, cumulative_m: float,
        previous: LastStep | None,
    ) -> list[int] | None:
        """置いた点どうしを結ぶ区間を1本、A*で探す。区間0は`prepare`が合成済みの往路レグそのもので、
        ほかは区間の起点を基準点に、それまでの実距離ぶんの経過時間に置いて合成し`context.legs`へ足す。前の区間の最後の区間
        `previous`からの禁止の曲がりでは走り出さない。"""
        if leg_index == 0:
            leg = context.legs[0]
        else:
            leg = _fixed_leg(context, leg_index, from_node, to_node, cumulative_m)
            context.legs.append(leg)
        return forward_search(context, leg_index, from_node, previous).shortest_path(context, to_node)

    def resolve_end(self, context: RoadGraphContext, destination: Coordinates | None) -> ResolvedEnd | None:
        """仕上げの終点（`road_graph_context.py: resolve_end`）。前段と乗り換えの確かめへ渡す。"""
        return resolve_end(context, destination)

    async def trace_fixed_points(
        self, context: RoadGraphContext, waypoints: list[Coordinates], end: ResolvedEnd | None,
    ) -> FixedLegs:
        """前段: 出発地から、置いた経由地を置いた順に区間ごとのA*で結び、終点（`resolve_end`の結果）を仕上げへ渡す。
        経由地が無ければ出発地で止まる（区間は無い）。

        起点は`prepare`がスナップ済みのNodeをそのまま使い、経由地はここで起点と同じく出て戻れるNodeへスナップする。
        経由地か終点を寄せられなければ`RoutingError`。
        """
        if end is None:
            raise RoutingError("could not snap destination to road graph")
        end_node, end_point = end.node, end.point
        if not waypoints:
            return FixedLegs(segments=[], nodes=[context.origin_node], length_m=0.0, end_node=end_node, end_point=end_point)
        node_sequence = [context.origin_node]
        for point in waypoints:
            snapped = snap_point(context, point)
            if snapped is None:
                raise RoutingError("could not snap waypoints to road graph")
            node_sequence.append(snapped[0])

        trace_started = start_timer()
        context.legs = context.legs[:1]
        segments: list[list[int]] = []
        cumulative_m = 0.0
        for leg_index, (from_node, to_node) in enumerate(zip(node_sequence, node_sequence[1:])):
            segment = await run_step(
                self._trace_leg, context, leg_index, from_node, to_node, cumulative_m, last_step(segments))
            if segment is None:
                raise RoutingError("no path found between waypoints")
            segments.append(segment)
            cumulative_m += float(context.statics.edge_length_m[segment].sum())
        logger.info("trace_fixed_points legs=%d wall_ms=%d", len(segments), elapsed_ms(trace_started))
        return FixedLegs(
            segments=segments, nodes=node_sequence, length_m=cumulative_m, end_node=end_node, end_point=end_point,
        )

    async def select_loop_turnarounds(
        self,
        context: RoadGraphContext,
        fixed: FixedLegs,
        distance_km: float,
        distance_tolerance_km: float,
        pool_size: int,
    ) -> LoopTurnarounds:
        """距離ありの中継点（折返し点）の候補を、周回の見込みの1kmあたりの費用の安い順に選ぶ。

        1. 終点への逆向きの木（帰り）と、最後の固定点（経由地が無ければ起点）からの一対全木（往路）を1回ずつ求める
           （`domain/routing.py: build_turn_expanded_tree`、軸重み付きコスト）。前段で走った道（同じNode対の逆向きを含む）には
           帰りと同じ罰を置く。往路は帯の上限の距離までに積みうる木の費用の上界（`domain/routing.py: tree_cost_bound`）で打ち切る。
           点ごとの周回の見込みは、往路と帰りの費用の和を長さの和で割った1kmあたりの費用。
        2. 中継点1つの周回: 帯に入る点を選ぶ。経由地の無い周回は、木に沿った往路の**実距離**が周回のリングに入る点
           （`domain/route_search.py: turnaround_band`）、ほかは全長の見込み（前段＋往路＋帰り）が目標±許容に入る点
           （`domain/route_search.py: relay_band`）。どちらも最短実距離ではなく軸コスト最適経路の実距離で定義する——
           重みを極端に振った設定ほど往路が遠回りするため、最短実距離基準だと往路だけで目標の半分を超え距離フィルタで全滅する。
           行き来に来た道を戻るしかない点（袋小路の奥。`domain/connectivity.py: nodes_reached_without_retracing`の外）は
           帯に入れない——帰りの罰は袋小路を通れるよう有限なので、そこで折り返す周回は来た道を戻る。
        3. 帯の点を見込みの安い順に並べ、既採用候補と往路の重複率が重なりの上限（`domain/route_search.py: corridor_overlap_ratios`）を
           超えるもの・最小の間隔（`domain/route_search.py: turnaround_separation`）より近いものを飛ばして`pool_size`件採る
           （同一コリドー上の隣接点が上位を独占し似た周回が並ぶのを防ぐ）。埋まらなければ閾値を緩めた上限へ上げてやり直す。
        4. 経由地の無い周回では、中継点2つの周回（出発→1つ目→2つ目→出発）の1つ目の点を見込みの順に並べ
           （`domain/route_search.py: two_relay_firsts`）、組を段ごとに引き出す計画として返す（`select_pair_turnarounds`）。

        `context.legs`は前段のレグのあとに、往路（最後の固定点から離れるレグ）と帰り（終点へ向かうレグ）を置く。
        """
        statics = context.statics
        leg_index = len(fixed.segments)
        start_node = fixed.last_node
        fixed_m = fixed.length_m
        remaining_km = distance_km - fixed_m / 1000
        end_node = fixed.end_node
        nothing = LoopTurnarounds([], None)
        # 往路レグを、見込み所要時間（残りの距離の半分÷巡航速度）ぶんの時刻ビンで組み直す。
        # 木は出発からの経過時間を持ち回れるため、風を推定ではなく実際の経過時間で引ける。
        outbound = await run_step(_outbound_leg, context, leg_index, fixed_m, remaining_km)
        # 帰りレグ: 終点へ向かうレグとして、全長の目標ぶんの所要時間を終点への到着予定時刻に置く。
        inbound = await run_step(_inbound_leg, context, distance_km, remaining_km)
        context.legs = [*context.legs[:leg_index], outbound, inbound]
        traveled = traveled_columns(context, fixed.edges)

        # 中継点2つの周回は、経由地の無い周回だけに作る。
        uses_ring = fixed.closes and leg_index == 0
        if uses_ring:
            ring_lower_m, outbound_upper_m = turnaround_ring_m(distance_km, distance_tolerance_km, context.tuning)
            band_km = (ring_lower_m / 1000, outbound_upper_m / 1000)
            outbound_upper_m = max(outbound_upper_m, two_relay_first_range_m(distance_km, context.tuning)[1])
        else:
            outbound_upper_m = LengthBand.from_km(distance_km, distance_tolerance_km).upper_m - fixed_m
            band_km = ((distance_km - distance_tolerance_km), (distance_km + distance_tolerance_km))
        if outbound_upper_m <= 0:
            logger.info("select_turnarounds fixed_km=%.1f exceeds the target", fixed_m / 1000)
            return nothing
        tree_started = start_timer()
        backward_tree = await run_step(
            lambda: backward_search(context, leg_index + 1, end_node, traveled=traveled).tree(context)
        )

        def outbound_tree() -> TurnExpandedTree:
            search = forward_search(context, leg_index, start_node, fixed.last_step, traveled=traveled)
            cost_limit = tree_cost_bound(
                context.turn_structure, search.edge_cost, statics.edge_length_m, outbound_upper_m, transition_cost=search.transition_cost,
            )
            return search.tree(context, cost_limit=cost_limit)

        tree = await run_step(outbound_tree)
        tree_ms = elapsed_ms(tree_started)

        def select_from_tree() -> _TurnaroundSelection:
            length = tree.node_length_m
            # 通れるかは往路のレグで決める（時刻で変わる交通規制は、レグの時間帯で通れない区間がある）。
            candidates = nodes_reached_without_retracing(
                statics.csr, np.isfinite(outbound.cost_lazy), context.accessible, [start_node, end_node],
            )
            candidates[[start_node, end_node]] = False
            loop_cost = tree.node_cost + backward_tree.node_cost
            loop_length_m = length + backward_tree.node_length_m
            if uses_ring:
                in_band = turnaround_band(
                    length, backward_tree.node_length_m, distance_km, distance_tolerance_km, context.tuning,
                )
            else:
                in_band = relay_band(
                    fixed_m, length, backward_tree.node_length_m, distance_km, distance_tolerance_km, context.tuning,
                )
            band = np.flatnonzero(in_band & candidates)
            ranked = band[order_by_cost_per_km(band, loop_cost[band], loop_length_m[band])]
            ranked_list = ranked.tolist()
            far_enough = turnaround_separation(
                ranked_list, context.node_lat[ranked], context.node_lon[ranked],
                float(context.node_lat[context.origin_node]), context.tuning,
            )
            # 閾値を昇順に渡すと、埋まらなかったときの緩和までを1回の呼び出しで行う。
            picked = select_diverse_by_overlap(
                ranked_list, TreePathOverlap(tree), corridor_overlap_ratios(context.tuning), pool_size, far_enough,
            )
            singles = [
                turnaround for turnaround in (
                    _turnaround(context, tree, backward_tree, node, None,
                                (fixed_m + float(loop_length_m[node]), float(loop_cost[node])))
                    for node in picked
                )
                if turnaround is not None
            ]
            pairs = None
            if uses_ring:
                reached = np.flatnonzero(candidates & np.isfinite(loop_cost))
                firsts = two_relay_firsts(
                    reached, loop_cost[reached], loop_length_m[reached], length[reached],
                    context.node_lat[reached], context.node_lon[reached], distance_km, context.tuning,
                )
                if firsts:
                    pairs = _PairPlan(
                        tree=tree, return_tree=backward_tree, candidates=candidates, firsts=firsts,
                        band=LengthBand.from_km(distance_km, distance_tolerance_km),
                    )
            return _TurnaroundSelection(
                len(band), LoopTurnarounds(singles, pairs), int(np.isfinite(tree.node_cost).sum()),
            )

        # 木のあとの処理（帯・並べ・間引き・往路の取り出し）は帯の点の数だけ重いので、スレッドの先で流す。
        selection = await run_step(select_from_tree)
        turnarounds = selection.turnarounds
        firsts = 0 if turnarounds.pairs is None else len(turnarounds.pairs.firsts)
        logger.info(
            "select_turnarounds ring_nodes=%d selected=%d two_relay_firsts=%d pool=%d reached=%d "
            "ring_km=[%.1f,%.1f] fixed_km=%.1f tree_ms=%d total_ms=%d",
            selection.ring_nodes, len(turnarounds.singles), firsts, pool_size, selection.reached_nodes,
            band_km[0], band_km[1], fixed_m / 1000, tree_ms,
            elapsed_ms(tree_started),
        )
        return turnarounds

    async def select_pair_turnarounds(
        self, context: RoadGraphContext, fixed: FixedLegs, pairs: "_PairPlan", counts: tuple[int, int],
        previous: tuple[int, int], per_km_cap: float,
    ) -> PairStage:
        """中継点2つの周回の組のうち、1つ目を見込みの順に`counts[0]`点、1つ目ごとに2つ目を`counts[1]`点まで取ったもので、
        前の段（`previous`の数）で返していない組を返す。

        2つ目の並びは1つ目ごとに1回だけ作り、計画`pairs`に残して次の段で使い回す。1つ目からの一対全木（走った道に罰を
        置いた帰りのレグ）を、状態の費用に終点への下界を足した値で、1kmあたりの費用の打ち切り`per_km_cap`（打ち切らないなら無限大）×
        長さの上限から1つ目までの往路の費用を引いた値で打ち切る——それより高い組は、見込みの時点で`per_km_cap`より高い。2つ目は3つの区間の
        見込み（`domain/route_search.py: two_relay_seconds`）の安い順に並べる。
        """
        first_count, second_count = counts
        previous_firsts, previous_seconds = previous
        turnarounds: list[LoopTurnaround] = []
        for position, first in enumerate(pairs.firsts[:first_count]):
            if first not in pairs.seconds:
                pairs.seconds[first], pairs.middles[first], pairs.estimates[first] = await run_step(
                    _pair_seconds, context, fixed, pairs, first, per_km_cap, second_count,
                )
            seconds = pairs.seconds[first]
            lengths, costs = pairs.estimates[first]
            skip = previous_seconds if position < previous_firsts else 0
            for at in range(skip, min(second_count, len(seconds))):
                second = int(seconds[at])
                turnaround = _turnaround(
                    context, pairs.tree, pairs.return_tree, first, second, (float(lengths[at]), float(costs[at])),
                    pairs.middles[first].get(second),
                )
                if turnaround is not None:
                    turnarounds.append(turnaround)
        # 1つ目を出し切った段では、どの1つ目の2つ目の並びも作り終えている。
        all_firsts = first_count >= len(pairs.firsts)
        exhausted = all_firsts and all(len(seconds) <= second_count for seconds in pairs.seconds.values())
        return PairStage(turnarounds, all_firsts, exhausted)

    def loop_cost_per_km(self, context: RoadGraphContext, loop: TracedLoop) -> float:
        """組み立てた周回の、組み立てた向きの1kmあたりの費用（秒）。候補を評価する前に並べるのに使う。"""
        return float(seconds_per_km(traced_cost_seconds(context, loop), loop.distance_km * 1000))

    async def select_via_nodes(self, context: RoadGraphContext, fixed: FixedLegs, max_routes: int) -> list[TracedLoop]:
        """距離なしの仕上げの候補（`road_graph_via_routes.py: select_via_nodes`）。"""
        return await road_graph_via_routes.select_via_nodes(context, fixed, max_routes)

    async def select_fastest_route(self, context: RoadGraphContext, fixed: FixedLegs) -> TracedLoop | None:
        """所要時間が最短の基準線（`road_graph_via_routes.py: select_fastest_route`）。"""
        return await road_graph_via_routes.select_fastest_route(context, fixed)

    async def trace_loops_from_turnaround(
        self, context: RoadGraphContext, fixed: FixedLegs, turnaround: LoopTurnaround,
    ) -> list[TracedLoop]:
        """前段の道に、中継点`turnaround`を通る仕上げ（最後の固定点→中継点→終点）を2通りに組んで継ぐ。組めた組み立てを
        この順に返し、どちらも組めなければ`RoutingError`。

        1. 行きを先に決める: 往路（最後の固定点からの一対全木の道、`select_loop_turnarounds`で確定済み）に、それまでに
           走った道を避けた帰り（中継点→終点のA*）を継ぐ。2つ目の中継点があれば、中継点→2つ目の中継点→終点の2回のA*で継ぐ
           （中継点→2つ目の中継点は、`select_pair_turnarounds`が2つ目を並べた木の道を取り置いていれば、探さずにそれを使う）。
        2. 帰りを先に決める: 帰り（終点への逆向きの木の道、確定済み）の手前に、前段の道と帰りを避けた行き（最後の固定点→
           中継点のA*）を継ぐ。2つ目の中継点があれば2つを逆の順に通り、2つ目の中継点→中継点、最後の固定点→2つ目の中継点の
           順に探す。行きは帰りが決まってから探すので、継ぎ目の曲がりは探索の外で決まる。そこで曲がれない（遷移が無いか、
           どちらかのレグが禁止した曲がり）なら組めない。

        どちらも実際に走る向きに探すので、一方通行・曲がれない所・走りたい帯の向きは探索の中で効く。後から探す道は、走った区間
        ＋同一Node対の逆方向Edgeに走った道を避ける罰を置いた写し（`avoiding_traveled`）で探す。時刻ビンを張ったレグでは全ビンの
        同じ列に置く——どの時刻に通っても「走った道をなぞる」ことに変わりはない。倍率は有限のため、走った道を戻る以外に道が無い
        区間（袋小路・起点付近の単一の道）はそのまま通れる。

        中継点までは往路のレグ、中継点から先は帰りのレグ（`select_loop_turnarounds`が合成済み）で探す。経由地の無い周回は
        回る向きを組む段で選んでいるので、評価の段で逆回りを作らない（`TracedLoop.reversible`が偽）。経由地を置いた周回は、
        どちらの組み立ても置いた区間を先に走るので、逆に回るかは評価の段に任せる（`FixedLegs.reversible`のまま）。
        """
        loops: list[TracedLoop] = []
        failures: list[str] = []
        for compose in (_outbound_first, _return_first):
            try:
                loops.append(await compose(context, fixed, turnaround))
            except RoutingError as exc:
                failures.append(str(exc))
        if not loops:
            raise RoutingError(f"turnaround bearing={turnaround.bearing}: {'; '.join(failures)}")
        return loops

    async def shortcut_relays(
        self, context: RoadGraphContext, fixed: FixedLegs, turnaround: LoopTurnaround, loop: TracedLoop,
    ) -> TracedLoop:
        """`turnaround`を通って組んだ周回`loop`の、中継点の前後の道を探し直して置き換えた周回（置き換える所が無ければ`loop`）。

        中継点で区画を回る・行って戻るような輪は、中継点を必ず通ることから生まれ、中継点の前後の道が局所的に最良でない。
        中継点に着く区間の境から、道のりで前後へ周回の長さの`search.relay_shortcut_window_ratio`倍ずつ離れた境（前段の
        道と経路の終わりの外へは出さない）の間を窓とし、窓の外の区間に走った道を避ける罰を置いて、窓の始まりの区間のレグで
        探し直す。窓の両端が同じ交差点なら、窓の道を切り落とす。探した道の終わりから窓の先の区間へ曲がれなければ置き換えない。
        置き換えた継ぎ目にも輪が出うるので、窓の両端を新しい中継点として、中継点から`search.relay_shortcut_depth`段まで
        繰り返す。置き換えた道は多くは短くなるが長くもなりうるので、距離は置き換えたあとの長さで見る。
        """
        started = start_timer()
        shortened = await run_step(_shortcut_relays, context, fixed, turnaround.data, loop)
        add_elapsed_ms(context.trace_steps_ms, "shortcut", started)
        return shortened

    def build_traced_from_edge_ids(
        self, context: RoadGraphContext, edge_ids: tuple[str, *tuple[str, ...]], waypoints: list[Coordinates],
        end: ResolvedEnd | None,
    ) -> TracedLoop:
        """クライアントが組み立てたEdge id列を、評価できる経路として検証して`TracedLoop`にする。

        区間の乗り換えで使う。フロントは候補の`edge_ids`から
        「Aの前半＋Bの後半」を作って送り返すため、**このグラフに実在し・探索から除く区間を通らず・順につながり・
        起点から始まり・終点（目的地、無ければ出発地）へ着く**ことをここで確かめる（送られた列をそのまま信じると、
        評価は成功するのに経路として成立しないルートが候補一覧へ並ぶ。周回どうしを乗り換えた経路が出発地へ戻ることもここで決まる）。

        置いた経由地は生成と同じNodeへ寄せ、組んだ経路の中で置いた順に通る所を探す（`domain/loop_routing.py: waypoint_offsets_along`）。

        終点（`resolve_end`の結果）は生成と同じ所で決めるため、比べる相手は元の候補が実際に終わったNodeになる。

        時刻で変わる交通規制は、区間を通るレグの時間帯で照らす。レグは生成と同じ形で、この経路自身の距離から作る
        （`_spliced_legs`）。
        """
        resolved = [lazy_index_of(context, edge_id) for edge_id in edge_ids]
        unknown = [edge_id for edge_id, index in zip(edge_ids, resolved, strict=True) if index is None]
        if unknown:
            # 区間の鍵はOSMの道のidを含むため、常時のログへ載る例外の文には件数だけを書く（logging.md 基本原則4）。
            logger.debug("経路に未知のEdgeが含まれています first=%s", unknown[0])
            raise RoutingError(f"経路に未知のEdgeが含まれています count={len(unknown)}")
        path = [index for index in resolved if index is not None]
        # 除く区間は秒も費用も無限で、評価できる値が無い（生成したときから区分やハードフィルタが変わると送られうる）。
        impassable = int(np.count_nonzero(~context.passable[path]))
        if impassable:
            raise RoutingError(f"経路が探索から除く区間を通ります count={impassable}")
        lazy_graph = context.lazy_graph
        tails = [int(lazy_graph.edge_from[index]) for index in path]
        heads = [int(lazy_graph.edge_to[index]) for index in path]
        if tails[0] != context.origin_node:
            refuse_at_nodes(context, "経路が起点から始まっていません", expected=context.origin_node, actual=tails[0])
        for index, (head, following_tail) in enumerate(zip(heads, tails[1:])):
            if head != following_tail:
                refuse_at_nodes(
                    context, f"経路がつながっていません index={index}", to_node=head, next_from_node=following_tail,
                )
        if end is None:
            raise RoutingError("終点を道路網へ寄せられません")
        if heads[-1] != end.node:
            refuse_at_nodes(context, "経路が終点に着いていません", expected=end.node, actual=heads[-1])

        lengths = context.statics.edge_length_m[path].tolist()
        total_m = sum(lengths)
        nodes = [tails[0], *heads]
        snapped = [snap_point(context, point) for point in waypoints]
        waypoint_offsets = waypoint_offsets_along(nodes, [None if snap is None else snap[0] for snap in snapped])
        leg_of_edge = _spliced_legs(context, nodes, lengths, waypoint_offsets)
        # 時刻で変わる交通規制は、区間を通るレグの時間帯で除くことがある（上の確かめは時刻で変わらない除外だけを見る）。
        blocked = sum(not np.isfinite(context.legs[leg].cost_lazy[index]) for index, leg in zip(path, leg_of_edge, strict=True))
        if blocked:
            raise RoutingError(f"経路が、通る時間帯に探索から除く区間を通ります count={blocked}")
        prohibited = int(np.count_nonzero(prohibited_turns_along(context, path, leg_of_edge)))
        if prohibited:
            raise RoutingError(f"経路が、通る時間帯に禁止の曲がりを通ります count={prohibited}")
        return TracedLoop(
            bearing=None, distance_km=round(total_m / 1000, DISTANCE_KM_DECIMALS), data=path, leg_of_edge=leg_of_edge,
            waypoint_offsets=waypoint_offsets, reversible=False,
        )

    def is_loop_too_similar(
        self, context: RoadGraphContext, fixed: FixedLegs, candidate: TracedLoop, accepted: list[TracedLoop]
    ) -> bool:
        """`candidate`が`accepted`のいずれかと、前段のあとの道（往路＋帰り）で
        重なりの上限（`domain/route_search.py: loop_max_overlap_ratio`）を超えて重複するか。前段の道は全候補で同じなので比べない。進行方向を無視して
        比較するため、「同じ周回の逆回り」（往路と帰りが入れ替わっただけ）や「往路は違うが
        帰りが同じ裏道へ収束する」周回のどちらも同じ判定で弾ける。`TracedLoop.data`は
        区間の番号列（前段＋往路＋帰り、`trace_loops_from_turnaround`参照）。
        """
        fixed_count = len(fixed.edges)
        candidate_lengths = physical_segments(context, candidate.data[fixed_count:])
        max_ratio = loop_max_overlap_ratio(context.tuning)
        for other in accepted:
            ratio = physical_overlap_ratio(candidate_lengths, physical_segments(context, other.data[fixed_count:]))
            if ratio > max_ratio:
                logger.debug(
                    "loop dedup rejected bearing=%s overlap_ratio=%.2f vs accepted bearing=%s",
                    candidate.bearing, ratio, other.bearing,
                )
                return True
        return False

    def loop_shapes(self, context: RoadGraphContext, traced: list[TracedLoop]) -> list[LoopShape]:
        """候補ごとの周回の形の測り（`domain/loop_routing.py: loop_shape`）。"""
        shapes = []
        lazy_graph = context.lazy_graph
        for candidate in traced:
            total_m = float(context.statics.edge_length_m[candidate.data].sum())
            once_m = sum(physical_segments(context, candidate.data).values())
            nodes = np.append(lazy_graph.edge_from[candidate.data], lazy_graph.edge_to[candidate.data[-1]])
            shapes.append(loop_shape(context.node_lat[nodes], context.node_lon[nodes], total_m,
                                     1.0 - once_m / total_m if total_m > 0 else 0.0))
        return shapes

    async def evaluate_loops(
        self, context: RoadGraphContext, traced: list[TracedLoop], start_time: datetime
    ) -> list[EvaluatedRoute]:
        """選んだ経路を応答の候補へ組み立てる（`road_graph_candidates.py: evaluate_routes`）。"""
        return await evaluate_routes(context, traced, start_time)


def _fixed_leg(context: RoadGraphContext, leg_index: int, from_node: int, to_node: int, cumulative_m: float) -> LegCostArrays:
    """置いた点どうしの2つ目からの区間のレグ: 区間の起点を基準点に、それまでの実距離`cumulative_m`ぶんの経過時間に置く。"""
    leg_start = cruise_hours(cumulative_m / 1000, context.composer.speed_kmh)
    # 経由地のあいだのレグは所要の見込みを持たないので、規制は区間の両端の直線距離×迂回率÷巡航速度の時間帯で判定する。
    reach_hours = straight_line_hours(node_coordinates(context, from_node), node_coordinates(context, to_node),
                                      context.composer.speed_kmh, ROUTE_DETOUR_RATIO)
    return context.composer.compose(
        leg_name(leg_index), leg_start, +1, regulation_hours=(leg_start, leg_start + reach_hours),
    )


def _outbound_leg(context: RoadGraphContext, leg_index: int, fixed_m: float, remaining_km: float) -> LegCostArrays:
    """最後の固定点から離れるレグ: 前段の実距離`fixed_m`ぶんの経過時間から、残り`remaining_km`の半分を走る見込みの時刻ビンで組む。"""
    return context.composer.compose(
        leg_name(leg_index), cruise_hours(fixed_m / 1000, context.composer.speed_kmh), +1,
        duration_hours=leg_duration_hours(remaining_km, context.composer.speed_kmh),
    )


def _inbound_leg(context: RoadGraphContext, distance_km: float, remaining_km: float) -> LegCostArrays:
    """距離ありの帰りレグ: 終点を基準点に、全長の目標ぶんの所要時間（目標距離÷仮定速度）を終点への到着予定時刻に置く
    （距離フィルタが目標±許容を強制するため定数扱いできる）。"""
    return context.composer.compose(
        "inbound", cruise_hours(distance_km, context.composer.speed_kmh), -1,
        duration_hours=leg_duration_hours(remaining_km, context.composer.speed_kmh),
    )


def _spliced_legs(
    context: RoadGraphContext, nodes: list[int], lengths: list[float], waypoint_offsets: list[int],
) -> list[int]:
    """乗り換えた経路（通るノードの列`nodes`・区間の長さ`lengths`）の区間ごとのレグの添字を生成と同じ形で振り、その添字の
    レグを`context.legs`へ作る。置いた経由地を通る所（`waypoint_offsets`）までは置いた点どうしの区間ごとのレグ、最後の
    経由地から先は長さの半分で往路と帰りに割る（経由地を通らなければ、経路の全体を割る）。"""
    context.legs = context.legs[:1]
    leg_of_edge: list[int] = []
    starts = [0, *waypoint_offsets]
    fixed_m = 0.0
    for leg_index, (start, stop) in enumerate(zip(starts, starts[1:])):
        if leg_index > 0:
            context.legs.append(_fixed_leg(context, leg_index, nodes[start], nodes[stop], fixed_m))
        leg_of_edge.extend([leg_index] * (stop - start))
        fixed_m += sum(lengths[start:stop])
    leg_index = len(waypoint_offsets)
    rest = lengths[starts[-1]:]
    remaining_km = sum(rest) / 1000
    context.legs = [
        *context.legs[:leg_index],
        _outbound_leg(context, leg_index, fixed_m, remaining_km),
        _inbound_leg(context, fixed_m / 1000 + remaining_km, remaining_km),
    ]
    leg_of_edge.extend(leg_index + half for half in leg_of_edge_by_half(rest))
    return leg_of_edge

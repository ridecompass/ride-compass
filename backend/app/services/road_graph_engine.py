"""Road Graph + 辺基準グラフ探索（A*/一対全Dijkstra、lazy評価）の自前ルーティングエンジン。

`RouteGenerator`が探索を委譲する先。構造と各段の役割は
docs/modules/backend/routing-engine.mdが持つ。ここには、このファイルを変更するときに
破ってはいけないことだけを書く。

- **Road Graphの取得は1リクエストにつき1回だけ。** 候補ごとにbboxで問い合わせず、
  `prepare`が取った1つのグラフを全候補で共有する。
- **Edgeコストはbbox全体ぶんを1回だけnumpyで合成し、探索へは配列のまま渡す。**
  探索中にPythonのコールバックもEdgeごとのオブジェクトも作らない。
- **候補ごとの探索は直列に実行する。** `trace_loop_from_turnaround`が共有のコスト配列を
  一時的に書き換えるため、並列化と両立しない。

割り切り: 同一Node間の並行Edgeは`build_lazy_road_graph`が元の行の小さい1本へ解消する
（トポロジはリクエストごとに変わるコストに依らず決める）。そのため並行Edgeの一方だけが0次
フィルタで除外されると、許可される側ではなく行の小さい側が残り、そのNode対が到達不能になりうる。曲がる所の禁止も残った側の
曲がりのものだけが効くので、残った側が禁止の腕で落ちた側が通れる腕なら、その入る区間からはそのNode対へ曲がれない。
"""

import asyncio
import logging
from itertools import zip_longest
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime

import numpy as np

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
from app.domain.cost_axes import burden_material_ids
from app.domain.cost_preference import CostPreference
from app.domain.ledger_costs import ledger_parameters
from app.domain.road_avoidance import AvoidanceLevel, level_multipliers
from app.domain.geo import (
    bearing_between,
    LatLonPoint,
    bearing_between_array,
    compass_degrees,
)
from app.domain.region import BoundingBox, SearchDisc
from app.domain.road_network import MaterialFills, RoadSlice, material_arrays_of
from app.domain.route import (
    Coordinates,
    EvaluatedRoute,
    DISTANCE_KM_DECIMALS,
)
from app.domain.route_search import (
    LengthBand,
    corridor_overlap_ratios,
    leg_duration_hours,
    leg_of_edge_by_half,
    loop_max_overlap_ratio,
    order_by_bearing_spread,
    rank_by_pareto_layers,
    relay_band,
    second_relay_fits,
    turnaround_band,
    turnaround_ring_m,
    turnaround_separation,
    two_relay_band,
    two_relay_pool_count,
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
from app.domain.tree_paths import TreePathOverlap, turn_expanded_path_edge_indices
from app.domain.route_diversity import overlap_ratio, physical_overlap_ratio, select_diverse_by_overlap
from app.domain.wind import (
    cruise_hours,
    detour_ratio_or_default,
    is_usable_detour_ratio,
    straight_line_hours,
)
from app.infrastructure import detour_ratio_cache
from app.services.graph_service import GraphService, network_burden_fills
from app.domain.loop_routing import LoopShape, LoopTurnaround, TracedLoop, loop_shape, waypoint_offsets_along
from app.services.weather_service import WeatherService
from app.services import road_graph_via_routes
from app.services.road_graph_candidates import evaluate_routes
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
    lazy_index_of,
    last_step,
    LastStep,
    prohibited_turns_along,
    measured_detour_ratio,
    learn_detour_ratio,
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
    # bboxを覆うタイル集合（学習した迂回率の鍵）。
    tile_set: frozenset[tuple[int, int, int]]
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
class _TurnaroundSelection:
    """`RoadGraphEngine.select_loop_turnarounds`が木のあとの処理をスレッドの先で流した結果。帯が空なら`ring_nodes`は0で、
    `reached_nodes`に木が届いた点の数を持つ。"""

    ring_nodes: int
    examined: int
    detour_ratio_median: float
    turnarounds: list[LoopTurnaround]
    reached_nodes: int
    #: `turnarounds`のうち、中継点を2つ持つもの。
    two_relay: int


@dataclass(frozen=True)
class _TurnaroundData:
    """`LoopTurnaround.data`（本エンジン固有）: 中継点（折返し点）のノード番号と、最後の固定点からの一対全木上の
    往路（区間の番号列）。`trace_loop_from_turnaround`が帰りの探索に使う。2つ目の中継点`second_node`があれば、中継点から
    そこを通って帰る（無ければ中継点から終点へ帰る）。"""

    node: int
    outbound_edge_indices: list[int]
    outbound_length_m: float
    second_node: int | None = None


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
        road, tile_set = await self._graph_service.get_search_slice(bbox, disc, self._settings.road_classes)
        slice_ms = elapsed_ms(stage_started)
        if road.edge_count == 0:
            return None

        weather_started = start_timer()
        # 探索範囲を覆う格子点ごとの時別の風と気温の予報（MSMのローカルファイルから読む。外部API呼び出しは無い）。
        weather_series = await self._weather_service.get_weather_forecast_lattice(bbox)
        weather_ms = elapsed_ms(weather_started)

        materials_started = start_timer()
        materials_steps_ms: dict[str, int] = {}
        cost_material_ids = burden_material_ids(self._cost_axes)

        def search_materials() -> tuple[EdgeMaterialColumns, SearchMaterials]:
            # 切り出した区間の材料は、探索の材料の表と時刻で変わる交通規制の両方が読む（列の切り出しを1回で済ませる）。
            arrays = material_arrays_of(road, self._settings.tuning)
            return arrays, build_search_materials(arrays, materials_steps_ms, cost_material_ids, self._settings.road_classes)

        material_arrays, materials = await asyncio.to_thread(search_materials)
        materials_ms = elapsed_ms(materials_started)
        # 通過予定時刻の基準（出発時刻）。
        start = as_series_time(now)

        graph_started = start_timer()
        lazy_graph = await asyncio.to_thread(build_lazy_road_graph, road.edge_from, road.edge_to, road.node_count)
        graph_ms = elapsed_ms(graph_started)

        # --- bbox全体ぶんのコスト配列の合成（レグごと。まず起点から離れる往路レグ） ---
        cost_started = start_timer()
        # 迂回率は同じ探索範囲で前回の往路木から学習した値があればそれを使う（無ければ既定値）。
        learned_detour_ratio = detour_ratio_cache.get_detour_ratio(tile_set)

        def compose_outbound() -> tuple[np.ndarray, LegCostComposer, LegCostArrays]:
            search_masks = compute_search_exclusion(materials, self._road_avoidance, self._avoidance_multipliers)
            regulations = TimedRegulations(
                road.network, road.rows,
                ColumnsOrEmpty(material_arrays.columns, road.edge_count, self._settings.road_classes),
                search_masks, self._settings.road_classes, self._road_avoidance, self._avoidance_multipliers)
            composer = LegCostComposer(
                materials, search_masks,
                weather_series, start, self._assumed_speed_kmh, lazy_graph.edge_rows,
                detour_ratio=detour_ratio_or_default(learned_detour_ratio),
                material_fills=MaterialFills(numeric_means=road.network.numeric_means),
                burden_fills=network_burden_fills(road.network, self._settings),
                settings=self._settings,
                parameters=ledger_parameters(self._cost_preference, self._settings.tuning),
                regulations=regulations,
            )
            # 準備の往路は所要の見込みを持たない（届く先が決まらない）ので、規制は最初の置いた点（無ければ届く見込みの半径）までの
            # 直線距離×迂回率÷巡航速度の時間帯で判定する。
            reach_hours = (straight_line_hours(origin, first_point, composer.speed_kmh, composer.detour_ratio)
                           if first_point is not None else cruise_hours(radius_km * composer.detour_ratio, composer.speed_kmh))
            # 置いた点を寄せてよいノードは、この時間帯に除く区間（時刻で変わる交通規制を含む）から求める。
            return (composer.excluded_during((0.0, reach_hours)), composer,
                    composer.compose("outbound", 0.0, +1, regulation_hours=(0.0, reach_hours)))

        excluded, composer, outbound = await asyncio.to_thread(compose_outbound)
        cost_ms = elapsed_ms(cost_started)

        total_ms = elapsed_ms(stage_started)
        logger.info(
            "_build_search_graph edges=%d nodes=%d slice_ms=%d weather_ms=%d materials_ms=%d (%s) "
            "cost_ms=%d graph_ms=%d total_ms=%d speed_kmh=%.1f detour_ratio=%.2f(%s)",
            road.edge_count, road.node_count, slice_ms, weather_ms, materials_ms, steps_note(materials_steps_ms),
            cost_ms, graph_ms, total_ms,
            self._assumed_speed_kmh, composer.detour_ratio,
            "learned" if learned_detour_ratio is not None else "default",
        )

        return _SearchGraph(
            road=road,
            lazy_graph=lazy_graph,
            tile_set=tile_set,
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
        routable = await asyncio.to_thread(
            compute_routable_nodes, road.edge_from, road.edge_to, search.excluded, road.node_count,
        )
        node_index = await asyncio.to_thread(build_node_spatial_index, search.node_lat, search.node_lon, routable)
        statics = await asyncio.to_thread(build_search_graph_statics, search.lazy_graph, search.composer.distance_m)
        passable = ~search.excluded[search.lazy_graph.edge_rows]
        accessible = await asyncio.to_thread(largest_strongly_connected_nodes, statics.csr, passable)
        index_ms = elapsed_ms(started)
        turn_started = start_timer()
        turn_structure = await asyncio.to_thread(self._build_turn_structure, search, statics)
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
            tile_set=search.tile_set,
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
            segment = await asyncio.to_thread(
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
    ) -> list[LoopTurnaround]:
        """距離ありの中継点（折返し点）候補を、最後の固定点からの往路の軸的な良さの順に最大`pool_size`件選ぶ。

        1. 最後の固定点（経由地が無ければ起点）からの一対全最短経路木（`domain/routing.py: build_turn_expanded_tree`、
           軸重み付きコスト）を1回だけ求める。前段で走った道（同じNode対の逆向きを含む）には帰りと同じ罰を置く。
           探索は、帯の上限の距離までに積みうる木の費用の上界（`domain/routing.py: tree_cost_bound`）で打ち切る。
        2. 帯に入るNodeを選ぶ。終点からの逆向きの木で中継点から終点までの長さを取り、全長の見込み（前段＋往路＋帰り）が
           目標±許容に入るNode（`domain/route_search.py: relay_band`）。経由地の無い周回は帰りの最短を往路の長さで
           代え、木に沿った往路の**実距離**が周回のリングに入るNodeにする（`domain/route_search.py: turnaround_band`）。
           どちらも最短実距離ではなく軸コスト最適経路の実距離で定義する——重みを極端に振った設定ほど往路が遠回りする
           ため、最短実距離基準だと往路だけで目標の半分を超え距離フィルタで全滅する。
           行き来に来た道を戻るしかないNode（袋小路の奥。`domain/connectivity.py: nodes_reached_without_retracing`の外）は
           帯に入れない——帰りの罰は袋小路を通れるよう有限なので、そこで折り返す周回は来た道を戻る。
        3. 帯の中心からのずれ・往路の1kmあたりの費用の秒のパレート層の順に並べる（`rank_by_pareto_layers`）。
        4. 上位から順に、既採用候補と往路の重複率が重なりの上限（`domain/route_search.py: corridor_overlap_ratios`）を
           超えるもの・最小の間隔（`domain/route_search.py: turnaround_separation`）より近いものを飛ばして`pool_size`件
           採る（同一コリドー上の隣接Nodeが上位を独占し似た周回が並ぶのを防ぐ）。
           埋まらなければ閾値を緩めた上限へ上げてやり直す。上位の決まった数で切らず、帯の全Nodeを間引きにかける。
        5. 経由地の無い周回では、プールのうち較正値の割合（`domain/route_search.py: two_relay_pool_count`）を、中継点2つの
           周回（出発→1つ目→2つ目→出発）に割く。1つ目は往路の実距離が全長の約1/3の帯（`domain/route_search.py: two_relay_band`）の
           点を2〜4と同じ順位と間引きで採り、2つ目は1つ目ごとに同じ帯から選ぶ（`_pair_relays`）。同じ木から選ぶので、探索は増えない。
           2つの形は交互に並べる。

        `context.legs`は前段のレグのあとに、往路（最後の固定点から離れるレグ）と帰り（終点へ向かうレグ）を置く。
        """
        statics = context.statics
        leg_index = len(fixed.segments)
        start_node = fixed.last_node
        fixed_m = fixed.length_m
        remaining_km = distance_km - fixed_m / 1000
        end_node = fixed.end_node
        # 往路レグを、見込み所要時間（残りの距離の半分÷巡航速度）ぶんの時刻ビンで組み直す。
        # 木は出発からの経過時間を持ち回れるため、風を推定ではなく実際の経過時間で引ける。
        outbound = await asyncio.to_thread(_outbound_leg, context, leg_index, fixed_m, remaining_km)
        context.legs = [*context.legs[:leg_index], outbound]
        traveled = traveled_columns(context, fixed.edges)

        # 経由地の無い周回は、出発地からの往路と出発地への帰りの最短が同じ2点を結ぶので、帰りの最短を往路の長さで
        # 代えられる（リング）。逆向きの木を求めない。
        uses_ring = fixed.closes and leg_index == 0
        if uses_ring:
            ring_lower_m, outbound_upper_m, _ = turnaround_ring_m(distance_km, distance_tolerance_km, context.tuning)
            band_km = (ring_lower_m / 1000, outbound_upper_m / 1000)
        else:
            outbound_upper_m = LengthBand.from_km(distance_km, distance_tolerance_km).upper_m - fixed_m
            band_km = ((distance_km - distance_tolerance_km), (distance_km + distance_tolerance_km))
        if outbound_upper_m <= 0:
            logger.info("select_turnarounds fixed_km=%.1f exceeds the target", fixed_m / 1000)
            return []
        backward_tree = None
        if not uses_ring:
            # 帰りレグ: 終点へ向かうレグとして、全長の目標ぶんの所要時間を終点への到着予定時刻に置く。
            inbound = await asyncio.to_thread(_inbound_leg, context, distance_km, remaining_km)
            context.legs = [*context.legs[:leg_index + 1], inbound]
            backward_tree = await asyncio.to_thread(
                lambda: backward_search(context, leg_index + 1, end_node, traveled=traveled).tree(context)
            )
        tree_started = start_timer()

        def outbound_tree() -> TurnExpandedTree:
            search = forward_search(context, leg_index, start_node, fixed.last_step, traveled=traveled)
            cost_limit = tree_cost_bound(
                context.turn_structure, search.edge_cost, statics.edge_length_m, outbound_upper_m, transition_cost=search.transition_cost,
            )
            return search.tree(context, cost_limit=cost_limit)

        tree = await asyncio.to_thread(outbound_tree)
        tree_ms = elapsed_ms(tree_started)

        def select_from_tree() -> _TurnaroundSelection:
            length = tree.node_length_m
            # 通れるかは往路のレグで決める（時刻で変わる交通規制は、レグの時間帯で通れない区間がある）。
            without_retracing = nodes_reached_without_retracing(
                statics.csr, np.isfinite(outbound.cost_lazy), context.accessible, [start_node, end_node],
            )

            def band_nodes(in_band: np.ndarray) -> np.ndarray:
                in_band = in_band & without_retracing
                in_band[[start_node, end_node]] = False
                return np.flatnonzero(in_band)

            if backward_tree is None:
                in_ring, closeness_m = turnaround_band(length, distance_km, distance_tolerance_km, context.tuning)
            else:
                in_ring, closeness_m = relay_band(
                    fixed_m, length, backward_tree.node_length_m, distance_km, distance_tolerance_km, context.tuning,
                )
            ring = band_nodes(in_ring)
            # 中継点2つの周回は、経由地の無い周回だけに作る。
            pair_count = two_relay_pool_count(pool_size, context.tuning) if uses_ring else 0
            pair_band = np.zeros(0, dtype=np.int64)
            pair_closeness_m = closeness_m
            if pair_count:
                in_pair_band, pair_closeness_m = two_relay_band(length, distance_km, distance_tolerance_km)
                pair_band = band_nodes(in_pair_band)
            if len(ring) == 0 and len(pair_band) == 0:
                return _TurnaroundSelection(0, 0, float("nan"), [], int(np.isfinite(tree.node_cost).sum()), 0)

            sampled = ring if len(ring) else pair_band
            detour_ratio_median = measured_detour_ratio(context, start_node, sampled, length[sampled])
            origin_node = node_coordinates(context, context.origin_node)

            def pick(band: np.ndarray, closeness: np.ndarray, count: int) -> list[int]:
                """帯の点を、帯の中心からのずれ・往路の1kmあたりの費用のパレート層の順に並べ、往路の重なりと間隔で間引いて
                最大`count`件採る。"""
                if count == 0 or len(band) == 0:
                    return []
                band_length = length[band]
                closeness_key = closeness[band]
                ranking = rank_by_pareto_layers(
                    band, closeness_key, tree.node_cost[band], band_length,
                    max_items=count, max_examined=None, tie_by_distance=True, tuning=context.tuning,
                )
                order = ranking.order
                ranked = band[order]
                ranked_list = ranked.tolist()
                # 同点（層と刻んだ費用が等しい）候補はグループとして渡し、グループ内の試行順は
                # 「採用済み候補との方位角距離の最小値が最大」（最遠点貪欲法、方位は生成機構ではなく
                # 同点タイブレーク専用）で採用のたびに決め直す。グループ自体の順序（主キー）・
                # 同点でない候補間の順序は変えない。
                bearing_by_node = dict(zip(
                    ranked_list,
                    bearing_between_array(origin_node, context.node_lat[ranked], context.node_lon[ranked]).tolist(),
                ))
                closeness_by_node = dict(zip(ranked_list, closeness_key[order].tolist()))

                def prefer(remaining: Sequence[int], selected: list[int]) -> list[int]:
                    return order_by_bearing_spread(remaining, selected, bearing_by_node, closeness_by_node)

                far_enough = turnaround_separation(
                    ranked_list, context.node_lat[ranked], context.node_lon[ranked],
                    float(context.node_lat[context.origin_node]), context.tuning,
                )
                # 閾値を昇順に渡すと、埋まらなかったときの緩和までを1回の呼び出しで行う。
                return select_diverse_by_overlap(
                    [], TreePathOverlap(tree), corridor_overlap_ratios(context.tuning), count, far_enough,
                    tie_groups=ranking.tie_groups(band), prefer=prefer,
                )

            def turnaround_at(node_index: int, second_node: int | None) -> LoopTurnaround | None:
                edges = turn_expanded_path_edge_indices(tree, node_index)
                if not edges:
                    return None
                far_lat, far_lon = context.node_lat[node_index], context.node_lon[node_index]
                if second_node is not None:
                    # 2つの中継点の真ん中の方位を、周回の向きにする。
                    far_lat = (far_lat + context.node_lat[second_node]) / 2
                    far_lon = (far_lon + context.node_lon[second_node]) / 2
                bearing = compass_degrees(bearing_between(origin_node, LatLonPoint(float(far_lat), float(far_lon))))
                return LoopTurnaround(
                    bearing=bearing,
                    data=_TurnaroundData(
                        node=node_index, outbound_edge_indices=edges, outbound_length_m=float(length[node_index]),
                        second_node=second_node,
                    ),
                )

            singles = [turnaround_at(node_index, None) for node_index in pick(ring, closeness_m, pool_size - pair_count)]
            pairs = [
                turnaround_at(first, second)
                for first, second in _pair_relays(
                    context, tree, pick(pair_band, pair_closeness_m, pair_count), pair_band,
                    detour_ratio_median if is_usable_detour_ratio(detour_ratio_median) else context.composer.detour_ratio,
                    distance_km, distance_tolerance_km,
                )
            ]
            # 2つの形を交互に並べる（合格の数で止めるので、片方の形だけで候補が埋まらないように）。
            interleaved = [item for both in zip_longest(singles, pairs) for item in both]
            turnarounds = [turnaround for turnaround in interleaved if turnaround is not None]
            return _TurnaroundSelection(
                len(ring) + len(pair_band), len(ring) + len(pair_band), detour_ratio_median, turnarounds, 0,
                sum(1 for pair in pairs if pair is not None),
            )

        # 木のあとの処理（帯・順位付け・方位の表・間引き・往路の取り出し）は帯の点の数だけ重いので、スレッドの先で流す。
        # 共有の状態へ書く迂回率の学習と帰りレグの差し替えは、ループの上に残す。
        selection = await asyncio.to_thread(select_from_tree)
        if selection.ring_nodes == 0:
            logger.info(
                "select_turnarounds ring_nodes=0 reached=%d ring_km=[%.1f,%.1f] fixed_km=%.1f tree_ms=%d",
                selection.reached_nodes, band_km[0], band_km[1], fixed_m / 1000, tree_ms,
            )
            return []
        # 迂回率（道なり距離÷直線距離）の実測中央値を学習値として保存する。周回の合成自体は
        # 使わない（レグはビンの開始時刻で評価する）が、直線距離を走行時間へ直す係数として
        # 目的地ルートの到着予定時刻が読む。
        learn_detour_ratio(context, selection.detour_ratio_median)
        if backward_tree is None:
            # 帰りレグ: 出発地へ向かうレグとして、周回の総所要時間（目標距離÷仮定速度）を出発地への
            # 到着予定時刻に置いて合成する（距離フィルタが目標±許容を強制するため定数扱いできる）。
            inbound = await asyncio.to_thread(_inbound_leg, context, distance_km, remaining_km)
            context.legs = [*context.legs[:leg_index + 1], inbound]
        turnarounds = selection.turnarounds
        logger.info(
            "select_turnarounds ring_nodes=%d examined=%d selected=%d two_relay=%d pool=%d "
            "ring_km=[%.1f,%.1f] fixed_km=%.1f detour_ratio_median=%.2f tree_ms=%d total_ms=%d",
            selection.ring_nodes, selection.examined, len(turnarounds), selection.two_relay, pool_size,
            band_km[0], band_km[1], fixed_m / 1000, selection.detour_ratio_median, tree_ms,
            elapsed_ms(tree_started),
        )
        return turnarounds

    async def select_via_nodes(self, context: RoadGraphContext, fixed: FixedLegs, max_routes: int) -> list[TracedLoop]:
        """距離なしの仕上げの候補（`road_graph_via_routes.py: select_via_nodes`）。"""
        return await road_graph_via_routes.select_via_nodes(context, fixed, max_routes)

    async def select_fastest_route(self, context: RoadGraphContext, fixed: FixedLegs) -> TracedLoop | None:
        """所要時間が最短の基準線（`road_graph_via_routes.py: select_fastest_route`）。"""
        return await road_graph_via_routes.select_fastest_route(context, fixed)

    async def trace_loop_from_turnaround(
        self, context: RoadGraphContext, fixed: FixedLegs, turnaround: LoopTurnaround,
    ) -> TracedLoop:
        """前段の道と往路（最後の固定点からの一対全木上の経路、`select_loop_turnarounds`で確定済み）に、それまでに
        走った道を避けた帰り（中継点→終点のA*）を継いで1本にする。2つ目の中継点があれば、中継点→2つ目の中継点→終点の
        2回のA*で継ぐ。

        帰りの探索は、走った区間（前段＋往路、2つ目の中継点までの道）＋同一Node対の逆方向Edgeに走った道を避ける罰を置いた写し（`avoiding_traveled`）で
        探す。時刻ビンを張った帰りでは全ビンの同じ列に置く——どの時刻に通っても「走った道をなぞる」ことに変わりはない。

        倍率は有限のため、帰りが走った道を戻る以外に道が無い区間（袋小路・起点付近の単一の道）は
        そのまま通れる。
        """
        data: _TurnaroundData = turnaround.data
        leg_index = len(fixed.segments)
        ridden = [*fixed.edges, *data.outbound_edge_indices]

        trace_started = start_timer()
        # 2つ目の中継点があれば、中継点からそこまでも走った道を避けて探す。直線距離からの下界では広く探すので、2つ目の中継点への
        # 締まった下界を、中継点から届く所まで候補ごとに求めて探す。真ん中も帰りレグで評価する。
        middle: list[int] = []
        second_node = data.second_node
        if second_node is not None:
            bound_started = start_timer()
            middle_bound = await asyncio.to_thread(cost_lower_bound_to, context, leg_index + 1, second_node, start=data.node)
            add_elapsed_ms(context.trace_steps_ms, "pair_bound", bound_started)
            middle_started = start_timer()
            found = await asyncio.to_thread(
                lambda: forward_search(
                    context, leg_index + 1, data.node, last_step([*fixed.segments, data.outbound_edge_indices]),
                    traveled=traveled_columns(context, ridden),
                ).shortest_path(context, second_node, middle_bound)
            )
            add_elapsed_ms(context.trace_steps_ms, "pair_middle", middle_started)
            if not found:
                raise RoutingError(f"turnaround bearing={turnaround.bearing}: no path between the relays")
            middle = found
            ridden = [*ridden, *middle]
        penalized_columns = traveled_columns(context, ridden)
        # 帰りレグ（`select_loop_turnarounds`が合成済み）で探す。中継点1つの帰りは、罰の無い最短が往路を戻る道なので、走った道の
        # 罰を入れた下界を候補ごとに求める。中継点2つの帰りは往路の上を戻らないので、全候補で同じ罰の無い下界を使い回す。
        single_bound: np.ndarray | None = None
        if second_node is None:
            bound_started = start_timer()
            single_bound = await asyncio.to_thread(
                cost_lower_bound_to, context, leg_index + 1, fixed.end_node, start=data.node, traveled=penalized_columns,
            )
            add_elapsed_ms(context.trace_steps_ms, "single_bound", bound_started)
        return_started = start_timer()
        return_edge_index_list = await asyncio.to_thread(
            lambda: forward_search(
                context, leg_index + 1, data.node if second_node is None else second_node,
                last_step([*fixed.segments, data.outbound_edge_indices, middle]),
                traveled=penalized_columns,
            ).shortest_path(
                context, fixed.end_node,
                cost_lower_bound_to(context, leg_index + 1, fixed.end_node) if single_bound is None else single_bound,
            )
        )
        add_elapsed_ms(context.trace_steps_ms, "single_return" if second_node is None else "pair_return", return_started)
        trace_wall_ms = elapsed_ms(trace_started)
        if return_edge_index_list is None:
            raise RoutingError(f"turnaround bearing={turnaround.bearing}: no return path found")

        if not return_edge_index_list:
            raise RoutingError(f"turnaround bearing={turnaround.bearing}: return path has no edges")
        return_edge_indices = np.array(return_edge_index_list, dtype=np.int64)
        retrace = overlap_ratio(return_edge_indices, penalized_columns, context.statics.edge_length_m)
        path, leg_of_edge = fixed.joined(data.outbound_edge_indices, [*middle, *return_edge_index_list])
        distance_km = path_km(context, path)
        logger.debug(
            "trace_loop_from_turnaround bearing=%d relays=%d outbound_km=%.1f loop_km=%.1f retrace_ratio=%.2f wall_ms=%d",
            turnaround.bearing, 1 if second_node is None else 2, data.outbound_length_m / 1000, distance_km, retrace,
            trace_wall_ms,
        )
        return TracedLoop(
            bearing=turnaround.bearing if fixed.closes else None, distance_km=distance_km, data=path,
            leg_of_edge=leg_of_edge, waypoint_offsets=fixed.waypoint_offsets, reversible=fixed.reversible,
        )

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
        区間の番号列（前段＋往路＋帰り、`trace_loop_from_turnaround`参照）。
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


def _pair_relays(
    context: RoadGraphContext, tree: TurnExpandedTree, firsts: list[int], band: np.ndarray, detour_ratio: float,
    distance_km: float, tolerance_km: float,
) -> list[tuple[int, int]]:
    """1つ目の中継点`firsts`ごとに、2つ目の中継点を帯`band`の点から1つ選んだ組（選べなければその1つ目は落とす）。

    2つ目は、往路が1つ目の往路と重なりの上限（`corridor_overlap_ratios`の厳しい側）以下で重なり、周回の全長の見込み
    （`domain/route_search.py: second_relay_fits`）が目標±許容に入る点のうち、往路の1kmあたりの費用が一番小さい点。探索はせず、
    木の値の配列だけで決める。
    """
    if not firsts or len(band) == 0:
        return []
    length = tree.node_length_m[band]
    with np.errstate(invalid="ignore", divide="ignore"):
        per_km = tree.node_cost[band] / length
    order = np.lexsort((band, per_km))
    band, length = band[order], length[order]
    lat, lon = context.node_lat[band], context.node_lon[band]
    overlap_limit = corridor_overlap_ratios(context.tuning)[0]
    pairs = []
    for first in firsts:
        fits = second_relay_fits(
            float(tree.node_length_m[first]), node_coordinates(context, first), length, lat, lon, detour_ratio,
            distance_km, tolerance_km,
        )
        fits &= band != first
        overlap = TreePathOverlap(tree)
        overlap.accept(first)
        for second in band[fits].tolist():
            ratio = overlap.max_ratio(second)
            if ratio is not None and ratio <= overlap_limit:
                pairs.append((first, second))
                break
    return pairs


def _fixed_leg(context: RoadGraphContext, leg_index: int, from_node: int, to_node: int, cumulative_m: float) -> LegCostArrays:
    """置いた点どうしの2つ目からの区間のレグ: 区間の起点を基準点に、それまでの実距離`cumulative_m`ぶんの経過時間に置く。"""
    leg_start = cruise_hours(cumulative_m / 1000, context.composer.speed_kmh)
    # 経由地のあいだのレグは所要の見込みを持たないので、規制は区間の両端の直線距離×迂回率÷巡航速度の時間帯で判定する。
    reach_hours = straight_line_hours(node_coordinates(context, from_node), node_coordinates(context, to_node),
                                      context.composer.speed_kmh, context.composer.detour_ratio)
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

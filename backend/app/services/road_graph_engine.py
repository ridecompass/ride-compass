"""道路網の切り出しから、置いた点をつないで候補の経路を選び、評価するまでの、自前のルーティングエンジン。

`RouteGenerator`が探索を委譲する先。構造と各段の役割は
docs/modules/backend/routing-engine.mdが持つ。ここには、このファイルを変更するときに
破ってはいけないことだけを書く。

- **Road Graphの取得は1リクエストにつき1回だけ。** 候補ごとにbboxで問い合わせず、
  `prepare`が取った1つのグラフを全候補で共有する。
- **Edgeコストはbbox全体ぶんを1回だけnumpyで合成し、探索へは配列のまま渡す。**
  探索中にPythonのコールバックもEdgeごとのオブジェクトも作らない。

割り切り: 同一Node間の並行Edgeは`build_lazy_road_graph`が元の行の小さい1本へ解消する
（トポロジはリクエストごとに変わるコストに依らず決める）。そのため並行Edgeの一方だけが0次
フィルタで除外されると、許可される側ではなく行の小さい側が残り、そのNode対が到達不能になりうる。曲がる所の禁止も残った側の
曲がりのものだけが効くので、残った側が禁止の腕で落ちた側が通れる腕なら、その入る区間からはそのNode対へ曲がれない。
"""

import logging
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from itertools import pairwise

import numpy as np

from app.services.generation_slots import run_step
from app.domain.stopwatch import elapsed_ms, start_timer, steps_note
from app.domain.time_zone import as_series_time
from app.domain.model_settings import ModelSettings
from app.domain.tuning import SNAP_CORRECTION_ID
from app.domain.errors import RoutingError
from app.domain.attributes import EdgeMaterialColumns
from app.domain.search_materials import ColumnsOrEmpty, SearchMaterials, build_search_materials
from app.domain.timed_regulations import TimedRegulations
from app.domain.hard_filters import compute_routable_nodes, compute_search_exclusion
from app.domain.leg_costs import LegCostComposer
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
)
from app.domain.route_rules import RoadUse, same_place_m
from app.domain.route_search import LengthBand
from app.domain.search_graph import LazyRoadGraph, SearchGraphStatics, build_lazy_road_graph, build_search_graph_statics
from app.domain.node_spatial_index import NodeSpatialIndex, build_node_spatial_index, snap_to_accessible_node
from app.domain.turn_structure import (
    turn_cost,
    TurnExpandedStructure,
    build_turn_expanded_structure,
    turn_search_seconds,
)
from app.domain.connectivity import largest_strongly_connected_nodes
from app.domain.routing import PathSearch
from app.domain.wind import (
    ROUTE_DETOUR_RATIO,
    cruise_hours,
    straight_line_hours,
)
from app.services.graph_service import GraphService, network_burden_fills
from app.domain.loop_routing import LoopShape, TracedLoop, loop_shape, waypoint_offsets_along
from app.services.weather_service import WeatherService
from app.services.road_graph_candidates import evaluate_routes
from app.services.road_graph_context import (
    RoadGraphContext,
    FixedLegs,
    LastStep,
    ResolvedEnd,
    last_step,
    lazy_index_of,
    leg_between,
    legs_of_length,
    prohibited_turns_along,
    refuse_at_nodes,
    resolve_end,
    shortest_edges,
    snap_point,
)
from app.services.route_selection import SelectedRoutes, fastest_route, select_routes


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
    # `road_graph_context.py: RoadGraphContext`と同じ意味。
    composer: LegCostComposer
    node_lat: np.ndarray
    node_lon: np.ndarray
    # 出発してから最初の置いた点（無ければ届く見込みの半径）へ着くまでの時間帯に、探索から除く区間（切り出した区間の順。
    # `domain/leg_costs.py: LegCostComposer.excluded_during`）。
    excluded: np.ndarray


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
        探索から除く区間の交通規制は、`first_point`（最初の置いた点。無ければ`radius_km`の先）へ着く見込みまでの時間帯で判定する。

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

        # --- bbox全体ぶんのコスト配列の合成（レグごと。まず起点から離れるレグ） ---
        cost_started = start_timer()
        def build_composer() -> tuple[np.ndarray, LegCostComposer]:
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
            # 置いた点を寄せてよいノードは、この時間帯に除く区間（時刻で変わる交通規制を含む）から求める。
            reach_hours = (straight_line_hours(origin, first_point, composer.speed_kmh, ROUTE_DETOUR_RATIO)
                           if first_point is not None else cruise_hours(radius_km * ROUTE_DETOUR_RATIO, composer.speed_kmh))
            return composer.excluded_during((0.0, reach_hours)), composer

        excluded, composer = await run_step(build_composer)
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
        グラフ上では孤立点になるため、すべての探索が"no path found"で失敗する。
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
        つなぐなら0）。出発地と置いた点を覆う矩形をこの半径とマージンだけ広げるので、途中の点がどの方位に選ばれても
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
            legs=[],
            origin=origin,
            node_lat=search.node_lat,
            node_lon=search.node_lon,
            statics=statics,
            turn_structure=turn_structure,
            turn_spec=self._turn_cost,
            transition_cost=search.composer.transition_costs(turn_search_seconds(turn_structure, self._turn_cost),
                                                             turn_structure.turn_kickoffs),
            tuning=self._settings.tuning,
            search=PathSearch(search.node_lat, search.node_lon, search.lazy_graph.edge_to),
        )

    def _trace_leg(
        self, context: RoadGraphContext, leg_index: int, from_node: int, to_node: int, cumulative_m: float,
        previous: LastStep | None,
    ) -> list[int] | None:
        """置いた点どうしを結ぶ区間を1本探し、そのレグを`context.legs`へ足す。`cumulative_m`は区間の起点までの実距離、`previous`は
        前の区間で最後に走った区間（そこからの禁止の曲がりでは走り出さない）。"""
        context.legs.append(leg_between(context, leg_index, from_node, to_node, cumulative_m))
        return shortest_edges(context, leg_index, from_node, to_node, previous)

    def resolve_end(self, context: RoadGraphContext, destination: Coordinates | None) -> ResolvedEnd | None:
        """道の選びの終点（`road_graph_context.py: resolve_end`）。前段と乗り換えの確かめへ渡す。"""
        return resolve_end(context, destination)

    async def trace_fixed_points(
        self, context: RoadGraphContext, waypoints: list[Coordinates], end: ResolvedEnd | None,
    ) -> FixedLegs:
        """前段: 出発地から、置いた経由地を置いた順に区間ごとのA*で結び、終点（`resolve_end`の結果）を道の選びへ渡す。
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
        context.legs = []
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

    async def select_routes(
        self, context: RoadGraphContext, fixed: FixedLegs, distance_km: float | None, distance_tolerance_km: float, max_routes: int,
    ) -> SelectedRoutes:
        """前段の先の道を選んだ経路（`route_selection.py: select_routes`）。`distance_km`は全長の目標（指定が無ければNone）。"""
        band = None if distance_km is None else LengthBand.from_km(distance_km, distance_tolerance_km)
        return await run_step(select_routes, context, fixed, distance_km, band, max_routes)

    async def fastest_route(self, context: RoadGraphContext, fixed: FixedLegs) -> TracedLoop | None:
        """所要時間が最短の経路（`route_selection.py: fastest_route`）。"""
        return await run_step(fastest_route, context, fixed)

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
        leg_of_edge = _spliced_legs(context, nodes, lengths, waypoint_offsets, end)
        # 時刻で変わる交通規制は、区間を通るレグの時間帯で除くことがある（上の確かめは時刻で変わらない除外だけを見る）。
        blocked = sum(not np.isfinite(context.legs[leg].cost_lazy[index]) for index, leg in zip(path, leg_of_edge, strict=True))
        if blocked:
            raise RoutingError(f"経路が、通る時間帯に探索から除く区間を通ります count={blocked}")
        prohibited = int(np.count_nonzero(prohibited_turns_along(context, path, leg_of_edge)))
        if prohibited:
            raise RoutingError(f"経路が、通る時間帯に禁止の曲がりを通ります count={prohibited}")
        return TracedLoop(
            bearing=None, distance_km=round(total_m / 1000, DISTANCE_KM_DECIMALS), data=path, leg_of_edge=leg_of_edge,
            waypoint_offsets=waypoint_offsets,
        )

    def loop_shapes(self, context: RoadGraphContext, traced: list[TracedLoop]) -> list[LoopShape]:
        """候補ごとの周回の形の測り（`domain/loop_routing.py: loop_shape`）。"""
        shapes = []
        lazy_graph = context.lazy_graph
        for candidate in traced:
            nodes = np.append(lazy_graph.edge_from[candidate.data], lazy_graph.edge_to[candidate.data[-1]])
            latitudes, longitudes = context.node_lat[nodes], context.node_lon[nodes]
            use = RoadUse.of(latitudes, longitudes, context.origin, same_place_m(context.tuning))
            length_m = float(context.statics.edge_length_m[candidate.data].sum())
            shapes.append(loop_shape(latitudes, longitudes, length_m, use.repeated_m / length_m if length_m > 0 else 0.0))
        return shapes

    async def evaluate_loops(
        self, context: RoadGraphContext, traced: list[TracedLoop], start_time: datetime
    ) -> list[EvaluatedRoute]:
        """選んだ経路を応答の候補へ組み立てる（`road_graph_candidates.py: evaluate_routes`）。"""
        return await evaluate_routes(context, traced, start_time)


def _spliced_legs(
    context: RoadGraphContext, nodes: list[int], lengths: list[float], waypoint_offsets: list[int], end: ResolvedEnd,
) -> list[int]:
    """乗り換えた経路（通るノードの列`nodes`・区間の長さ`lengths`）の区間ごとのレグの添字を、長さの指定のある生成と同じ形で振り、
    その添字のレグを`context.legs`へ作る。置いた経由地を通る所（`waypoint_offsets`）までは置いた点どうしの区間ごとのレグ、最後の経由地から
    先は長さの半分で、離れるレグと終点へ着くレグに割る（経由地を通らなければ、経路の全体を割る）。"""
    at_m = np.concatenate([[0.0], np.cumsum(lengths)])
    stops = [0, *waypoint_offsets]
    context.legs = [leg_between(context, index, nodes[start], nodes[stop], float(at_m[start]))
                    for index, (start, stop) in enumerate(pairwise(stops))]
    leg_of_edge = [index for index, (start, stop) in enumerate(pairwise(stops)) for _ in range(start, stop)]
    last, leg_index = stops[-1], len(waypoint_offsets)
    context.legs += legs_of_length(context, leg_index, nodes[last], end.point, float(at_m[last]), float(at_m[-1]) / 1000,
                                    judged_by_half=True)
    halfway_m = float(at_m[last] + at_m[-1]) / 2
    return leg_of_edge + [leg_index + int(at >= halfway_m) for at in at_m[last:-1]]

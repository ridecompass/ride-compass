"""道路網の切り出しから、置いた点をつないで候補の経路を選び、評価するまでの、自前のルーティングエンジン。

`RouteGenerator`が探索を委譲する先。構造と各段の役割は
docs/modules/backend/routing-engine.mdが持つ。ここには、このファイルを変更するときに
破ってはいけないことだけを書く。

- **Road Graphの取得は1リクエストにつき1回だけ。** 候補ごとにbboxで問い合わせず、
  `prepare`が取った1つのグラフを全候補で共有する。
- **Edgeコストはbbox全体ぶんを、値の変わらない時間ごとにnumpyで合成し、探索へは配列のまま渡す。**
  探索中にPythonのコールバックもEdgeごとのオブジェクトも作らない。
"""

import logging
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime

import numpy as np

from app.services.generation_slots import run_step
from app.domain.stopwatch import elapsed_ms, start_timer, steps_note
from app.domain.time_zone import as_series_time
from app.domain.model_settings import ModelSettings
from app.domain.errors import RoutingError, SearchAreaTooSmallError
from app.domain.attributes import EdgeMaterialColumns
from app.domain.search_materials import ColumnsOrEmpty, SearchMaterials, build_search_materials
from app.domain.timed_regulations import TimedRegulations
from app.domain.hard_filters import compute_search_exclusion
from app.domain.leg_costs import LegCostComposer
from app.domain.map_marks import RideBandMark, RideBandRows, ride_band_cost_multiplier
from app.domain.cost_axes import burden_material_ids
from app.domain.cost_preference import CostPreference
from app.domain.ledger_costs import ledger_parameters
from app.domain.road_avoidance import AvoidanceLevel, level_multipliers
from app.domain.region import BoundingBox, SearchDisc
from app.domain.road_network import MaterialFills, RoadSlice, edge_key, material_arrays_of, joined_outline
from app.domain.route import (
    MAX_ROAD_LINE_POINTS,
    Coordinates,
    DrawnLine,
    EvaluatedRoute,
    RoadLine,
    RoadWaypoint,
    Waypoint,
)
from app.domain.search_graph import LazyRoadGraph, SearchGraphStatics, build_lazy_road_graph, build_search_graph_statics
from app.domain.road_shapes import RoadShapes
from app.domain.route_finding import Untried
from app.domain.turn_structure import (
    turn_cost,
    TurnExpandedStructure,
    build_turn_expanded_structure,
)
from app.services.graph_service import GraphService, network_burden_fills
from app.domain.loop_routing import TracedLoop, waypoint_offsets_along
from app.services.weather_service import WeatherService
from app.services.road_graph_candidates import evaluate_routes
from app.services.road_graph_context import (
    PlacedRoad,
    PlacedStops,
    ResolvedEnd,
    RoadGraphContext,
    lazy_index_of,
    legs_along,
    mutually_reachable,
    path_km,
    refuse_at_nodes,
    resolve_end,
    snap_point,
)
from app.services.route_selection import SelectedRoutes, connected_road, select_routes, units_of_length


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
    # `road_graph_context.py: RoadGraphContext`と同じ意味。
    outside: np.ndarray


def _snapped_node(context: RoadGraphContext, point: Coordinates) -> int:
    snapped = snap_point(context, point)
    if snapped is None:
        raise RoutingError("could not snap waypoints to road graph")
    return snapped[0]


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
        # 地図に描いた走りたい帯（要求の印の並び）と、所要時間に掛ける倍率。
        self._ride_bands = ride_bands
        self._ride_band_multiplier = ride_band_cost_multiplier(settings.tuning)
        # 交差点でのターンの費用（秒）。
        self._turn_cost = turn_cost(settings.tuning)
        self._cost_axes = settings.cost_axes

    @property
    def settings(self) -> ModelSettings:
        return self._settings

    async def _build_search_graph(
        self, bbox: BoundingBox, disc: SearchDisc | None, origin: Coordinates, now: datetime, ride_bands: Sequence[RideBandMark],
    ) -> _SearchGraph | None:
        """bboxに対する探索用グラフ（lazy_graph）＋bbox全体ぶんのコスト配列を構築する。円`disc`があれば、区間はその円で切り出す。
        風の時別予報が無いときの風（出発時点の値）は`origin`（起点）の地点で決める。時別予報は`bbox`を覆う格子点ごとに引く。
        `ride_bands`は、要求の印の後ろに足す走りたい帯。

        `GraphService.get_search_slice`が切り出した区間の材料から探索の材料の表（`SearchMaterials`）を組み、費目の帳簿の式
        （`domain/ledger_costs.py`）でコスト配列を**bbox全体ぶん**numpyで合成する部品（`LegCostComposer`）を作る。値の変わらない
        時間ごとの配列は、使う時刻まで来たら`road_graph_context.py: cover_hours`が足す。
        """
        stage_started = start_timer()
        road = await self._graph_service.get_search_slice(bbox, disc, self._settings.road_classes)
        slice_ms = elapsed_ms(stage_started)
        if road.edge_count == 0:
            if road.network.reaches(origin) and not road.network.within(disc or bbox):
                raise SearchAreaTooSmallError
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

        # --- bbox全体ぶんのコスト配列を合成する部品（配列は値の変わらない時間ごとに、使うときに作る） ---
        cost_started = start_timer()
        def build_composer() -> LegCostComposer:
            search_masks = compute_search_exclusion(materials, self._road_avoidance, self._avoidance_multipliers)
            regulations = TimedRegulations(
                road.network, road.rows,
                ColumnsOrEmpty(material_arrays.columns, road.edge_count, self._settings.road_classes),
                search_masks, self._settings.road_classes, self._road_avoidance, self._avoidance_multipliers)
            return LegCostComposer(
                materials, search_masks,
                weather_series, start, self._assumed_speed_kmh, lazy_graph.edge_rows,
                material_fills=MaterialFills(numeric_means=road.network.numeric_means),
                burden_fills=network_burden_fills(road.network, self._settings),
                settings=self._settings,
                parameters=ledger_parameters(self._cost_preference, self._settings.tuning),
                ride_bands=RideBandRows.of((*self._ride_bands, *ride_bands), road.edge_ends(), materials.distance_m, self._ride_band_multiplier),
                regulations=regulations,
            )

        composer = await run_step(build_composer)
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
            outside=~(disc or bbox).covers(road.node_lat, road.node_lon),
        )

    async def _build_search_structures(self, search: _SearchGraph) -> tuple[SearchGraphStatics, TurnExpandedStructure]:
        """CSR・ターン構造を組む。"""
        started = start_timer()
        road = search.road
        road_key = edge_key(road.network.edge_way_id[road.rows], road.network.edge_segment[road.rows])
        statics = await run_step(build_search_graph_statics, search.lazy_graph, search.composer.distance_m, road_key)
        index_ms = elapsed_ms(started)
        turn_started = start_timer()
        turn_structure = await run_step(self._build_turn_structure, search, statics)
        logger.info(
            "prepare structures edges=%d states=%d transitions=%d index_ms=%d turn_ms=%d",
            road.edge_count, turn_structure.state_count, len(turn_structure.target_state),
            index_ms, elapsed_ms(turn_started),
        )
        return statics, turn_structure

    def _place_origin(self, context: RoadGraphContext) -> None:
        """置いた点を寄せてよいNodeを決め、出発地を寄せる。"""
        context.accessible = mutually_reachable(context)
        snapped = snap_point(context, context.origin, ~context.composer.excluded_at(0.0)[context.lazy_graph.edge_rows])
        if snapped is None:
            raise RoutingError("no accessible node near origin")
        context.origin_node, moved = snapped
        if moved:
            logger.warning(
                "prepare moved origin to nearest accessible road lat=%.2f lon=%.2f",
                float(context.node_lat[context.origin_node]), float(context.node_lon[context.origin_node]),
            )

    def _build_turn_structure(self, search: _SearchGraph, statics: SearchGraphStatics) -> TurnExpandedStructure:
        """状態＝有向区間の遷移構造。区間と頂点の階級・端のそばの向き・信号の交差点は道路網の配列の欄を読む。"""
        road, lazy_graph = search.road, search.lazy_graph
        network = road.network
        rows = road.rows[lazy_graph.edge_rows]
        return build_turn_expanded_structure(
            statics, lazy_graph, np.asarray(network.edge_start_bearing_deg[rows], dtype=np.float64),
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
        ride_bands: Sequence[RideBandMark] = (),
    ) -> RoadGraphContext | None:
        """`points`は置いた点（経由地・目的地）、`radius_km`はルートがその矩形の外へ届きうる長さ（置いた点だけを
        つなぐなら0）。出発地と置いた点を覆う矩形をその分だけ広げるので、途中の点がどの方位に選ばれても
        この1回の取得で足りる。`covering_edge_ids`は範囲に必ず入れる区間（送られた確定済みの経路）で、
        道路網から引いた両端の地点も矩形に含める。`ride_bands`は、要求の印の後ろに足す走りたい帯（ルート編集の変更の帯）。

        起点は一番近い行き来できる道へ寄せ（`road_graph_context.py: snap_point`）、寄せられなければ`RoutingError`。範囲が足りなければ
        `SearchAreaTooSmallError`。

        範囲を広げて呼び直す時は、前の範囲の分の生成のメモリを返してから切り出す。"""
        self._graph_service.release_search_memory()
        # nowは出発時刻。区間ごとの通過時刻（風・昼夜）はここからの経過で決まる。
        bbox = await run_step(self._graph_service.bbox_covering, [origin, *points], covering_edge_ids, radius_km)
        # 置いた点も範囲に入れる区間も無ければ、届く先は出発地からどの方位にも同じ半径なので、矩形の隅を切り出さない。
        disc = SearchDisc(origin, radius_km) if not points and not covering_edge_ids else None

        search = await self._build_search_graph(bbox, disc, origin, now, ride_bands)
        if search is None:
            return None
        statics, turn_structure = await self._build_search_structures(search)
        edge_rows = search.lazy_graph.edge_rows
        context = RoadGraphContext(
            road=search.road,
            origin_node=-1,
            shapes=await run_step(RoadShapes.of, search.road.network, search.road.rows[edge_rows], origin),
            accessible=np.zeros(0, dtype=bool),
            passable=~search.composer.excluded_at(None)[edge_rows],
            outside=search.outside,
            area=disc or bbox,
            lazy_graph=search.lazy_graph,
            composer=search.composer,
            legs=[],
            origin=origin,
            node_lat=search.node_lat,
            node_lon=search.node_lon,
            statics=statics,
            turn_structure=turn_structure,
            transition_cost=search.composer.transition_costs(turn_structure.turn_seconds, turn_structure.turn_kickoffs),
            tuning=self._settings.tuning,
        )
        await run_step(self._place_origin, context)
        return context

    async def resolve_end(self, context: RoadGraphContext, destination: Coordinates | None) -> ResolvedEnd | None:
        """道の選びの終点（`road_graph_context.py: resolve_end`）。点の寄せ（`place_stops`）とルート編集の確かめへ渡す。"""
        return await run_step(resolve_end, context, destination)

    async def place_stops(
        self, context: RoadGraphContext, waypoints: Sequence[Waypoint], end: ResolvedEnd | None, *, ridden: Sequence[int] = (),
    ) -> PlacedStops:
        """道の選びが順に通る交差点。経由地（道は押した点のそれぞれ）は、出発地と同じ決まりで道へ寄せる（`snap_point`）。`ridden`は出発地から
        もう決まっている道（区間の番号列）。経由地か終点を寄せられなければ`RoutingError`。"""
        return await run_step(self._place_stops, context, waypoints, end, ridden)

    def _place_stops(
        self, context: RoadGraphContext, waypoints: Sequence[Waypoint], end: ResolvedEnd | None, ridden: Sequence[int],
    ) -> PlacedStops:
        if end is None:
            raise RoutingError("could not snap destination to road graph")
        nodes, roads = [context.origin_node], []
        for waypoint in waypoints:
            pressed = [_snapped_node(context, point) for point in (waypoint.points if isinstance(waypoint, RoadWaypoint) else [waypoint])]
            if isinstance(waypoint, RoadWaypoint):
                roads.append(PlacedRoad(len(nodes), tuple(pressed), tuple(waypoint.line)))
                pressed = [pressed[0], pressed[-1]]
            nodes.extend(pressed)
        return PlacedStops(nodes, end.node, tuple(ridden), tuple(roads))

    async def select_routes(
        self, context: RoadGraphContext, stops: PlacedStops, target_m: float | None, max_routes: int, untried: Untried | None = None,
    ) -> SelectedRoutes:
        """`stops`を順に通るルートを探して選ぶ（`route_selection.py: select_routes`）。`target_m`は目標距離（指定が無ければNone）、`untried`は続きを探す材料。"""
        return await run_step(select_routes, context, stops, target_m, max_routes, untried)

    async def units_of_length(self, context: RoadGraphContext, stops: PlacedStops, paths: Sequence[Sequence[int]], target_m: float) -> list[float] | None:
        """ルート`paths`の、目標距離`target_m`で道を選んだ時に並べる値（`route_selection.py: units_of_length`）。"""
        return await run_step(units_of_length, context, stops, paths, target_m)

    async def road_line(self, context: RoadGraphContext, points: Sequence[Coordinates], drawn: Sequence[DrawnLine]) -> RoadLine | None:
        """押した点`points`を順に道でつないだ線（`route_selection.py: connected_road`）。点を寄せられなければ`RoutingError`、つなげないか、交差点だけでも線の点の上限を超えればNone。"""
        return await run_step(self._road_line, context, points, drawn)

    def _road_line(self, context: RoadGraphContext, points: Sequence[Coordinates], drawn: Sequence[DrawnLine]) -> RoadLine | None:
        pressed = [_snapped_node(context, point) for point in points]
        road = connected_road(context, pressed, drawn)
        if road is None:
            return None
        path = road.path
        lat, lon = joined_outline(context.road.network, context.road.rows[context.lazy_graph.edge_rows[path]])
        if len(lat) > MAX_ROAD_LINE_POINTS:
            # 線に沿うかは区間の両端の交差点で見るので、交差点だけの線でも同じ道を通る。
            nodes = [int(context.lazy_graph.edge_from[path[0]]), *context.lazy_graph.edge_to[path].tolist()]
            if len(nodes) > MAX_ROAD_LINE_POINTS:
                return None
            lat, lon = context.node_lat[nodes], context.node_lon[nodes]
        return RoadLine(
            points=[Coordinates(latitude=float(context.node_lat[node]), longitude=float(context.node_lon[node])) for node in pressed],
            line=[Coordinates(latitude=float(a), longitude=float(b)) for a, b in zip(lat, lon, strict=True)],
            length_km=path_km(context, path.tolist()),
        )

    def route_line(self, edge_ids: Sequence[str]) -> list[Coordinates]:
        """送られたルートの道のidの列を順に走る線の点（`graph_service.py: GraphService.route_line`）。"""
        return self._graph_service.route_line(edge_ids)

    def path_of(self, context: RoadGraphContext, edge_ids: Sequence[str]) -> list[int]:
        """送られたルートの道のidの列を、区間の番号の列にする。今の道路網に無い区間があれば`RoutingError`。"""
        resolved = [lazy_index_of(context, edge_id) for edge_id in edge_ids]
        unknown = [edge_id for edge_id, index in zip(edge_ids, resolved, strict=True) if index is None]
        if unknown:
            # 区間の鍵はOSMの道のidを含むため、常時のログへ載る例外の文には件数だけを書く（logging.md 基本原則4）。
            logger.debug("経路に未知のEdgeが含まれています first=%s", unknown[0])
            raise RoutingError(f"経路に未知のEdgeが含まれています count={len(unknown)}")
        return [index for index in resolved if index is not None]

    async def traced_along(
        self, context: RoadGraphContext, path: list[int], waypoints: list[Coordinates], end: ResolvedEnd | None,
    ) -> TracedLoop:
        """区間の番号の列`path`を、評価できる経路として確かめて`TracedLoop`にする。

        もとの列は画面から送られるので、**順につながり・起点から始まり・終点（目的地、無ければ出発地）へ着く**ことを
        ここで確かめる（送られた列をそのまま信じると、評価は成功するのに経路として成立しないルートが候補一覧へ並ぶ）。

        置いた経由地は生成と同じNodeへ寄せ、組んだ経路の中で置いた順に通る所を探す（`domain/loop_routing.py: waypoint_offsets_along`）。

        終点（`resolve_end`の結果）は生成と同じ所で決めるため、比べる相手は元の候補が実際に終わったNodeになる。

        時刻で変わる交通規制は、この経路で実際に走る時刻で照らす。
        """
        return await run_step(self._traced_along, context, path, waypoints, end)

    def _traced_along(
        self, context: RoadGraphContext, path: list[int], waypoints: list[Coordinates], end: ResolvedEnd | None,
    ) -> TracedLoop:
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

        snapped = [snap_point(context, point) for point in waypoints]
        leg_of_edge, hours, _ = legs_along(context, path)
        blocked = sum(not np.isfinite(context.legs[leg].cost_lazy[edge]) for edge, leg in zip(path, leg_of_edge, strict=True))
        regulated = context.composer.regulated_along(context.lazy_graph.edge_rows[path], np.array(hours))
        if blocked or regulated.closed:
            raise RoutingError(f"経路が、通る時刻に通れない所を通ります count={blocked}")
        return TracedLoop(bearing=None, distance_km=path_km(context, path), data=path, leg_of_edge=leg_of_edge,
                          waypoint_offsets=waypoint_offsets_along([tails[0], *heads], [None if found is None else found[0] for found in snapped]),
                          road_joins=[])

    async def evaluate_loops(
        self, context: RoadGraphContext, traced: list[TracedLoop], start_time: datetime
    ) -> list[EvaluatedRoute]:
        """選んだ経路を応答の候補へ組み立てる（`road_graph_candidates.py: evaluate_routes`）。"""
        return await evaluate_routes(context, traced, start_time)

"""ルート編集の道の選び直し: 今のルートの一部か全体の道を、生成と同じ道の選び（`RoadGraphEngine.trace_fixed_points`・`select_routes`）で
選び直し、評価して返す。ここが決めるのは、選び直す範囲・通らせる点・選ばれた道のうちどれを候補にするかだけ。"""

import logging
from datetime import datetime

import numpy as np
import shapely

from app.domain.errors import RoutingError
from app.domain.geo import haversine_distance_km_pairs, plane_m
from app.domain.loop_routing import TracedLoop
from app.domain.no_route_reasons import NO_OTHER_ROAD_REASON, UNEDITABLE_REASON
from app.domain.route import Coordinates, EvaluatedRoute, RouteEditResult, SectionFigures
from app.domain.route_editing import MatchedRoads, RestoreChange, RouteEdit, SectionChange, figures_between, match_roads
from app.domain.route_rules import RouteRules
from app.domain.route_search import LengthBand
from app.services.road_graph_context import ResolvedEnd, RoadGraphContext, node_coordinates
from app.services.road_graph_engine import RoadGraphEngine

logger = logging.getLogger("ridecompass.generate")


class _Editor:
    """今のルート1本の変更1つ。"""

    def __init__(self, engine: RoadGraphEngine, context: RoadGraphContext, edit: RouteEdit, waypoints: list[Coordinates],
                 end: ResolvedEnd | None, max_routes: int):
        self.engine, self.context, self.edit, self.waypoints, self.end, self.max_routes = engine, context, edit, waypoints, end, max_routes
        # ルートは区間の番号の列で、`now_m`は今のルートの道の境ごとの、始まりからの長さ（m）。
        self.now, self.base = engine.path_of(context, edit.edge_ids), engine.path_of(context, edit.base_edge_ids)
        self.now_m = self.at_m(self.now)
        self.join_m = RouteRules.of(float(self.now_m[-1]), context.tuning).return_after_m
        self.changes = self.match(self.base, self.now)
        # 選び直す範囲（今のルートの道の境の番号）。
        self.start, self.stop = 0, len(self.now)

    def at_m(self, path: list[int]) -> np.ndarray:
        return np.concatenate([[0.0], np.cumsum(self.context.statics.edge_length_m[path])])

    def match(self, before: list[int], after: list[int]) -> list[MatchedRoads]:
        return match_roads(before, after, self.at_m(after), self.join_m)

    async def paths(self, waypoint_places: list[int]) -> list[list[int]] | str:
        """変えたルートの、区間の番号の列（おすすめの順）。無ければ、その理由。`waypoint_places`は、置いた経由地を今のルートが通る所（道の境の番号）。"""
        change = self.edit.change
        if isinstance(change, RestoreChange):
            changed = [span for span in self.changes if not span.same]
            if change.index >= len(changed):
                return UNEDITABLE_REASON
            (a, b), (c, d) = changed[change.index].before, changed[change.index].after
            return [self.now[:c] + self.base[a:b] + self.now[d:]]
        if isinstance(change, SectionChange):
            return await self._section(change, waypoint_places)
        return await self._through([], self.waypoints, self.end, LengthBand.around(float(self.now_m[-1]) / 1000, self.context.tuning), 1)

    async def _through(self, ridden: list[int], points: list[Coordinates], end: ResolvedEnd | None, band: LengthBand | None, count: int) -> list[list[int]]:
        """`ridden`の先から`points`を順に通って`end`へ着く道を、生成と同じ道の選びで選んだ、出発地からの区間の列。"""
        try:
            fixed = await self.engine.trace_fixed_points(self.context, points, end, ridden=ridden)
        except RoutingError as exc:
            logger.info("edit points could not be connected: %s", exc)
            return []
        return [route.data for route in (await self.engine.select_routes(self.context, fixed, band, count)).traced]

    async def _section(self, change: SectionChange, waypoint_places: list[int]) -> list[list[int]] | str:
        """始点から終点までを、間の経由地と、描いた帯それぞれの真ん中を通る、今と違う道に替えたルート。"""
        context, now = self.context, self.now
        self.start, self.stop = (int(np.abs(self.now_m - km * 1000).argmin()) for km in (change.start_km, change.stop_km))
        if self.start >= self.stop:
            return NO_OTHER_ROAD_REASON
        nodes = np.array([context.origin_node, *context.lazy_graph.edge_to[now].tolist()])
        inside = nodes[self.start:self.stop + 1]
        origin = node_coordinates(context, int(inside[0]))
        corners = np.column_stack(plane_m(context.node_lat[inside], context.node_lon[inside], origin))
        road, corner_m = shapely.LineString(corners), np.concatenate([[0.0], np.cumsum(np.hypot(*np.diff(corners, axis=0).T))])
        # 通る順は、今のルートの上の順（描いた順ではない）。
        points = [(float(corner_m[place - self.start]), point)
                  for place, point in zip(waypoint_places, self.waypoints, strict=True) if self.start < place < self.stop]
        for band in change.bands:
            # 帯は目安で、今の道の方が軽ければ通らないので、真ん中を通らせる。
            line = np.array([[point.latitude for point in band.path], [point.longitude for point in band.path]])
            drawn_km = np.concatenate([[0.0], np.cumsum(haversine_distance_km_pairs(*line[:, 1:], *line[:, :-1]))])
            latitude, longitude = (np.array([np.interp(drawn_km[-1] / 2, drawn_km, values)]) for values in line)
            along_m = road.project(shapely.Point(*np.column_stack(plane_m(latitude, longitude, origin))))
            points.append((float(along_m), Coordinates(latitude=float(latitude[0]), longitude=float(longitude[0]))))
        node = int(nodes[self.stop])
        found = await self._through(
            now[:self.start], [point for _, point in sorted(points, key=lambda placed: placed[0])],
            ResolvedEnd(node, node_coordinates(context, node)), None, self.max_routes + 1)
        roads = [road + now[self.stop:] for road in found]
        return [road for road in roads if road != now][:self.max_routes] or NO_OTHER_ROAD_REASON

    def result(self, before: EvaluatedRoute, after: EvaluatedRoute, path: list[int]) -> RouteEditResult:
        """変えたルートの、元のルート・今のルートとの対応と、見比べる範囲の値。"""
        start, stop = self.start, self.stop
        now_km, made_km, base_km = (self.at_m(route) / 1000 for route in (self.now, path, self.base))
        roads, roads_km = self.now[start:stop], now_km[start:]
        if self.edit.change.kind == "reverse":
            # 逆に走る道は別の区間なので、今のルートを逆からたどった区間（逆に走れなければ-1）と比べる。
            roads, roads_km = self.context.statics.reverse_edge[self.now][::-1].tolist(), now_km[::-1]
        spans = match_roads(roads, path[start:len(path) - len(self.now) + stop], made_km[start:] * 1000, self.join_m)
        section = figures_between(before, float(now_km[start]), float(now_km[stop]))
        # 範囲の外も、着く時刻が変わると値が動く。変えたあとの全体の差と同じ数字になるよう、範囲の値に全体の差を足す。
        return RouteEditResult(
            changes=[span.on(base_km, made_km) for span in self.match(self.base, path) if not span.same],
            spans=[span.on(roads_km, made_km[start:]) for span in spans], before=section,
            after=SectionFigures(
                distance_km=section.distance_km + after.distance_km - before.distance_km,
                estimated_duration_seconds=section.estimated_duration_seconds + after.estimated_duration_seconds - before.estimated_duration_seconds,
                burden_seconds=section.burden_seconds + after.penalty.burden_seconds - before.penalty.burden_seconds))


async def edited_routes(
    engine: RoadGraphEngine, context: RoadGraphContext, edit: RouteEdit, waypoints: list[Coordinates], end: ResolvedEnd | None,
    max_routes: int, start_time: datetime,
) -> list[tuple[EvaluatedRoute, RouteEditResult]] | str:
    """今のルートに変更`edit`をしたルートを、評価して返す（おすすめの順）。無ければ、利用者へ見せる理由。"""
    editor = _Editor(engine, context, edit, waypoints, end, max_routes)

    async def evaluated(path: list[int], through: list[Coordinates]) -> tuple[TracedLoop, EvaluatedRoute]:
        # レグ（区間を通る時刻）はルートごとに違うので、1本ずつ確かめて評価する。
        traced = engine.traced_along(context, path, through, end)
        (route,) = await engine.evaluate_loops(context, [traced], start_time)
        return traced, route

    now, before = await evaluated(editor.now, waypoints[::-1] if edit.change.kind == "reverse" else waypoints)
    paths = await editor.paths(now.waypoint_offsets)
    if isinstance(paths, str):
        return paths
    routes = [await evaluated(path, waypoints) for path in paths]
    return [(route, editor.result(before, route, traced.data)) for traced, route in routes] or UNEDITABLE_REASON

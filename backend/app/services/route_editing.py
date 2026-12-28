"""ルート編集の道の選び直し: 今のルートの一部か全体の道を、生成と同じ道の選び（`RoadGraphEngine.trace_fixed_points`・`select_routes`）で
選び直し、評価して返す。ここが決めるのは、選び直す範囲・通らせる点・選ばれた道のうちどれを候補にするかだけ。"""

import logging
from dataclasses import dataclass
from datetime import datetime

import numpy as np

from app.domain.errors import RoutingError
from app.domain.geo import haversine_distance_km_array, haversine_distance_km_pairs
from app.domain.loop_routing import waypoint_offsets_along
from app.domain.map_marks import RideBandMark
from app.domain.no_route_reasons import DRAWN_ACROSS_ORIGIN_REASON, NO_OTHER_ROAD_REASON, UNEDITABLE_REASON
from app.domain.route import Coordinates, EvaluatedRoute, RouteEditResult, SectionFigures
from app.domain.route_editing import MatchedRoads, RestoreChange, RouteEdit, figures_between, match_roads, place_drawn
from app.domain.route_rules import RouteRules
from app.domain.route_search import LengthBand
from app.services.road_graph_context import ResolvedEnd, RoadGraphContext, node_coordinates, snap_point
from app.services.road_graph_engine import RoadGraphEngine

logger = logging.getLogger("ridecompass.generate")

#: 描いた所の前と後ろに足して選び直す長さ（描いた線の長さに対する割合）。替わり始める所を、道の選びが決められるようにする。
_MARGIN_RATIO = 0.5


@dataclass(frozen=True)
class _Path:
    """区間の番号の列でたどるルートと、道の境ごとのノード・始まりからの長さ（m）。"""

    edges: list[int]
    nodes: list[int]
    at_m: np.ndarray

    @classmethod
    def of(cls, context: RoadGraphContext, edges: list[int]) -> "_Path":
        graph = context.lazy_graph
        return cls(edges, [int(graph.edge_from[edges[0]]), *graph.edge_to[edges].tolist()],
                   np.concatenate([[0.0], np.cumsum(context.statics.edge_length_m[edges])]))


class _Editor:
    """今のルート1本の変更1つ。"""

    def __init__(self, engine: RoadGraphEngine, context: RoadGraphContext, edit: RouteEdit, waypoints: list[Coordinates],
                 end: ResolvedEnd, max_routes: int):
        self.engine, self.context, self.edit, self.waypoints, self.end, self.max_routes = engine, context, edit, waypoints, end, max_routes
        self.now = _Path.of(context, engine.path_of(context, edit.edge_ids))
        self.base = _Path.of(context, engine.path_of(context, edit.base_edge_ids))
        self.join_m = RouteRules.of(float(self.now.at_m[-1]), context.tuning).return_after_m
        self.changes = self.match(self.base, self.now)
        # 選び直す範囲（今のルートの道の境の番号）。
        self.start, self.stop = 0, len(self.now.edges)

    def match(self, before: _Path, after: _Path) -> list[MatchedRoads]:
        return match_roads(before.edges, after.edges, after.at_m, self.join_m)

    async def paths(self) -> list[list[int]] | str:
        """変えたルートの、区間の番号の列（おすすめの順）。無ければ、その理由。"""
        change = self.edit.change
        if isinstance(change, RestoreChange):
            changed = [span for span in self.changes if not span.same]
            if change.index >= len(changed):
                return UNEDITABLE_REASON
            (a, b), (c, d) = changed[change.index].before, changed[change.index].after
            return [self.now.edges[:c] + self.base.edges[a:b] + self.now.edges[d:]]
        if change.kind == "draw":
            return await self._drawn(change.band)
        return await self._through([], self.waypoints, self.end, float(self.now.at_m[-1]), 1)

    async def _through(self, ridden: list[int], points: list[Coordinates], end: ResolvedEnd, length_m: float, count: int) -> list[list[int]]:
        """`ridden`の先から`points`を順に通って`end`へ着く、全長が`length_m`前後の道を選んだ、出発地からの区間の列。"""
        try:
            fixed = await self.engine.trace_fixed_points(self.context, points, end, ridden=ridden)
        except RoutingError as exc:
            logger.info("edit points could not be connected: %s", exc)
            return []
        selected = await self.engine.select_routes(self.context, fixed, LengthBand.around(length_m / 1000, self.context.tuning), count)
        return [route.data for route in selected.traced]

    def _waypoint_places(self, waypoints: list[Coordinates]) -> list[int]:
        """置いた経由地を今のルートが通る所（道の境の番号）。"""
        snapped = [snap_point(self.context, point) for point in waypoints]
        return waypoint_offsets_along(self.now.nodes, [None if snap is None else snap[0] for snap in snapped])

    async def _drawn(self, band: RideBandMark) -> list[list[int]] | str:
        """描いた線の所を通る、今と違う道に替えたルート。"""
        context, now = self.context, self.now
        line = np.array([[point.latitude for point in band.path], [point.longitude for point in band.path]])
        drawn_m = np.concatenate([[0.0], np.cumsum(haversine_distance_km_pairs(*line[:, 1:], *line[:, :-1]) * 1000)])
        length_m = float(drawn_m[-1])
        ends_m = [haversine_distance_km_array(context.node_lat[now.nodes], context.node_lon[now.nodes], point) * 1000
                  for point in (band.path[0], band.path[-1])]
        rules = RouteRules.of(length_m, context.tuning)
        place = place_drawn(ends_m, length_m, now.at_m, now.nodes[0] == now.nodes[-1], rules.same_place_m)
        if place is None:
            return DRAWN_ACROSS_ORIGIN_REASON
        self._widen(*place, length_m * _MARGIN_RATIO)
        node = now.nodes[self.stop]
        margins_m = float(now.at_m[self.stop] - now.at_m[self.start] - now.at_m[place[1]] + now.at_m[place[0]])
        # 描いた線の端と、今のルートの間をつなぐ分。
        reach_m = sum(float(gap.min()) for gap in ends_m)
        # 帯は目安で、今の道の方が軽ければ通らないので、描いた線の真ん中を通らせる。
        latitude, longitude = (float(np.interp(length_m / 2, drawn_m, values)) for values in line)
        found = await self._through(
            now.edges[:self.start], [Coordinates(latitude=latitude, longitude=longitude)],
            ResolvedEnd(node, node_coordinates(context, node)),
            float(now.at_m[self.start]) + margins_m + length_m + reach_m, self.max_routes + 1)
        roads = [road + now.edges[self.stop:] for road in found]
        return [road for road in roads if road != now.edges][:self.max_routes] or NO_OTHER_ROAD_REASON

    def _widen(self, start: int, stop: int, margin_m: float) -> None:
        """描いた所の前後へ範囲を広げる。描いた所の外にある、もう変えた所と置いた経由地には踏み込まない（そこまで選び直してしまう）。"""
        at_m = self.now.at_m
        kept = [span.after for span in self.changes if not span.same] + [(at, at) for at in self._waypoint_places(self.waypoints)]
        middle = {(a, b): (at_m[a] + at_m[b]) / 2 for a, b in kept}
        self.start = max([0, int(np.searchsorted(at_m, at_m[start] - margin_m, side="right")) - 1,
                          *(b for (a, b), at in middle.items() if at <= at_m[start])])
        self.stop = min([len(at_m) - 1, int(np.searchsorted(at_m, at_m[stop] + margin_m)),
                         *(a for (a, b), at in middle.items() if at >= at_m[stop])])

    def result(self, before: EvaluatedRoute, after: EvaluatedRoute, path: list[int]) -> RouteEditResult:
        """変えたルートの、元のルート・今のルートとの対応と、見比べる範囲の値。"""
        made, start, stop = _Path.of(self.context, path), self.start, self.stop
        now_km, made_km, base_km = (route.at_m / 1000 for route in (self.now, made, self.base))
        roads, roads_km = self.now.edges[start:stop], now_km[start:]
        if self.edit.change.kind == "reverse":
            # 逆に走る道は別の区間なので、今のルートを逆からたどった区間（逆に走れなければ-1）と比べる。
            roads, roads_km = self.context.statics.reverse_edge[self.now.edges][::-1].tolist(), now_km[::-1]
        spans = match_roads(roads, path[start:len(path) - len(self.now.edges) + stop], made.at_m[start:], self.join_m)
        section = figures_between(before, float(now_km[start]), float(now_km[stop]))
        # 範囲の外も、着く時刻が変わると値が動く。変えたあとの全体の差と同じ数字になるよう、範囲の値に全体の差を足す。
        return RouteEditResult(
            changes=[span.on(base_km, made_km) for span in self.match(self.base, made) if not span.same],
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
    if end is None:
        raise RoutingError("終点を道路網へ寄せられません")
    editor = _Editor(engine, context, edit, waypoints, end, max_routes)

    async def evaluated(path: list[int], through: list[Coordinates]) -> EvaluatedRoute:
        # レグ（区間を通る時刻）はルートごとに違うので、1本ずつ確かめて評価する。
        (route,) = await engine.evaluate_loops(context, [engine.traced_along(context, path, through, end)], start_time)
        return route

    before = await evaluated(editor.now.edges, waypoints[::-1] if edit.change.kind == "reverse" else waypoints)
    paths = await editor.paths()
    if isinstance(paths, str):
        return paths
    routes = [(path, await evaluated(path, waypoints)) for path in paths]
    return [(route, editor.result(before, route, path)) for path, route in routes] or UNEDITABLE_REASON

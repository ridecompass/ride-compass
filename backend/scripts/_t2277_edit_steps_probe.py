"""tasks#2277 の調べ: 目標距離つきの編集の、足された時間の内訳を本番のコンテナで測る（使い捨て。調べが済んだら消す）。

    python backend/scripts/run_probe.py --in-container backend/scripts/_t2277_edit_steps_probe.py

`prod_route_check.py` と同じ条件（起点・目標距離15km・既定の候補数と巡航速度）で生成を1回し、1本目の候補へ次の編集を順に3回ずつ当てる。
本番には書き込まない（生成の結果はこのプロセスのメモリにだけ置く）。

- 目標距離つき（今の本番の経路）: 半径を目標距離から決め、答えを量る（① と ② の両方を通る）
- 目標距離なし（tasks#2244 の前の経路）: ① も ② も通らない
- 目標距離つき・半径は目標距離なしで決める: ② だけを通る。量った値が「目標距離つき」と一致するかも見る（半径を狭めても物差しが変わらないか）

逆回り（`reverse`）と、道を変えない編集（`keep`。生成の候補の `order` と一致するかを見る）の2つの変更で測る。
段ごとの時間は、エンジンの土台の作り（`prepare`）・編集の道の選び（`edited_routes`）・量る段（`place_stops` と `units_of_length`）を包んで取る。
"""

import asyncio
import json
import time
from contextlib import contextmanager
from datetime import datetime

from app.api.dependencies import _open_route_generation_setup
from app.api.routers.routes import RouteGenerateRequest
from app.domain.route_request import ASSUMED_SPEED_KMH, DEFAULT_MAX_ROUTES
from app.domain.time_zone import JST
from app.infrastructure.database import get_session_factory
from app.services import route_generator as generator_module
from app.services.definitions_loading import refresh_definitions
from app.services.road_graph_engine import RoadGraphEngine
from app.services.route_generation_job import generate_route_response

START_POINT = (35.7597, 139.7387)
DISTANCE_KM = 15.0
REPEATS = 3

_steps: dict[str, float] = {}
_notes: dict[str, object] = {}


def _timed(name, function):
    async def wrapper(*args, **kwargs):
        started = time.perf_counter()
        try:
            return await function(*args, **kwargs)
        finally:
            _steps[name] = _steps.get(name, 0.0) + (time.perf_counter() - started) * 1000
    return wrapper


def _install() -> None:
    prepare = RoadGraphEngine.prepare

    async def prepare_noted(self, *args, **kwargs):
        context = await prepare(self, *args, **kwargs)
        _notes["edges"] = int(len(context.lazy_graph.edge_from))
        return context

    RoadGraphEngine.prepare = _timed("prepare_ms", prepare_noted)
    RoadGraphEngine.place_stops = _timed("place_stops_ms", RoadGraphEngine.place_stops)
    RoadGraphEngine.units_of_length = _timed("units_ms", RoadGraphEngine.units_of_length)
    generator_module.edited_routes = _timed("edited_routes_ms", generator_module.edited_routes)
    first_radius = generator_module.RouteGenerator._first_radius_km

    def radius_noted(self, origin, order):
        if _notes.get("radius_without_target"):
            order = generator_module._Order(order.points, order.max_routes, None)
        radius = first_radius(self, origin, order)
        _notes["radius_km"] = round(radius, 2)
        return radius

    generator_module.RouteGenerator._first_radius_km = radius_noted


def _body(now: datetime, *, distance: bool, edit: dict | None = None) -> dict:
    body = {
        "latitude": START_POINT[0], "longitude": START_POINT[1], "road_avoidance": {}, "max_routes": DEFAULT_MAX_ROUTES,
        "assumed_speed_kmh": ASSUMED_SPEED_KMH, "start_time": now.astimezone(JST).isoformat(timespec="seconds"),
    }
    if distance:
        body["distance_km"] = DISTANCE_KM
    if edit is not None:
        body["edit"] = edit
    return body


async def _run(body: dict):
    from app.domain.route import Coordinates
    from app.domain.route_request import RequestedConditions

    request = RouteGenerateRequest.model_validate(body)
    requested = RequestedConditions(
        cost_preference=request.cost_preference, road_avoidance=dict(request.road_avoidance.root), assumed_speed_kmh=request.assumed_speed_kmh,
        map_marks=tuple(request.map_marks or ()), settings=request.settings)
    return await generate_route_response(
        _open_route_generation_setup, requested, origin=Coordinates(latitude=request.latitude, longitude=request.longitude),
        target=request.target, start_time=request.start_time, max_routes=request.max_routes, waypoints=request.waypoints,
        destination=request.destination)


@contextmanager
def _measuring(radius_without_target: bool):
    _steps.clear()
    _notes.clear()
    _notes["radius_without_target"] = radius_without_target
    started = time.perf_counter()
    yield
    _steps["total_ms"] = (time.perf_counter() - started) * 1000


async def main() -> None:
    async with get_session_factory()() as session:
        await refresh_definitions(session)
    _install()
    now = datetime.now(JST)
    with _measuring(False):
        generated = await _run(_body(now, distance=True))
    route = generated.routes[0]
    print(json.dumps({"case": "generate", **{k: round(v) for k, v in _steps.items()}, "routes": len(generated.routes),
                      "order": route.order.model_dump() if hasattr(route.order, "model_dump") else str(route.order)}, ensure_ascii=False))
    cases = [("target", True, False), ("no_target", False, False), ("target_small_radius", True, True)]
    for change in ("reverse", "keep"):
        edit = {"edge_ids": list(route.edge_ids), "base_edge_ids": list(route.edge_ids), "change": {"kind": change}}
        for _ in range(REPEATS):
            for name, distance, small in cases:
                with _measuring(small):
                    result = await _run(_body(now, distance=distance, edit=edit))
                orders = [candidate.order.model_dump() if hasattr(candidate.order, "model_dump") else str(candidate.order) for candidate in result.routes]
                print(json.dumps({"case": f"{change}/{name}", **{k: round(v) for k, v in _steps.items()},
                                  **{k: v for k, v in _notes.items() if k != "radius_without_target"}, "orders": orders}, ensure_ascii=False))


if __name__ == "__main__":
    asyncio.run(main())

"""探索エンジンの組み立てと、省略された評価条件の既定の解決。組んだエンジンで要求の対象の候補を作る段取り。"""

from collections.abc import Callable, Mapping, Sequence
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from datetime import datetime
from typing import assert_never

from app.services.generation_slots import run_step
from app.domain.cost_preference import CostPreference
from app.domain.no_route_reasons import RoadLineRefusal
from app.domain.road_avoidance import AvoidanceLevel, resolve_road_avoidance
from app.domain.model_settings import ModelSettings
from app.domain.road_network import RoadNetwork
from app.domain.route import Coordinates, DrawnLine, RoadLine, RouteCandidate
from app.domain.route_request import (
    DistanceTarget,
    EditTarget,
    NoDistanceTarget,
    RequestedConditions,
    RouteTarget,
)
from app.infrastructure import road_network_store
from app.services.graph_service import GraphService
from app.services.road_graph_engine import RoadGraphEngine
from app.services.route_generator import RouteGenerator
from app.services.weather_service import WeatherService


@dataclass(frozen=True)
class _AppliedConditions:
    """実際に適用された評価条件。レスポンスの条件エコーにもそのまま使う。"""

    # 利用者のつまみと軸ごとの倍率（今の費用の軸を全部書いた形）。
    cost_preference: CostPreference
    # 仮定巡航速度（km/h）。通過予定時刻・到達予想時刻・所要時間の算出に使う。
    assumed_speed_kmh: float
    # 避け方を選べる行（`<分け方>.<区分>`）→段。今の区分の行を全部持つ。
    road_avoidance: Mapping[str, AvoidanceLevel]


@dataclass
class RouteGenerationSetup:
    """組み立て済みのエンジンと、実際に適用された評価条件。"""

    generator: RouteGenerator
    conditions: _AppliedConditions
    # 1回の生成が読む較正値・区分・軸の定義（エンジンへ渡したのと同じ写し）。
    settings: ModelSettings


def assemble_route_generation_setup(
    graph_service: GraphService,
    weather_service: WeatherService,
    requested: RequestedConditions,
) -> RouteGenerationSetup:
    """エンジンを組む唯一の入口。ルート生成・計測・テストのどれもここを通る。

    省略された評価条件の既定はここで1度だけ決める。以後は解決済みの値だけを回し、
    レスポンスのconditionsへも同じ値をエコーする（画面が見る値と探索が使う値を分けない）。
    較正値・区分・軸の定義は要求が運ぶ写し（`requested.settings`）を回し、生成の間は管理APIの書き込みに左右されない。
    """
    settings = requested.settings
    applied = _AppliedConditions(
        cost_preference=requested.cost_preference.resolved(settings.cost_axes),
        assumed_speed_kmh=requested.assumed_speed_kmh,
        road_avoidance=resolve_road_avoidance(requested.road_avoidance, settings.road_classes),
    )
    engine = RoadGraphEngine(
        graph_service,
        weather_service,
        cost_preference=applied.cost_preference,
        road_avoidance=applied.road_avoidance,
        ride_bands=requested.map_marks,
        assumed_speed_kmh=applied.assumed_speed_kmh,
        settings=settings,
    )
    return RouteGenerationSetup(generator=RouteGenerator(engine), conditions=applied, settings=settings)


async def connect_road_line(
    open_setup: Callable[[RoadNetwork], AbstractAsyncContextManager[RouteGenerationSetup]],
    points: Sequence[Coordinates],
    drawn: Sequence[DrawnLine],
    start_time: datetime,
) -> RoadLine | RoadLineRefusal:
    """`open_setup`で組んだエンジンで、押した点を道でつなぐ（`route_generator.py: RouteGenerator.road_line`）。つなげなければその理由。"""
    network = await run_step(road_network_store.current)
    async with open_setup(network) as setup:
        return await setup.generator.road_line(points, drawn, start_time)


@dataclass(frozen=True)
class _GeneratedRoutes:
    """1回の生成の候補と、それに実際に適用された条件。"""

    candidates: list[RouteCandidate]
    # 続きで、前に出したルートが軽くなったもの（idは前と同じ）と、印ごとの一番の候補のid。
    renewed: list[RouteCandidate]
    best: dict[str, str]
    # 候補も`renewed`も0件のときの原因の要約。
    no_candidates_reason: str | None
    # 目的地を道路網の届く点へ補正したときの座標。
    corrected_destination: Coordinates | None
    # 条件のとおりには出せなかったことの、利用者へ見せる知らせ。
    notices: list[str]
    # 候補数の上限。
    max_routes: int
    conditions: _AppliedConditions


async def generate_route_candidates(
    open_setup: Callable[[RoadNetwork], AbstractAsyncContextManager[RouteGenerationSetup]],
    *,
    origin: Coordinates,
    target: RouteTarget,
    start_time: datetime,
    max_routes: int,
) -> _GeneratedRoutes:
    """`open_setup`で組んだエンジンで、対象（距離あり・距離なし・今のルートの変更）の候補を作る。

    道路網はここで1度だけ読んで`open_setup`へ渡し、生成の間は区間をそれだけから切り出す（`GraphService`）。生成の途中で作り直しが
    入れ替わっても切り出す区間の世代は混ざらず、候補にはその世代を付ける。

    長さの指定があるかは要求の検証が型で決め済みで、ここは型から目標距離（指定が無ければNone）を取り出して渡すだけ（距離の有無を見直さない）。
    """
    # 読むのはディスクの置き場なので、イベントループの外で。
    network = await run_step(road_network_store.current)
    async with open_setup(network) as setup:
        generator = setup.generator
        match target:
            case EditTarget():
                generated = await generator.edit(origin, target.points, target.edit, max_routes, start_time, target.distance_km)
            case NoDistanceTarget() | DistanceTarget():
                generated = await generator.generate(
                    origin=origin,
                    points=target.points,
                    target_km=None if isinstance(target, NoDistanceTarget) else target.distance_km,
                    max_routes=max_routes,
                    start_time=start_time,
                )
            case _:
                assert_never(target)

        def of_network(candidates: list[RouteCandidate]) -> list[RouteCandidate]:
            return [candidate.model_copy(update={"network_revision": network.revision}) for candidate in candidates]

        return _GeneratedRoutes(
            candidates=of_network(generated.candidates),
            renewed=of_network(generated.renewed),
            best=generated.best,
            no_candidates_reason=generated.no_candidates_reason,
            corrected_destination=generated.corrected_destination,
            notices=generated.notices,
            max_routes=max_routes,
            conditions=setup.conditions,
        )

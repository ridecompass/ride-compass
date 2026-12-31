"""`services/route_generator.py`——ルート候補の生成の段取り（距離あり・距離なし・ルート編集の入口）。

ここで見ないもの:
- 道の選び・経路探索・評価の中身 → `RoadGraphEngine`（`test_route_generation_behavior.py`・ルート編集は`test_route_editing_behavior.py`）。ここでは代役に置き換える
- 区間から候補への集約の計算（費用・代償の内訳・事実の量） → `test_route_generation_segments.py`・`test_route.py`
- 距離あり・距離なしのどちらの入口を使うか（要求の検証が選ぶ）とAPIの受け口 → `test_routes_generate.py`
- エンジンへ渡す引数（探索の範囲・経由地の並び・出発時刻・候補数）と、エンジンを呼んだか・何回か → 読むだけの呼び出しなので
  確かめない。経由地を順に通って起点か目的地で終わること・目的地の補正を引き継ぐことは`test_route_generation_behavior.py`が経路で見る
- 並びの鍵の中身（1kmあたりの費用・所要時間の無い候補を末尾へ回すこと） → `test_route_search.py`

エンジンの代役は、各メソッドを`RoadGraphEngine`の同名メソッドの署名へ当ててから呼ぶ（`create_autospec`）。応答を返すだけで、呼ばれ方を記録しない。
代役が返す経路は本物の型（`TracedLoop`・`SelectedRoutes`・`EvaluatedRoute`・`PlacedStops`・`ResolvedEnd`）で作る。
探索の文脈（`context`）は段取りにとって中身を読まない値で、読むのは評価の段ごとの所要時間（`evaluate_steps_ms`）だけのため、その
属性だけを持つ器で渡す。
"""
import logging
from datetime import datetime
from types import SimpleNamespace

import pytest

from app.domain.errors import GENERATION_BUSY_MESSAGE, RoutingError, SearchAreaTooLargeError, SearchMemoryBusyError
from app.domain.model_settings import ModelSettings
from app.domain.route import Coordinates, EvaluatedRoute, RouteCandidate
from app.domain.road_classes import EMPTY_ROAD_CLASSES
from app.domain.route_request import FixedPoints
from app.domain.route_editing import RestoreChange, RouteEdit
from app.domain.time_zone import JST
from app.services import route_generator
from app.services.road_graph_context import PlacedStops, ResolvedEnd
from app.services.road_graph_engine import RoadGraphEngine
from app.services.route_generator import RouteGenerator
from app.services.route_selection import SelectedRoutes
from unittest.mock import create_autospec
from tests.cost_axes_fixture import cost_axes
from tests.route_world import evaluated_route
from tests.tuning_fixture import TUNED

ORIGIN = Coordinates(latitude=35.6789, longitude=139.7712)
WAYPOINT = Coordinates(latitude=35.69, longitude=139.78)
DESTINATION = Coordinates(latitude=35.70, longitude=139.80)
START = datetime(2026, 9, 24, 8, 0, tzinfo=JST)
AREA_PHRASE = "候補を生成できませんでした。対応エリア外の可能性があります。"
UNREACHABLE = "指定した経由地・目的地を通る経路が見つかりませんでした。地点や「道路」の設定を変えてお試しください。"


def _candidate(key: str, penalty: float = 10.0, **fields) -> EvaluatedRoute:
    """1km・所要時間100秒・代償`penalty`秒の経路。距離と所要時間が揃うので、周回の並び（1kmあたりの代償の秒）
    と目的地の並び（費用）が同じ順になる。戦略層は名前を付け替えうるので、どの候補かは`edge_ids`で見分ける。"""
    return evaluated_route(**{"distance_km": 1.0, "estimated_duration_seconds": 100.0, "cost_seconds": 100.0 + penalty,
                              "direction_label": f"方位-{key}", "edge_ids": [key], **fields})


def _identities(candidates: list[RouteCandidate]) -> list[tuple[str, str, str]]:
    """候補ごとの（id・種類・名前）。"""
    return [(c.id, c.kind, c.direction_label) for c in candidates]


def _as_engine(fake):
    return create_autospec(getattr(RoadGraphEngine, fake.__name__), side_effect=fake)


class FakeEngine:
    """`RoadGraphEngine`の代役（層の境目）。`routes`は評価の答え（経路の鍵 → 候補）、`selected`は選んだ道。終点は、`closes`を渡さなければ
    目的地を置かないときだけ出発地（`True`を渡すと、目的地が出発地のNodeへ寄ったときと同じ）。"""

    def __init__(self, *, routes=None, context=..., prepare_error=None, selected=(), fixed_error=None, fastest=None, closes=None):
        self.settings = ModelSettings(TUNED, EMPTY_ROAD_CLASSES, cost_axes())
        self.routes = routes or {}
        self.context = SimpleNamespace(evaluate_steps_ms={}) if context is ... else context
        self.prepare_error = prepare_error
        self.selected = list(selected)
        self.fixed_error = fixed_error
        self.fastest = fastest
        self.closes = closes

    @_as_engine
    async def prepare(self, origin, points, radius_km, now, *, covering_edge_ids, ride_bands=()):
        if self.prepare_error is not None:
            raise self.prepare_error
        return self.context

    @_as_engine
    def route_line(self, edge_ids):
        return []

    @_as_engine
    async def resolve_end(self, context, destination):
        closes = destination is None if self.closes is None else self.closes
        return ResolvedEnd(node=0 if closes else 1)

    @_as_engine
    async def place_stops(self, context, waypoints, end):
        if self.fixed_error is not None:
            raise self.fixed_error
        return PlacedStops([0] * (len(waypoints) + 1), end.node)

    @_as_engine
    async def select_routes(self, context, stops, target_m, max_routes, untried=None):
        return SelectedRoutes(list(self.selected), of_length=False, summary="selected")

    @_as_engine
    async def evaluate_loops(self, context, traced, start_time):
        return [self.routes[t.data[0]] for t in traced]


async def _no_distance(engine: FakeEngine | RouteGenerator, waypoints, destination, max_routes: int = 3):
    generator = engine if isinstance(engine, RouteGenerator) else RouteGenerator(engine)
    return await generator.generate(ORIGIN, FixedPoints(waypoints=waypoints, destination=destination), None, max_routes, START)


ENTRANCES = {
    "waypoints": lambda generator: generator.generate(ORIGIN, FixedPoints(waypoints=[WAYPOINT], destination=None), None, 1, START),
    "destination": lambda generator: generator.generate(ORIGIN, FixedPoints(waypoints=[], destination=DESTINATION), None, 1, START),
    "edited": lambda generator: generator.edit(
        ORIGIN, FixedPoints(waypoints=[], destination=DESTINATION),
        RouteEdit(edge_ids=["e1"], base_edge_ids=["e1"], change=RestoreChange(kind="restore", index=0)), 1, START, None),
}


def _warned(caplog) -> bool:
    return any(r.name == route_generator.logger.name and r.levelno >= logging.WARNING for r in caplog.records)


# ---- どの入口にも共通すること ----


@pytest.mark.parametrize(
    ("entrance", "phrase"),
    [("waypoints", AREA_PHRASE), ("destination", AREA_PHRASE), ("edited", AREA_PHRASE)],
)
async def test_no_road_data_gives_no_candidates_and_says_why(entrance, phrase, caplog):
    generator = RouteGenerator(FakeEngine(context=None))

    with caplog.at_level(logging.WARNING, logger=route_generator.logger.name):
        assert (result := await ENTRANCES[entrance](generator)).candidates == []

    assert result.no_candidates_reason == f"出発地付近の道路データが未整備のため、{phrase}"
    assert _warned(caplog)


@pytest.mark.parametrize(
    ("error", "reason", "logged"),
    [
        (SearchAreaTooLargeError(edges=1_300_000, limit=1_200_000), "探索範囲の道路が多すぎるため", "edges=1300000"),
        (SearchMemoryBusyError(edges=1_300_000, available=900_000), GENERATION_BUSY_MESSAGE, "available=900000"),
        (RoutingError("no accessible node near origin"), "出発地から走り出せる道が見つかりませんでした。", "no accessible node"),
    ],
)
async def test_a_search_area_that_cannot_be_used_gives_no_candidates_and_says_why(error, reason, logged, caplog):
    """どの入口も上の未整備と同じ所で土台を作るので、ほかの断り方は1つの入口で見る。"""
    generator = RouteGenerator(FakeEngine(prepare_error=error))

    with caplog.at_level(logging.WARNING, logger=route_generator.logger.name):
        assert (result := await ENTRANCES["destination"](generator)).candidates == []

    assert result.no_candidates_reason.startswith(reason)
    assert any(logged in r.getMessage() for r in caplog.records)


# ---- 距離なし・経由地あり ----


@pytest.mark.parametrize("failing", ["fixed_error", "selected"])  # 置いた点どうし・最後の点から終点まで
async def test_waypoints_that_cannot_be_connected_give_no_candidates_and_say_why(failing, caplog):
    generator = RouteGenerator(FakeEngine(
        **({"fixed_error": RoutingError("到達不能")} if failing == "fixed_error" else {"selected": []}),
    ))

    with caplog.at_level(logging.WARNING, logger=route_generator.logger.name):
        assert (result := await _no_distance(generator, [WAYPOINT], None)).candidates == []

    assert result.no_candidates_reason == UNREACHABLE
    assert _warned(caplog)


# ---- 距離なし・経由地なし（目的地ルート） ----


async def test_destination_without_alternatives_says_why(caplog):
    generator = RouteGenerator(FakeEngine())

    with caplog.at_level(logging.WARNING, logger=route_generator.logger.name):
        assert (result := await _no_distance(generator, [], DESTINATION)).candidates == []

    assert result.no_candidates_reason == (
        "指定した目的地までの経路が見つかりませんでした。地点や「道路」の設定を変えてお試しください。")
    assert _warned(caplog)


async def test_a_destination_on_the_origin_without_a_distance_or_waypoints_is_refused_as_nothing_to_generate(caplog):
    """出発地のすぐ隣で折り返すだけの経路を出さない。目的地を置かない同じ要求（要求の検証が断る）と同じ文で断る。"""
    generator = RouteGenerator(FakeEngine(closes=True))

    with caplog.at_level(logging.WARNING, logger=route_generator.logger.name):
        assert (result := await _no_distance(generator, [], DESTINATION)).candidates == []

    assert result.no_candidates_reason == "距離か、経由地・目的地を指定してください。"
    assert _warned(caplog)

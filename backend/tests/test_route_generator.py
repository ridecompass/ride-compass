"""`services/route_generator.py`——ルート生成の戦略層（距離あり・距離なし・乗り換えの入口）。

ここで見ないもの:
- 折返し点の選定・経路探索・評価の中身 → `RoadGraphEngine`（`test_route_generation_behavior.py`・乗り換えは`test_route_splice_behavior.py`と、その判断の部品は`test_route_search.py`）。ここでは代役に置き換える
- 区間から候補への集約の計算（費用・代償の内訳・事実の量） → `test_route_generation_segments.py`・`test_route.py`
- 距離あり・距離なしのどちらの入口を使うか（要求の検証が選ぶ）とAPIの受け口 → `test_routes_generate.py`
- エンジンへ渡す引数（探索の範囲・経由地の並び・出発時刻・候補数）と、エンジンを呼んだか・何回か → 読むだけの呼び出しなので
  確かめない。経由地を順に通って起点か目的地で終わること・目的地の補正を引き継ぐことは`test_route_generation_behavior.py`が経路で見る
- 並びの鍵の中身（周回の1kmあたりの代償の秒・所要時間の無い候補を末尾へ回すこと） → `test_route_search.py`

エンジンの代役は、各メソッドを`RoadGraphEngine`の同名メソッドの署名へ当ててから呼ぶ（`bound`）。応答を返すだけで、呼ばれ方を記録しない。
代役が返す探索結果・経路は本物の型（`TracedLoop`・`LoopTurnarounds`・`PairStage`・`EvaluatedRoute`・`FixedLegs`・`ResolvedEnd`）で作る。
探索の文脈（`context`）は戦略層にとって中身を読まない値で、読むのは評価とたどる段の段ごとの所要時間（`evaluate_steps_ms`・
`trace_steps_ms`）と探索の回数と所要時間（`search_counts`・`search_ms`）だけのため、その属性だけを持つ器で渡す。
"""

import dataclasses
import logging
from datetime import datetime
from types import SimpleNamespace

import pytest

from app.domain.errors import GENERATION_BUSY_MESSAGE, RoutingError, SearchAreaTooLargeError, SearchMemoryBusyError
from app.domain.loop_routing import LoopShape, LoopTurnaround, LoopTurnarounds, PairStage, TracedLoop
from app.domain.model_settings import ModelSettings
from app.domain.route import Coordinates, EvaluatedRoute, RouteCandidate
from app.domain.road_classes import EMPTY_ROAD_CLASSES
from app.domain.route_request import DEFAULT_MAX_ROUTES, MAX_ROUTES, FixedPoints
from app.domain.time_zone import JST
from app.services import route_generator
from app.services.road_graph_context import FixedLegs, ResolvedEnd
from app.services.road_graph_engine import RoadGraphEngine
from app.services.route_generator import RouteGenerator
from tests.bound_fake import bound
from tests.cost_axes_fixture import cost_axes
from tests.route_world import NO_POINTS, evaluated_route
from tests.tuning_fixture import TUNED

ORIGIN = Coordinates(latitude=35.6789, longitude=139.7712)
WAYPOINT = Coordinates(latitude=35.69, longitude=139.78)
DESTINATION = Coordinates(latitude=35.70, longitude=139.80)
START = datetime(2026, 9, 24, 8, 0, tzinfo=JST)
AREA_PHRASE = "候補を生成できませんでした。対応エリア外の可能性があります。"
UNREACHABLE = "指定した経由地・目的地を通る経路が見つかりませんでした。地点や「道路」の設定を変えてお試しください。"
RETRY = "距離や「道路」の設定を変えてお試しください。"


def _candidate(key: str, penalty: float = 10.0, **fields) -> EvaluatedRoute:
    """1km・所要時間100秒・代償`penalty`秒の経路。距離と所要時間が揃うので、周回の並び（1kmあたりの代償の秒）
    と目的地の並び（費用）が同じ順になる。戦略層は名前を付け替えうるので、どの候補かは`edge_ids`で見分ける。"""
    return evaluated_route(**{"distance_km": 1.0, "estimated_duration_seconds": 100.0, "cost_seconds": 100.0 + penalty,
                              "direction_label": f"方位-{key}", "edge_ids": [key], **fields})


def _route(key: str, distance_km: float = 10.0, bearing: int | None = 0) -> TracedLoop:
    return TracedLoop(bearing=bearing, distance_km=distance_km, data=[key], leg_of_edge=[0], waypoint_offsets=[],
                      reversible=False)


def _turnaround(*outcomes: TracedLoop | Exception) -> LoopTurnaround:
    """組み立ての結果（組めた組み立ての周回を組んだ順に。どれも組めなければその失敗1つ）を`data`に抱えた折返し点。
    `data`はエンジンだけが読む。"""
    return LoopTurnaround(bearing=0, data=outcomes[0] if isinstance(outcomes[0], Exception) else outcomes,
                          estimated_m=10_000.0, estimated_cost=1_000.0)


def _keys(candidates: list[RouteCandidate]) -> list[str]:
    return [c.edge_ids[0] for c in candidates]


def _identities(candidates: list[RouteCandidate]) -> list[tuple[str, str, str]]:
    """候補ごとの（id・種類・名前）。"""
    return [(c.id, c.kind, c.direction_label) for c in candidates]


def _fastest(candidates: list[RouteCandidate]) -> list[str]:
    return [c.edge_ids[0] for c in candidates if c.is_fastest]


def _as_engine(fake):
    return bound(getattr(RoadGraphEngine, fake.__name__), fake)


class FakeEngine:
    """`RoadGraphEngine`の代役（層の境目）。`routes`は評価の答え（経路の鍵 → 候補）。終点は、`closes`を渡さなければ
    目的地を置かないときだけ出発地（`True`を渡すと、目的地が出発地のNodeへ寄ったときの前段）。`pair_stages`は中継点2つの
    周回の段の答えを順に並べたもので、出し切ったあとは組の無い出し切った段を返す。段の組のうち1kmあたりの費用が打ち切りの値を
    超えるものは返さない（本物は見込みで打ち切る）。組み立てた1kmあたりの費用は、評価の答えの1kmあたりの費用。`shortened`は中継点の前後を
    探し直したあとの距離（経路の鍵 → km）で、無い鍵の周回は探し直しても変わらない。"""

    def __init__(self, *, routes=None, context=..., prepare_error=None, turnarounds=(), similar=(),
                 fixed_error=None, via=(), fastest=None, build_error=None, drop_evaluated=False, closes=None,
                 pair_stages=None, shortened=None):
        self.settings = ModelSettings(TUNED, EMPTY_ROAD_CLASSES, cost_axes())
        self.routes = routes or {}
        self.context = SimpleNamespace(evaluate_steps_ms={}, trace_steps_ms={}, search_counts={}, search_ms={}) if context is ... else context
        self.prepare_error = prepare_error
        self.turnarounds = list(turnarounds)
        self.similar = set(similar)
        self.fixed_error = fixed_error
        self.via = list(via)
        self.fastest = fastest
        self.build_error = build_error
        self.drop_evaluated = drop_evaluated
        self.closes = closes
        self.pair_stages = None if pair_stages is None else iter(pair_stages)
        self.shortened = shortened or {}

    @_as_engine
    async def prepare(self, origin, points, radius_km, now, *, covering_edge_ids):
        if self.prepare_error is not None:
            raise self.prepare_error
        return self.context

    @_as_engine
    def resolve_end(self, context, destination):
        closes = destination is None if self.closes is None else self.closes
        return ResolvedEnd(node=0, point=ORIGIN) if closes else ResolvedEnd(node=1, point=DESTINATION)

    @_as_engine
    async def trace_fixed_points(self, context, waypoints, end):
        if self.fixed_error is not None:
            raise self.fixed_error
        count = len(waypoints)
        return FixedLegs(segments=[[0]] * count, nodes=[0] * (count + 1), length_m=0.0,
                         end_node=end.node, end_point=end.point)

    @_as_engine
    async def select_loop_turnarounds(self, context, fixed, distance_km, distance_tolerance_km, pool_size):
        return LoopTurnarounds(list(self.turnarounds), self.pair_stages)

    @_as_engine
    async def select_pair_turnarounds(self, context, fixed, pairs, counts, previous, per_km_cap):
        stage = next(pairs, PairStage([], all_firsts=True, exhausted=True))
        kept = [turnaround for turnaround in stage.turnarounds
                if min(self._per_km(loop) for loop in turnaround.data) <= per_km_cap]
        return dataclasses.replace(stage, turnarounds=kept)

    @_as_engine
    def loop_cost_per_km(self, context, loop):
        return self._per_km(loop)

    def _per_km(self, loop):
        route = self.routes[loop.data[0]]
        return route.cost_seconds / route.distance_km

    @_as_engine
    async def trace_loops_from_turnaround(self, context, fixed, turnaround):
        if isinstance(turnaround.data, Exception):
            raise turnaround.data
        return list(turnaround.data)

    @_as_engine
    async def shortcut_relays(self, context, fixed, turnaround, loop):
        key = loop.data[0]
        return dataclasses.replace(loop, distance_km=self.shortened[key]) if key in self.shortened else loop

    @_as_engine
    def is_loop_too_similar(self, context, fixed, candidate, accepted):
        return candidate.data[0] in self.similar

    @_as_engine
    async def select_via_nodes(self, context, fixed, max_routes):
        return list(self.via)

    @_as_engine
    async def select_fastest_route(self, context, fixed):
        return self.fastest

    @_as_engine
    def build_traced_from_edge_ids(self, context, edge_ids, waypoints, end):
        if self.build_error is not None:
            raise self.build_error
        return TracedLoop(
            bearing=None, distance_km=3.0, data=list(edge_ids), leg_of_edge=[0] * len(edge_ids), waypoint_offsets=[],
            reversible=False)

    @_as_engine
    def loop_shapes(self, context, traced):
        return [LoopShape(repeated=0.0, reach=0.0, enclosed=0.0)] * len(traced)

    @_as_engine
    async def evaluate_loops(self, context, traced, start_time):
        return [] if self.drop_evaluated else [self.routes[t.data[0]] for t in traced]


async def _loops(
    engine: FakeEngine | RouteGenerator, max_routes: int = DEFAULT_MAX_ROUTES, points: FixedPoints = NO_POINTS,
):
    """目標10km±1kmの距離ありの生成（`points`を省けば周回）。"""
    generator = engine if isinstance(engine, RouteGenerator) else RouteGenerator(engine)
    return await generator.generate_loops(ORIGIN, 10.0, 1.0, max_routes, START, points=points)


async def _no_distance(engine: FakeEngine | RouteGenerator, waypoints, destination, max_routes: int = 3):
    generator = engine if isinstance(engine, RouteGenerator) else RouteGenerator(engine)
    return await generator.generate_via_waypoints(ORIGIN, waypoints, destination, max_routes, START)


ENTRANCES = {
    "loops": lambda generator: generator.generate_loops(ORIGIN, 10.0, 1.0, DEFAULT_MAX_ROUTES, START, NO_POINTS),
    "waypoints": lambda generator: generator.generate_via_waypoints(ORIGIN, [WAYPOINT], None, 1, START),
    "destination": lambda generator: generator.generate_via_waypoints(ORIGIN, [], DESTINATION, 1, START),
    "spliced": lambda generator: generator.generate_spliced_route(ORIGIN, FixedPoints(waypoints=[], destination=DESTINATION), ("e1",), START),
}


def _warned(caplog) -> bool:
    return any(r.name == route_generator.logger.name and r.levelno >= logging.WARNING for r in caplog.records)


# ---- どの入口にも共通すること ----


@pytest.mark.parametrize(
    ("entrance", "phrase"),
    [("loops", AREA_PHRASE), ("waypoints", AREA_PHRASE), ("destination", AREA_PHRASE),
     ("spliced", "ルートを組み立てられませんでした。")],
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


# ---- 距離あり（周回） ----


def test_turnaround_pool_covers_the_requested_routes():
    """折返し点のプールが求める候補数より少ないと、全部の折返し点が合格しても候補数に届かない。"""
    for max_routes in range(1, MAX_ROUTES + 1):
        assert max_routes <= route_generator.turnaround_pool_size(max_routes)


async def test_loops_without_turnarounds_say_how_far_out_was_searched(caplog):
    generator = RouteGenerator(FakeEngine())

    with caplog.at_level(logging.WARNING, logger=route_generator.logger.name):
        # 片道が数十kmになる距離にする（数kmでは、小数1桁へ丸めると m から km への換算の誤りが消える）。
        assert (result := await generator.generate_loops(ORIGIN, 200.0, 30.0, DEFAULT_MAX_ROUTES, START, NO_POINTS)).candidates == []

    # 範囲は、中継点を選ぶ段が実際に探した、伸ばした目標（200km × `search.relay_selection_stretch`）のリング。
    assert result.no_candidates_reason == f"出発地から片道100.0〜109.1kmで到達できる折返し地点が見つかりませんでした。{RETRY}"
    assert _warned(caplog)


async def test_loops_stop_once_enough_routes_are_accepted():
    keys = ["a", "b", "c", "d"]
    engine = FakeEngine(turnarounds=[_turnaround(_route(k)) for k in keys], routes={k: _candidate(k) for k in keys})

    assert len((await _loops(engine, max_routes=2)).candidates) == 2


@pytest.mark.parametrize(("missing", "unfilled"), [(0, False), (1, True)], ids=["filled", "one_short"])
async def test_the_generation_log_says_when_the_turnaround_pool_was_not_filled(missing, unfilled, caplog):
    """折返し点がプールの数に届かなかった生成は、ログの行だけで分かる。分からないと、頼んだ数より候補が少ない原因を
    選ぶ段の数を見比べて探すことになる。"""
    pool = route_generator.turnaround_pool_size(DEFAULT_MAX_ROUTES)
    keys = [str(i) for i in range(pool - missing)]
    engine = FakeEngine(turnarounds=[_turnaround(_route(k)) for k in keys], routes={k: _candidate(k) for k in keys})

    with caplog.at_level(logging.INFO, logger=route_generator.logger.name):
        await _loops(engine)

    assert any(f"pool_unfilled={missing}" in r.getMessage() for r in caplog.records) is unfilled


async def test_loops_pass_over_turnarounds_whose_return_trip_fails():
    engine = FakeEngine(
        turnarounds=[_turnaround(RoutingError("組めない")), _turnaround(_route("a"))],
        routes={"a": _candidate("a")},
    )

    assert _keys((await _loops(engine)).candidates) == ["a"]


async def test_loops_keep_only_routes_within_the_distance_tolerance():
    lengths = {"edge": 11.0, "over": 11.5, "under": 8.9}
    engine = FakeEngine(turnarounds=[_turnaround(_route(k, distance_km=d)) for k, d in lengths.items()],
                        routes={k: _candidate(k) for k in lengths})

    # 目標±許容のちょうど端は含む。目標より短い側も同じ幅で外す
    assert _keys((await _loops(engine)).candidates) == ["edge"]


@pytest.mark.parametrize(
    ("lengths", "penalties", "taken"),
    [
        ({"outbound": 10.0, "return": 10.0}, {"outbound": 30.0, "return": 10.0}, "return"),
        ({"outbound": 10.0, "return": 10.0}, {"outbound": 10.0, "return": 30.0}, "outbound"),
        ({"outbound": 10.0, "return": 10.0}, {"outbound": 10.0, "return": 10.0}, "outbound"),
        ({"outbound": 10.0, "return": 12.0}, {"outbound": 30.0, "return": 10.0}, "outbound"),
    ],
    ids=["second_cheaper", "first_cheaper", "tie", "cheaper_one_out_of_distance"],
)
async def test_a_turnaround_gives_the_cheapest_of_its_compositions_that_fits_the_distance(lengths, penalties, taken):
    """1つの折返し点で組めた組み立て（組んだ順に並ぶ）のうち、目標±許容に入るものの1kmあたりの費用が最も安いもの
    （同じなら先に組んだもの）だけが候補になる。"""
    engine = FakeEngine(turnarounds=[_turnaround(*(_route(k, distance_km=d) for k, d in lengths.items()))],
                        routes={k: _candidate(k, p) for k, p in penalties.items()})

    assert _keys((await _loops(engine)).candidates) == [taken]


@pytest.mark.parametrize(
    ("points", "durations", "fastest"),
    [
        # 周回は所要時間だけで選んだ基準線を持たないので、返す候補のうち所要時間がいちばん短い1本に印を付ける
        (NO_POINTS, {"hard": 300.0, "easy": 200.0, "mid": 100.0}, ["mid"]),
        # 距離を決めた目的地ルートも同じ
        (FixedPoints(waypoints=[], destination=DESTINATION), {"hard": 300.0, "easy": 200.0, "mid": 100.0}, ["mid"]),
        # 同着は並びの先の方
        (NO_POINTS, {"hard": 100.0, "easy": 100.0, "mid": 100.0}, ["easy"]),
        # 1本だけなら比べる相手が無いので付けない
        (NO_POINTS, {"easy": 100.0}, []),
        # 所要時間のある候補が1本だけでも、比べる相手が無いので付けない
        (NO_POINTS, {"easy": None, "mid": 100.0}, []),
    ],
)
async def test_distance_routes_mark_the_quickest_of_their_own_as_fastest(points, durations, fastest):
    penalties = {"hard": 30.0, "easy": 10.0, "mid": 20.0}
    engine = FakeEngine(
        turnarounds=[_turnaround(_route(k)) for k in durations],
        routes={
            k: _candidate(k, penalties[k], estimated_duration_seconds=d, cost_seconds=(d or 100.0) + penalties[k])
            for k, d in durations.items()
        },
    )

    assert _fastest((await _loops(engine, points=points)).candidates) == fastest


async def test_loops_drop_a_route_too_similar_to_one_already_accepted():
    keys = ["a", "b", "c"]
    engine = FakeEngine(turnarounds=[_turnaround(_route(k)) for k in keys], similar={"b"},
                        routes={k: _candidate(k) for k in keys})

    assert sorted(_keys((await _loops(engine)).candidates)) == ["a", "c"]


@pytest.mark.parametrize(
    ("outcomes", "reason"),
    [
        ([RoutingError("復路なし")], "1件の折り返し地点で、帰り道が見つかりませんでした[「道路」の設定をご確認ください]。"),
        ([_route("x", distance_km=20.0), _route("y", distance_km=1.0)], "2件の周回候補は指定距離[10.0km±1.0km]から外れました。"),
        ([RoutingError("復路なし"), _route("x", distance_km=20.0)],
         "1件の折り返し地点で、帰り道が見つかりませんでした[「道路」の設定をご確認ください]、1件の周回候補は指定距離[10.0km±1.0km]から外れました。"),
    ],
)
async def test_loops_that_all_fall_out_say_why(outcomes, reason, caplog):
    generator = RouteGenerator(FakeEngine(turnarounds=[_turnaround(o) for o in outcomes],
                                          routes={k: _candidate(k) for k in "xy"}))

    with caplog.at_level(logging.WARNING, logger=route_generator.logger.name):
        assert (result := await _loops(generator)).candidates == []

    assert result.no_candidates_reason == reason + RETRY
    assert _warned(caplog)


async def test_the_distance_is_judged_on_the_loop_after_its_relays_are_shortcut():
    """目標を超えて組み立てた周回も、中継点の前後を探し直して目標±許容へ縮めば候補になり、縮まなければ外れる。
    組み立てた長さで判定すると、探し直せば目標に入る周回を捨てる。"""
    engine = FakeEngine(turnarounds=[_turnaround(_route(k, distance_km=11.5)) for k in ("shrinks", "stays")],
                        shortened={"shrinks": 10.5}, routes={k: _candidate(k) for k in ("shrinks", "stays")})

    assert _keys((await _loops(engine)).candidates) == ["shrinks"]


async def test_a_loop_shortcut_out_of_the_distance_gives_way_to_the_next_relay():
    """探し直して目標の下限を割った周回は外れ、費用の順で次の中継点の周回が空きを埋めて、頼んだ数をそろえる。"""
    penalties = {"single-cheap": 10.0, "pair": 20.0, "single-dear": 30.0}
    engine = FakeEngine(turnarounds=[_turnaround(_route(k)) for k in ("single-cheap", "single-dear")],
                        pair_stages=_pairs((["pair"], True)), shortened={"single-cheap": 8.0},
                        routes={k: _candidate(k, p) for k, p in penalties.items()})

    assert _keys((await _loops(engine, max_routes=2)).candidates) == ["pair", "single-dear"]


def _pairs(*stages: tuple[list[str], bool]) -> list[PairStage]:
    """段ごとに（組み立てる組の鍵・出し切ったか）。"""
    return [PairStage([_turnaround(_route(k)) for k in keys], exhausted, exhausted) for keys, exhausted in stages]


async def test_loops_of_one_and_two_relays_are_taken_in_the_order_of_their_assembled_cost():
    """中継点1つの周回が先に候補数だけ合格しても、組み立てた1kmあたりの費用がより安い2つの形があれば、高い1つの形と
    入れ替わる。並べなければ、先に組み立てた形だけが返る。"""
    penalties = {"single-dear": 30.0, "single-cheap": 10.0, "pair": 20.0}
    engine = FakeEngine(turnarounds=[_turnaround(_route(k)) for k in ("single-dear", "single-cheap")],
                        pair_stages=_pairs((["pair"], True)),
                        routes={k: _candidate(k, p) for k, p in penalties.items()})

    assert _keys((await _loops(engine, max_routes=2)).candidates) == ["single-cheap", "pair"]


async def test_two_relay_loops_dearer_than_every_one_relay_loop_fill_the_candidates_left_empty():
    """中継点1つの周回の合格が候補数に満たなければ、1つの形のどれより高い2つの形も候補の空きを埋める。1つの形の最安で
    打ち切ると、出せる周回があるのに頼んだ数より少なく返る。"""
    engine = FakeEngine(turnarounds=[_turnaround(_route("single"))], pair_stages=_pairs((["pair"], True)),
                        routes={"single": _candidate("single", 10.0), "pair": _candidate("pair", 20.0)})

    assert _keys((await _loops(engine, max_routes=2)).candidates) == ["single", "pair"]


@pytest.mark.parametrize(
    ("all_firsts", "stages"),
    [(False, [(24, 2), (24, 4), (48, 4), (48, 8)]), (True, [(12, 4), (12, 8), (12, 16), (12, 32)])],
    ids=["alternating", "firsts_used_up"],
)
def test_each_two_relay_stage_doubles_the_pairs_by_doubling_the_firsts_and_the_seconds_in_turn(all_firsts, stages):
    """組の数が段ごとに4倍に増えると、生成の組み立ての時間が段ごとに4倍に伸びる。1つ目を出し切ったあとに1つ目を倍にすると、
    新しい組が無いまま最安が下がらずに止まり、2つ目を増やした組を試さない。"""
    counts, taken = route_generator.PAIR_START_COUNTS, []
    for _ in stages:
        counts = route_generator.next_pair_counts(counts, all_firsts)
        taken.append(counts)

    assert taken == stages


@pytest.mark.parametrize(
    ("second_stage", "third_taken"),
    [(25.0, False), (15.0, True)],
    ids=["no_cheaper_stops", "cheaper_goes_on"],
)
async def test_two_relay_stages_stop_once_a_doubled_stage_finds_nothing_cheaper(second_stage, third_taken):
    """倍にした段で2つの形の最安が下がらなければ、次の段を組み立てない。下がれば続ける。止めないと、組の数が倍々に増え、
    組み立ての時間が際限なく伸びる。"""
    penalties = {"first": 20.0, "second": second_stage, "third": 5.0}
    engine = FakeEngine(pair_stages=_pairs((["first"], False), (["second"], False), (["third"], False)),
                        routes={k: _candidate(k, p) for k, p in penalties.items()})

    assert ("third" in _keys((await _loops(engine, max_routes=3)).candidates)) is third_taken


async def test_two_relay_stages_stop_when_every_pair_has_been_given():
    """組を出し切った段のあとは、最安が下がっていても次の段を求めない。"""
    engine = FakeEngine(pair_stages=_pairs((["first"], True), (["second"], False)),
                        routes={k: _candidate(k) for k in ("first", "second")})

    assert _keys((await _loops(engine)).candidates) == ["first"]


# ---- 距離あり・置いた点あり ----


LOOPS_NAMED_BY_BEARING = [("loop-00", "loop", "方位-easy"), ("loop-01", "loop", "方位-hard")]


@pytest.mark.parametrize(
    ("points", "closes", "identities"),
    [
        # 出発地へ戻るなら周回と同じく方位の名前
        (FixedPoints(waypoints=[WAYPOINT], destination=None), None, LOOPS_NAMED_BY_BEARING),
        # 目的地が出発地へ寄ったら、目的地を置かない周回と同じ
        (FixedPoints(waypoints=[], destination=DESTINATION), True, LOOPS_NAMED_BY_BEARING),
        # 目的地で終わるなら目的地ルート
        (FixedPoints(waypoints=[], destination=DESTINATION), None,
         [("destination-00", "destination", "目的地ルート"), ("destination-01", "destination", "目的地ルート")]),
    ],
)
async def test_distance_routes_through_placed_points_are_named_by_where_they_end(points, closes, identities):
    engine = FakeEngine(turnarounds=[_turnaround(_route(k)) for k in ("hard", "easy")], closes=closes,
                        routes={"hard": _candidate("hard", 30.0), "easy": _candidate("easy", 10.0)})

    result = (await _loops(engine, points=points)).candidates

    # 距離を決めた生成は、所要時間が最短の1本を足さない（目標の距離と噛み合わない）。最速の印は返す候補の中で付ける
    # （`test_distance_routes_mark_the_quickest_of_their_own_as_fastest`）
    assert _identities(result) == identities


async def test_distance_routes_through_placed_points_without_a_relay_say_so(caplog):
    generator = RouteGenerator(FakeEngine())

    with caplog.at_level(logging.WARNING, logger=route_generator.logger.name):
        assert (result := await _loops(generator, points=FixedPoints(waypoints=[WAYPOINT], destination=None))).candidates == []

    assert result.no_candidates_reason == (
        "置いた地点を通って全長10.0km前後になる経路が見つかりませんでした。距離や地点、「道路」の設定を変えてお試しください。")
    assert _warned(caplog)


# ---- 距離なし・経由地あり ----


@pytest.mark.parametrize(
    ("destination", "closes"),
    [(None, None), (DESTINATION, True)],  # 目的地を置かない・目的地が出発地へ寄った
)
async def test_waypoint_routes_back_to_the_origin_mark_the_quickest_of_their_own_as_fastest(destination, closes):
    """出発地へ戻るルートは所要時間だけで選んだ基準線を足さず、返す候補のうち所要時間がいちばん短い1本に最速の印を付ける。"""
    engine = FakeEngine(via=[_route(k, bearing=None) for k in ("hard", "easy", "mid")], closes=closes,
                        fastest=_route("fastest", bearing=None),
                        routes={"hard": _candidate("hard", 30.0), "easy": _candidate("easy", 10.0),
                                # 所要時間だけが短い（費用は時間の短い分だけ小さい）
                                "mid": _candidate("mid", 20.0, estimated_duration_seconds=80.0, cost_seconds=100.0),
                                "fastest": _candidate("fastest", 5.0)})

    result = (await _no_distance(engine, [WAYPOINT], destination, max_routes=2)).candidates

    # 1kmあたりの費用の小さい順に並べ、大きい側から切る
    assert _identities(result) == [("loop-00", "loop", "経由地ルート"), ("loop-01", "loop", "経由地ルート")]
    assert (_keys(result), _fastest(result)) == (["mid", "easy"], ["mid"])


@pytest.mark.parametrize("failing", ["fixed_error", "via"])  # 置いた点どうし・最後の点から終点まで
async def test_waypoints_that_cannot_be_connected_give_no_candidates_and_say_why(failing, caplog):
    generator = RouteGenerator(FakeEngine(
        **({"fixed_error": RoutingError("到達不能")} if failing == "fixed_error" else {"via": []}),
    ))

    with caplog.at_level(logging.WARNING, logger=route_generator.logger.name):
        assert (result := await _no_distance(generator, [WAYPOINT], None)).candidates == []

    assert result.no_candidates_reason == UNREACHABLE
    assert _warned(caplog)


# ---- 距離なし・経由地なし（目的地ルート） ----


def _destination_engine(fastest: str | None, /, **penalties: float) -> FakeEngine:
    """代替経路は`penalties`の順に返り、`fastest`は所要時間だけで選んだ1本（代替経路と同じ鍵ならその経路）。鍵`fastest`の
    経路は見積もりの所要時間もいちばん短い（費用は同じ代償のほかの候補と比べられるよう、時間の短い分を含めない）。"""
    routes = {
        k: _candidate(k, d, **({"estimated_duration_seconds": 80.0} if k == "fastest" else {}))
        for k, d in penalties.items()
    }
    return FakeEngine(via=[_route(k) for k in penalties if k != "fastest"],
                      fastest=None if fastest is None else _route(fastest), routes=routes)


async def test_destination_routes_add_the_fastest_and_are_ordered_cheapest_first():
    engine = _destination_engine("fastest", hard=30.0, easy=10.0, fastest=20.0)

    result = (await _no_distance(engine, [], DESTINATION)).candidates

    assert _keys(result) == ["easy", "fastest", "hard"]
    assert _identities(result) == [(f"destination-0{i}", "destination", "目的地ルート") for i in range(3)]
    assert _fastest(result) == ["fastest"]


@pytest.mark.parametrize(
    ("max_routes", "expected", "fastest"),
    [
        (2, ["easy", "fastest"], ["fastest"]),  # 費用で最下位の基準線を残し、その次に高い候補を切る
        (1, ["easy"], []),  # 1本だけ返すときは基準線を残さない——軸の倍率が結果に現れなくなる
    ],
)
async def test_destination_routes_cut_the_costliest_but_keep_the_fastest_unless_returning_one(max_routes, expected, fastest):
    engine = _destination_engine("fastest", hard=30.0, easy=10.0, fastest=50.0)

    result = (await _no_distance(engine, [], DESTINATION, max_routes=max_routes)).candidates

    assert (_keys(result), _fastest(result)) == (expected, fastest)


@pytest.mark.parametrize(
    ("fastest", "penalties", "expected", "marked"),
    [
        ("a", {"a": 10.0}, ["a"], []),  # 比べる相手が無いので、印を付けない
        # 最速の経路が引けなければ代替経路だけを返し、その中で所要時間がいちばん短い1本（同着は並びの先）に印を付ける
        (None, {"a": 10.0, "b": 10.0}, ["a", "b"], ["a"]),
    ],
)
async def test_destination_routes_without_the_fastest_route_mark_the_quickest_returned(fastest, penalties, expected, marked):
    result = (await _no_distance(_destination_engine(fastest, **penalties), [], DESTINATION)).candidates

    assert (_keys(result), _fastest(result)) == (expected, marked)


async def test_destination_without_alternatives_says_why(caplog):
    generator = RouteGenerator(FakeEngine())

    with caplog.at_level(logging.WARNING, logger=route_generator.logger.name):
        assert (result := await _no_distance(generator, [], DESTINATION)).candidates == []

    assert result.no_candidates_reason == (
        "指定した目的地までの経路が見つかりませんでした。地点や「道路」の設定を変えてお試しください。")
    assert _warned(caplog)


async def test_a_destination_on_the_origin_without_a_distance_or_waypoints_is_refused_as_nothing_to_generate(caplog):
    """出発地のすぐ隣で折り返すだけの経路を出さない。目的地を置かない同じ要求（要求の検証が断る）と同じ文で断る。"""
    generator = RouteGenerator(FakeEngine(via=[_route("a", bearing=None)], routes={"a": _candidate("a")}, closes=True))

    with caplog.at_level(logging.WARNING, logger=route_generator.logger.name):
        assert (result := await _no_distance(generator, [], DESTINATION)).candidates == []

    assert result.no_candidates_reason == "距離か、経由地・目的地を指定してください。"
    assert _warned(caplog)


# ---- 区間の乗り換え ----


async def test_spliced_route_is_labelled_as_one_combined_route():
    result = (await ENTRANCES["spliced"](RouteGenerator(FakeEngine(routes={"e1": _candidate("e1")})))).candidates

    assert _identities(result) == [("spliced-00", "spliced", "組み合わせたルート")]


async def test_spliced_route_that_does_not_connect_says_so_without_internal_ids(caplog):
    generator = RouteGenerator(FakeEngine(build_error=RoutingError("edge_id=osm-123 がつながっていない")))

    with caplog.at_level(logging.WARNING, logger=route_generator.logger.name):
        assert (result := await generator.generate_spliced_route(ORIGIN, FixedPoints(waypoints=[], destination=DESTINATION), ("osm-123",), START)).candidates == []

    assert result.no_candidates_reason == (
        "組み合わせた経路がつながっていないか、今の条件で通らない道を含むため評価できませんでした。区間の選び直しか、ルートの再生成をお試しください。")
    # 原因（内部の識別子を含む）はログにだけ残す
    assert any("osm-123" in r.getMessage() for r in caplog.records)

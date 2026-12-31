"""`api/routers/routes.py`——ルート生成のHTTPの入口。

確かめるのは、HTTPから見える振る舞いだけ: 要求の検証（422）、ジョブの投稿と取得（202・404。終わるまで待つ取得を含む）、生成の種類
（周回・目的地・経由地・ルート編集。距離と置いた点の組み合わせ）の振り分け、実際に使った条件のエコー、候補0件の理由、失敗の伝え方、
同時実行の待ちとレート制限（429）。押した点を道でつなぐ口（`/api/routes/road-line`）の、その場の応答・断り・レート制限。

裏の生成は本物の`RouteGenerator`とエンジンを、小さな格子の道路網（`tests/route_world.py`）の上で通す。
差し替えるのはプロセス境界だけ——天気の予報ファイル（生成の開き方の注入の口`get_route_generation_setup_opener`）・
道路網の置き場・レート制限の記録。

ここで見ないもの:
- 経路の中身（周回が閉じる・一方通行・重みの効き等） → `test_route_generation_behavior.py`。ここではつまみと倍率が費用の式まで
  届くことだけを、避ける道を通るかで見る
- 候補の並べ方・理由の文面 → `test_route_generator.py`
- レート制限の数え方そのもの → `test_rate_limiter.py`
- 項目ごとの値の範囲（距離・件数等の`Field`の制約）→ 型の宣言が持つ
- 本物の開き方（`api/dependencies.py`がDBのセッションと天気を開いて渡すだけの結線。判断を持たない）
"""

import asyncio
import logging
import re
import threading
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path

import httpx
import pytest
import pytest_asyncio

from app.api import dependencies
from app.services.generation_slots import SEARCH_CUT, GenerationSlots, SearchCut, run_step
from app.config import settings
from app.domain.cost_axes import EFFORT_AXES
from app.domain.errors import GENERATION_BUSY_MESSAGE, GENERATION_CANCELLED_MESSAGE, SEQUEL_EXPIRED_MESSAGE, GenerationMemoryError
from app.domain.no_route_reasons import SEARCH_AREA_TOO_LARGE_REASON
from app.domain.graph import node_key, parse_edge_id
from app.domain.road_network import RoadNetwork
from app.domain.road_classes import AvoidanceClassification
from app.domain.map_marks import MAX_MAP_MARKS, MAX_RIDE_BAND_POINTS
from app.domain.route import MAX_WAYPOINTS
from app.domain.route_request import ASSUMED_SPEED_KMH, DEFAULT_MAX_ROUTES
from app.infrastructure import rate_limiter, road_network_store
from app.infrastructure import job_registry
from app.infrastructure.job_registry import JOB_WAIT_MAX_SECONDS
from app.main import app
from app.services.graph_service import GraphService, SearchMemory
from app.services.route_generation_job import run_route_generation_job
from app.services.route_generation_setup import assemble_route_generation_setup
from tests.road_class_fixture import classification, fact_is, map_layer, replaced_road_classes, road_classes
from tests.cost_axes_fixture import BAD_AXIS, cost_axes, cost_axes_declared
from tests.route_world import (
    BAD_MATERIAL,
    CENTER,
    HIGHWAY,
    NODE_OF,
    NORTH_EAST,
    NORTH_ROAD,
    SOUTH_EAST,
    SOUTH_ROAD,
    SOUTH_WEST,
    Weather,
    at,
    grid_network,
    lattice_ways,
    node_point,
    road_network,
    serve_road_network,
    town_coordinates,
    town_node,
)

#: ASGIの代役がHTTPの相手として名乗る番地（レート制限の鍵になる）。
CLIENT_HOST = "127.0.0.1"
BEYOND_REACH = {"latitude": 37.0, "longitude": 139.8}  # 格子から100km超
JAPANESE = re.compile(r"[぀-ヿ一-鿿]")  # かな・漢字
#: 天気の代役が段で待つ上限（秒）。
GATE_SECONDS = 60
#: 画面がいつも送る欄（値は画面の既定）。
ALWAYS_SENT = {
    "road_avoidance": {},
    "max_routes": DEFAULT_MAX_ROUTES,
    "assumed_speed_kmh": ASSUMED_SPEED_KMH,
    "start_time": "2026-09-22T08:00:00+09:00",
}


def _point(osm_node_id):
    coordinates = at(osm_node_id)
    return {"latitude": coordinates.latitude, "longitude": coordinates.longitude}


#: 地図に描いた走りたい帯（格子の真ん中から北東へ、幅100m）。
RIDE_BAND = {"kind": "ride_band", "path": [_point(CENTER), _point(NORTH_EAST)], "width_m": 100.0}


#: 経由地にした道（押した点2つと、その間に見せた線）。
DRAWN_ROAD = {"points": [_point(CENTER), _point(NORTH_EAST)], "line": [_point(CENTER), _point(NORTH_EAST)]}


class World:
    """道路網の置き場と天気の代役。`serve`で置いた道路網（Noneなら置き場が空）が次の生成から効く。"""

    def __init__(self, root: Path):
        self._root = root
        self.weather = Weather()

    async def serve(self, network: RoadNetwork | None) -> None:
        await serve_road_network(self._root, network)


class GatedWeather(Weather):
    """開くまで生成を天気の読み込みの段（スレッド）で止めておく天気の代役（同時実行の上限と、やめた生成が段の終わりまで枠を
    返さないことを観るため）。段に入ると`reached`が立つ。"""

    def __init__(self):
        super().__init__()
        self.reached = threading.Event()
        self.gate = threading.Event()

    def get_weather_forecast_lattice(self, bbox):
        self.reached.set()
        # 開かないまま落ちたテストでも、イベントループの後片付けがスレッドを待ち続けない。
        self.gate.wait(GATE_SECONDS)
        return super().get_weather_forecast_lattice(bbox)


@pytest_asyncio.fixture
async def world(override_dependency, road_network_root):
    """格子の道路網と天気の代役。"""
    world = World(road_network_root)
    await world.serve(grid_network())

    @asynccontextmanager
    async def open_setup(requested, network):
        yield assemble_route_generation_setup(GraphService(SearchMemory(), network), world.weather, requested)

    override_dependency(dependencies.get_route_generation_setup_opener, lambda: open_setup)
    # 枠を待つ生成はテストごとのイベントループに結び付くので、持ち主をテストごとに作り直す。
    slots = GenerationSlots(settings.generate_max_concurrent, settings.generate_max_queued)
    override_dependency(dependencies.get_generation_slots, lambda: slots)
    yield world


@pytest.fixture
def bad_axis():
    """体力の軸と、避けたい材料の道（1kmあたり重さ10）を重く見る道のストレスの軸`BAD_AXIS`1本。"""
    with cost_axes_declared(cost_axes(BAD_MATERIAL, 10.0)):
        yield


@pytest.fixture
async def client(world):
    """`world`の上で動くアプリへのHTTPの口。"""
    transport = httpx.ASGITransport(app=app, client=(CLIENT_HOST, 50000))
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        yield client


async def _post(client, **body):
    return await client.post("/api/routes/generate", json={**_point(CENTER), "destination": _point(NORTH_EAST), **ALWAYS_SENT, **body})


async def _post_as(rider, **body):
    """接続元を利用者ごとに分けて投稿する（同時に作る人数を、1人あたりの回数の制限に当てずに作る）。"""
    transport = httpx.ASGITransport(app=app, client=(f"10.0.0.{rider}", 50000))
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as rider_client:
        return await _post(rider_client, **body)


async def _wait(client, job_id):
    # 回数でなく時刻で切る（遅い機械では、問い合わせ1回の重さで回数の上限が先に尽きる）。テストの時計は止まっているので、
    # 実時間で進むイベントループの時計で切る。
    try:
        async with asyncio.timeout(30):
            while True:
                status = (await client.get(f"/api/routes/generate/{job_id}")).json()
                if status["status"] in ("done", "failed"):
                    return status
                await asyncio.sleep(0.01)
    except TimeoutError:
        raise AssertionError("ジョブが終わらない") from None


async def _generate(client, **body):
    response = await _post(client, **body)
    assert response.status_code == 202, response.text
    return await _wait(client, response.json()["job_id"])


def _ends(route):
    return route["node_ids"][0], route["node_ids"][-1]


# --- 生成の種類 ---


async def test_the_candidates_carry_the_revision_of_the_road_network_they_were_searched_on(client, world):
    """候補には、生成が切り出した道路網の世代が付く（区間の鍵がどの版の道路網のものかを、後から照らすときに分ける）。"""
    await world.serve(grid_network())

    routes = (await _generate(client))["result"]["routes"]

    assert {route["network_revision"] for route in routes} == {road_network_store.current().revision}


@pytest.mark.parametrize(
    ("ending", "end"),
    [
        pytest.param({"destination": _point(NORTH_EAST)}, NORTH_EAST, id="目的地ルートは目的地で終わる"),
        pytest.param({"waypoints": [_point(NORTH_EAST)]}, SOUTH_WEST, id="経由地ルートは出発地へ戻る"),
    ],
)
async def test_a_route_with_a_destination_or_waypoints_ends_where_it_should(
    client, ending, end,
):
    result = (await _generate(client, **_point(SOUTH_WEST), **{"destination": None, **ending}, max_routes=2))["result"]

    assert result["routes"]
    assert result["conditions"]["max_routes"] == 2
    assert result["conditions"]["distance_km"] is None
    assert all(_ends(route) == (node_key(SOUTH_WEST), node_key(end)) for route in result["routes"])


def _restore(edge_ids: list[str], base_edge_ids: list[str]) -> dict:
    return {"edge_ids": edge_ids, "base_edge_ids": base_edge_ids, "change": {"kind": "restore", "index": 0}}


async def test_an_edited_route_lists_no_waypoints_when_it_misses_one_in_order(client):
    """置いた順に通らない経由地が1つでもあれば、どれも返さない——通った分だけを並べると、道のりのグラフの印が何番目の経由地かがずれる。"""
    body = {**_point(SOUTH_WEST), "destination": _point(NORTH_EAST), "distance_km": None}
    waypoints = [_point(NODE_OF[2, 1]), _point(NODE_OF[1, 0])]

    (edited,) = (await _generate(client, **body, waypoints=waypoints, edit=_restore(SOUTH_ROAD, NORTH_ROAD)))["result"]["routes"]

    assert edited["edge_ids"] == NORTH_ROAD
    assert edited["waypoint_distances_km"] == []


def _keep(edge_ids: list[str]) -> dict:
    return {"edge_ids": edge_ids, "base_edge_ids": edge_ids, "change": {"kind": "keep"}}


async def test_a_ridden_route_comes_back_on_the_same_roads(client):
    """前に走ったルートの道の並びを送ると、一番軽い道でなくても同じ道のまま評価し、編集でない1本として返す。種類は、出発地へ戻るかで決まる。"""
    loop = (await _generate(client, **_point(SOUTH_WEST), destination=None, waypoints=[_point(NORTH_EAST)]))["result"]["routes"][0]
    there = {"destination": _point(NORTH_EAST), "distance_km": None}

    for roads, ending, kind in ((SOUTH_ROAD, there, "destination"), (NORTH_ROAD, there, "destination"), (loop["edge_ids"], {"destination": None}, "loop")):
        (route,) = (await _generate(client, **_point(SOUTH_WEST), **ending, edit=_keep(roads)))["result"]["routes"]

        assert (route["edge_ids"], route["kind"], route["edit"]) == (roads, kind, None)


async def test_an_edit_ignores_the_distance_it_is_sent_with(client, world):
    """編集の要求に目標距離が付いていても、断らずに無視し、付けないときと同じ答え（並べた値は費用の合計）を返す——古い画面と道具は
    目標距離を付けて送る。"""
    town = _town()
    await world.serve(town)
    origin = node_point(town, town_node(1, 1))
    body = {"latitude": origin.latitude, "longitude": origin.longitude, "destination": None}
    (route, *_) = (await _generate(client, **body, distance_km=2.0, max_routes=3))["result"]["routes"]

    sent = (await _generate(client, **body, distance_km=2.0, edit=_keep(route["edge_ids"])))["result"]["routes"]
    alone = (await _generate(client, **body, distance_km=None, edit=_keep(route["edge_ids"])))["result"]["routes"]

    assert sent == alone
    assert alone[0]["order"] == {"per_km": False, "seconds": alone[0]["cost_seconds"]}


@pytest.mark.parametrize("edit", [_restore(["way-999-seg0-fwd"], ["way-999-seg0-fwd"]), _keep(["way-999-seg0-fwd"])])
async def test_a_route_with_a_road_the_network_does_not_have_says_why(client, edit):
    """道路網に無い区間（古い候補の区間等）は利用者の側の事情なので、ジョブは終わり、0本と理由を返す。"""
    body = {**_point(SOUTH_WEST), "destination": _point(NORTH_EAST), "distance_km": None}

    status = await _generate(client, **body, edit=edit)

    assert status["status"] == "done"
    assert status["result"]["routes"] == []
    assert JAPANESE.search(status["result"]["no_candidates_reason"])


# --- 条件のエコー ---


async def test_the_defaults_that_were_applied_are_echoed(client):
    """画面が見る値と探索が使った値を分けない。省略した項目も、実際に使った値で返す。"""
    conditions = (await _generate(client))["result"]["conditions"]

    assert conditions["cost_preference"] == {
        "strength": 1.0, "multipliers": dict.fromkeys(EFFORT_AXES, 1.0), "disabled_axes": []}
    assert conditions["waypoints"] is None and conditions["distance_km"] is None
    assert conditions["corrected_destination"] is None


async def test_the_overrides_that_were_sent_are_echoed(client, bad_axis):
    """保存したレスポンスの条件をそのまま送り直せば、同じ条件で生成し直せる。書いていない軸の倍率は標準で、無効にした軸は
    倍率でなく無効の側に返る。地図に描いた印は送ったまま返る。"""
    definitions = road_classes(
        {"kind": classification({"local": [fact_is(HIGHWAY, "residential")]})},
        map_layers={"kind": map_layer()},
        avoidance_classifications={"kind": AvoidanceClassification(overrides={})},
    )
    with replaced_road_classes(definitions):
        conditions = (await _generate(
            client, cost_preference={"strength": 2.0, "multipliers": {BAD_AXIS: 0.5}, "disabled_axes": ["headwind"]},
            road_avoidance={"kind.local": "avoid"}, assumed_speed_kmh=25.0, map_marks=[RIDE_BAND],
        ))["result"]["conditions"]

    assert conditions["cost_preference"] == {
        "strength": 2.0, "multipliers": {**{axis_id: 1.0 for axis_id in EFFORT_AXES if axis_id != "headwind"}, BAD_AXIS: 0.5},
        "disabled_axes": ["headwind"]}
    assert conditions["road_avoidance"] == {"kind.local": "avoid"}
    assert conditions["assumed_speed_kmh"] == 25.0
    assert conditions["map_marks"] == [RIDE_BAND]


# --- つまみと倍率 ---


@pytest.mark.parametrize(("cost_preference", "avoided"), [
    pytest.param({}, True, id="標準では避ける"),
    pytest.param({"disabled_axes": [BAD_AXIS]}, False, id="無効の軸は数えない"),
    pytest.param({"strength": 0.0}, False, id="つまみ0は所要時間だけで選ぶ"),
])
async def test_the_strength_and_the_multipliers_weigh_the_cost_of_the_roads(client, world, bad_axis, cost_preference,
                                                                            avoided):
    """南の道（南西→南東の最短2km）だけが避けたい材料を持つ。代償を数えるなら北へ回る道（4km）を選び、数えなければ南の道を選ぶ。
    見るのは一番軽い1本（先頭）。"""
    bad = {100, 101}
    await world.serve(grid_network(bad_ways=bad))

    routes = (await _generate(
        client, destination=_point(SOUTH_EAST), distance_km=None, max_routes=1, cost_preference=cost_preference,
    ))["result"]["routes"]

    assert (not {parse_edge_id(edge_id)[0] for edge_id in routes[0]["edge_ids"]} & bad) == avoided


async def test_a_disabled_axis_appears_nowhere_in_the_routes(client, world, bad_axis):
    """無効にした軸（道のストレスの軸と停止）は、候補の内訳・区間の内訳と1kmあたりのどこにも出ない。停止を無効にすると、
    曲がる所の漕ぎ出しも数えないので、内訳の和は費用に合ったまま。"""
    await world.serve(grid_network(bad_ways={100, 101}, stop_density_of={101: 3.0}))
    disabled = {BAD_AXIS, "stopping"}

    routes = (await _generate(
        client, destination=_point(NORTH_EAST), distance_km=None, max_routes=2,
        cost_preference={"disabled_axes": sorted(disabled)},
    ))["result"]["routes"]

    assert routes
    for route in routes:
        shown = set(route["penalty"]["axis_seconds"])
        for segment in route["segments"]:
            shown |= {*segment["penalty"]["axis_seconds"], *(segment["lens_seconds_per_km"] or {})}
        assert not shown & disabled
        assert set(route["penalty"]["axis_seconds"]) == set(EFFORT_AXES) - disabled
        assert route["estimated_duration_seconds"] + route["penalty"]["total_seconds"] == pytest.approx(
            route["cost_seconds"], abs=0.5)


@pytest.mark.parametrize(("sent", "applied"), [
    ("2026-09-22T08:00:00", "2026-09-22T08:00:00+09:00"),          # 時差の無い値は日本時間
    ("2026-09-21T23:00:00+00:00", "2026-09-22T08:00:00+09:00"),    # 時差のある値は日本時間へ直す
])
async def test_the_departure_time_is_read_in_japan_time(client, sent, applied):
    conditions = (await _generate(client, start_time=sent))["result"]["conditions"]

    assert datetime.fromisoformat(conditions["start_time"]) == datetime.fromisoformat(applied)
    assert conditions["start_time"].endswith("+09:00")


async def test_a_destination_moved_to_the_nearest_reachable_road_is_echoed(client, world):
    await world.serve(grid_network(island=True))

    conditions = (await _generate(
        client, **_point(SOUTH_WEST), destination=_point(91), distance_km=None,
    ))["result"]["conditions"]

    assert conditions["corrected_destination"] == _point(NORTH_EAST)
    assert conditions["destination"] == _point(91)


async def test_an_edited_route_to_a_destination_moved_to_the_nearest_reachable_road_echoes_the_move(client, world):
    """編集したルートでも寄せ直した終点を返す——返さないと、画面の目的地のピンが経路の終わりから離れたままになる。"""
    await world.serve(grid_network(island=True))

    conditions = (await _generate(
        client, **_point(SOUTH_WEST), destination=_point(91), distance_km=None, edit=_restore(SOUTH_ROAD, NORTH_ROAD),
    ))["result"]["conditions"]

    assert conditions["corrected_destination"] == _point(NORTH_EAST)


# --- 要求の検証 ---


@pytest.mark.parametrize("cost_preference", [
    pytest.param({"multipliers": {"unknown": 1.0}}, id="知らない軸の倍率"),
    pytest.param({"disabled_axes": ["unknown"]}, id="知らない軸の無効"),
    pytest.param({"multipliers": {BAD_AXIS: 1.0}, "disabled_axes": [BAD_AXIS]}, id="無効と倍率の両方に書いた軸"),
])
async def test_a_preference_naming_an_unknown_or_an_ambiguous_axis_is_refused_before_any_job(client, bad_axis,
                                                                                            cost_preference):
    response = await _post(client, cost_preference=cost_preference)

    assert response.status_code == 422


@pytest.mark.parametrize("body", [
    {"destination": None},                                           # 出発地だけで、距離も経由地・目的地も無い
    {"waypoints": [_point(CENTER)] * (MAX_WAYPOINTS + 1)},
    {"waypoints": [_point(CENTER)] * MAX_WAYPOINTS + [DRAWN_ROAD]},  # 点と道を合わせて上限を超える
    {"waypoints": [DRAWN_ROAD], "edit": _keep(SOUTH_ROAD)},
    {"destination": BEYOND_REACH},
    {"edit": {**_keep(SOUTH_ROAD), "change": {"kind": "section", "start_km": 0, "stop_km": 1, "waypoints": [BEYOND_REACH], "bands": []}}},
    {"map_marks": [RIDE_BAND] * (MAX_MAP_MARKS + 1)},
    {"map_marks": [{**RIDE_BAND, "path": [_point(CENTER)] * (MAX_RIDE_BAND_POINTS + 1)}]},
])
async def test_a_request_the_screen_can_send_is_refused_in_words_the_rider_reads(client, body):
    """画面は誤りの文をそのまま結果欄へ出す。前置き（「Value error, 」）の付かない日本語の文だけが返る。"""
    response = await _post(client, **body)

    messages = [error["msg"] for error in response.json()["detail"]]
    assert response.status_code == 422
    assert messages and all(JAPANESE.search(m) and not m.startswith("Value error") for m in messages)


# --- ジョブ ---


async def test_a_job_that_is_not_known_is_404(client):
    assert (await client.get("/api/routes/generate/no-such-job")).status_code == 404


async def test_a_poll_that_may_wait_returns_when_the_job_finishes_or_at_the_limit(client, world, monkeypatch):
    """待つ上限を渡した問い合わせは、終わればその場で結果を返し、上限までに終わらなければ待ちの応答を返す
    （画面は固定の間隔で聞き直さずに済む）。"""
    world.weather = GatedWeather()
    job_id = (await _post(client)).json()["job_id"]
    url = f"/api/routes/generate/{job_id}"

    assert (await client.get(url, params={"wait_seconds": 1})).json() == {"status": "running", "showable_routes": None}

    # 上限を無くす。終わった合図で起きなければ、問い合わせは返らない。
    wait = job_registry.wait_until_changed
    monkeypatch.setattr(job_registry, "wait_until_changed", lambda some, showable, _: wait(some, showable, None))
    poll = asyncio.create_task(client.get(url, params={"wait_seconds": JOB_WAIT_MAX_SECONDS}))
    await asyncio.sleep(0.1)
    assert not poll.done()
    world.weather.gate.set()
    assert (await poll).json()["status"] == "done"


async def test_a_waiting_poll_returns_at_once_when_the_number_of_routes_it_can_show_changes(client, world):
    """見せられる本数を知らせた問い合わせは、それが変わるまで待つ（画面は、見せられるようになった時に押せる形へ変える）。"""
    world.weather = GatedWeather()
    job_id = (await _post(client)).json()["job_id"]
    url = f"/api/routes/generate/{job_id}"
    await asyncio.to_thread(world.weather.reached.wait, GATE_SECONDS)

    poll = asyncio.create_task(client.get(url, params={"wait_seconds": JOB_WAIT_MAX_SECONDS}))
    await asyncio.sleep(0.1)
    assert not poll.done()
    job_registry.set_showable(job_id, 3)
    assert (await poll).json() == {"status": "running", "showable_routes": 3}
    poll = asyncio.create_task(client.get(url, params={"wait_seconds": JOB_WAIT_MAX_SECONDS, "showable_routes": 3}))
    await asyncio.sleep(0.1)
    assert not poll.done()

    world.weather.gate.set()
    assert (await poll).json()["status"] == "done"


async def test_a_job_is_cut_short_only_after_it_has_routes_to_show():
    slots, cut = GenerationSlots(1, 0), SearchCut()
    release = asyncio.Event()
    slots.start("job", cut, release.wait)

    with cut.listened() as stopped:
        slots.finish("job")
        assert not stopped()
        cut.showable(2)
        slots.finish("job")
        assert stopped()
    release.set()


async def test_a_generation_that_used_up_its_memory_says_how_to_make_it_smaller(client, override_dependency):
    async def run_out(call):
        raise GenerationMemoryError

    override_dependency(dependencies.get_generation_runner, lambda: run_out)

    assert await _generate(client) == {"status": "failed", "error": SEARCH_AREA_TOO_LARGE_REASON, "sequel_lost": False}


async def test_a_search_that_runs_too_long_is_cut_short_and_returns_what_it_found(monkeypatch):
    """1件が枠をふさぎ続けると、待っている人が作れない。"""
    monkeypatch.setattr(settings, "generate_search_seconds", 0.1)
    job_id, cut, found = job_registry.create_job(), SearchCut(), object()

    async def generate():
        with SEARCH_CUT.get().listened() as stopped:
            while not stopped():
                await asyncio.sleep(0.01)
        return found

    await run_route_generation_job(job_id, GenerationSlots(1, 0), cut, "rider", lambda exc: None, generate)

    assert job_registry.get_job(job_id).result is found


def _town() -> RoadNetwork:
    """1辺2kmの街の格子（2kmの周回を、続けて何度か探せるだけの道があり、尽きるまで探しても数秒で終わる）。"""
    return road_network(lattice_ways(9), town_coordinates(2))


async def _loops(client, town):
    origin = node_point(town, town_node(1, 1))
    body = {"latitude": origin.latitude, "longitude": origin.longitude, **ALWAYS_SENT, "distance_km": 2.0, "max_routes": 3}
    return (await client.post("/api/routes/generate", json=body)).json()["job_id"]


async def test_a_search_continues_with_new_routes_until_none_are_left(client, world, monotonic_clock):
    """新しいルートは前に出したルートを繰り返さず、idも前の応答と重ならない（画面は前の候補の後ろへ足す）。軽くなったルートは前と同じidで、
    前より軽い。続きの印は、画面にあるルートのidで返す。
    探し尽くしたら、続けて探せないと答え、それ以上は頼めない。続きも生成の回数の制限に数えるので、頼む前に窓を進める。"""
    town = _town()
    await world.serve(town)
    job_id, answers = await _loops(client, town), []
    while not answers or answers[-1]["has_more"]:
        assert len(answers) < 50, "続きが尽きない"
        if answers:
            monotonic_clock.advance(rate_limiter.WINDOW_SECONDS)
            response = await client.post(f"/api/routes/generate/{job_id}/more")
            assert response.status_code == 202, response.text
            job_id = response.json()["job_id"]
        answers.append((await _wait(client, job_id))["result"])

    screen: dict[str, dict] = {}
    for answer in answers:
        for route in answer["renewed"]:
            # 応答の値は丸めてある。
            assert route["order"]["seconds"] <= screen[route["id"]]["order"]["seconds"]
        screen |= {route["id"]: route for route in [*answer["renewed"], *answer["routes"]]}
        assert set(answer["best"].values()) <= set(screen)
    assert answers[0]["renewed"] == [] and answers[0]["best"] == {}
    routes = [route for answer in answers for route in answer["routes"]]
    assert len(answers) > 2 and answers[0]["routes"]
    assert len({route["id"] for route in routes}) == len(routes)
    assert len({frozenset(route["node_ids"]) for route in routes}) == len(routes)
    assert not any(route[mark] for answer in answers[1:] for route in answer["routes"] for mark in ("is_lightest", "is_closest"))
    monotonic_clock.advance(rate_limiter.WINDOW_SECONDS)
    response = await client.post(f"/api/routes/generate/{job_id}/more")
    assert (response.status_code, response.json()["detail"]) == (410, SEQUEL_EXPIRED_MESSAGE)


async def test_a_route_to_a_destination_without_a_distance_cannot_be_continued(client):
    """距離の指定が無ければ、一番良いルートを出しきっている。"""
    response = await _post(client, distance_km=None)
    result = (await _wait(client, response.json()["job_id"]))["result"]

    assert not result["has_more"]
    assert (await client.post(f"/api/routes/generate/{response.json()['job_id']}/more")).status_code == 410


async def test_a_search_cannot_be_continued_on_a_road_network_other_than_the_one_it_began_on(client, world, monotonic_clock):
    """続きは、前に作った表の残りから探す。道路網が新しくなっていたら、前の表は使えず、その生成からはもう続けられない（画面は
    「＋ 追加」を押せなくする）。"""
    await world.serve(_town())
    job_id = await _loops(client, _town())
    assert (await _wait(client, job_id))["result"]["has_more"]
    await world.serve(_town())

    more = (await client.post(f"/api/routes/generate/{job_id}/more")).json()["job_id"]

    assert await _wait(client, more) == {"status": "failed", "error": SEQUEL_EXPIRED_MESSAGE, "sequel_lost": True}
    monotonic_clock.advance(rate_limiter.WINDOW_SECONDS)
    assert (await client.post(f"/api/routes/generate/{job_id}/more")).status_code == 410


async def test_continuing_the_same_search_twice_never_returns_the_same_route_ids_twice(client, world, monotonic_clock):
    """同じ生成に続きを重ねて頼むと、前の続きは取り消す。同じ材料から続けた結果が2つ届くと、idが重なって画面の候補が入れ替わる。
    続きが終えたあとに元の生成へ頼んでも、続きが引き取った材料から続ける（続きの結果を受け取らずにやめた画面も、続けて探せる）。"""
    town = _town()
    await world.serve(town)
    job_id = await _loops(client, town)
    routes = (await _wait(client, job_id))["result"]["routes"]

    world.weather = GatedWeather()
    continued = []
    for _ in range(2):
        monotonic_clock.advance(rate_limiter.WINDOW_SECONDS)
        continued.append((await client.post(f"/api/routes/generate/{job_id}/more")).json()["job_id"])
    world.weather.gate.set()
    answers = [await _wait(client, more) for more in continued]
    monotonic_clock.advance(rate_limiter.WINDOW_SECONDS)
    answers.append(await _wait(client, (await client.post(f"/api/routes/generate/{job_id}/more")).json()["job_id"]))

    assert answers[0] == {"status": "failed", "error": GENERATION_CANCELLED_MESSAGE, "sequel_lost": False}
    for answer in answers[1:]:
        assert answer["result"]["routes"]
        routes += answer["result"]["routes"]
    assert len({route["id"] for route in routes}) == len(routes)


async def test_an_unknown_job_cannot_be_continued(client):
    """保持する時間を過ぎたジョブは、知らないジョブになる（`test_job_registry.py`）。"""
    response = await client.post("/api/routes/generate/no-such-job/more")

    assert (response.status_code, response.json()["detail"]) == (410, SEQUEL_EXPIRED_MESSAGE)


async def test_asking_an_unknown_job_to_finish_is_not_refused(client):
    assert (await client.post("/api/routes/generate/unknown/finish")).status_code == 204


async def test_a_failed_job_says_so_without_leaking_its_internals(client, world, caplog):
    """例外の中身（接続先・SQL）は利用者へ返さず、ログには種類と呼び出しの段を残す。失敗しても同時実行の枠は返る（上限より多く続けて投げても受け付ける）。"""
    await world.serve(None)

    statuses = [await _generate(client) for _ in range(settings.generate_max_concurrent + 1)]

    assert {s["status"] for s in statuses} == {"failed"}
    assert all("置き場" not in s["error"] and s["error"] for s in statuses)
    traced = [r for r in caplog.records if r.name == "ridecompass.route_generation_job" and r.levelno == logging.ERROR]
    assert len(traced) == len(statuses)
    assert traced and all('File "' in r.getMessage() for r in traced)


async def test_jobs_beyond_the_concurrency_limit_wait_their_turn_and_beyond_the_queue_are_refused(client, world):
    """同時実行の上限を越えた投稿も受け付け、待ちのまま枠の空きを待たせて作る。待てる数も越えた投稿は429で断る
    （連打やブラウザのリトライで待ち行列を伸ばさない）。枠が空けばまた受け付ける。"""
    world.weather = GatedWeather()
    riders = settings.generate_max_concurrent + settings.generate_max_queued
    accepted = [await _post_as(rider) for rider in range(riders)]

    refused = await _post_as(riders)
    last = accepted[-1].json()["job_id"]
    assert (await client.get(f"/api/routes/generate/{last}")).json()["status"] == "queued"

    world.weather.gate.set()
    for response in accepted:
        assert response.status_code == 202
        assert (await _wait(client, response.json()["job_id"]))["status"] == "done"
    assert refused.status_code == 429
    assert (await _generate(client))["status"] == "done"


async def test_a_job_that_cannot_get_a_slot_in_time_fails_as_busy(client, world, monkeypatch):
    """待てる時間のうちに枠が空かなければ、混み合いの文で失敗にする（作れない利用者を待たせ続けない）。"""
    monkeypatch.setattr(settings, "generate_queue_wait_seconds", 0.1)
    world.weather = GatedWeather()
    running = [await _post(client) for _ in range(settings.generate_max_concurrent)]

    waiting = await _post(client)

    assert await _wait(client, waiting.json()["job_id"]) == {"status": "failed", "error": GENERATION_BUSY_MESSAGE, "sequel_lost": False}
    world.weather.gate.set()
    for response in running:
        assert (await _wait(client, response.json()["job_id"]))["status"] == "done"


async def test_a_cancelled_job_leaves_the_queue_at_once_and_a_running_one_gives_back_its_slot(
    client, world, override_dependency,
):
    """やめた生成は、待ちに並んでいればその場で抜け（待てる数が空く）、作っている途中なら走っている段（スレッド）が終わってから
    止まって枠を返す（枠が1つでも、待っていた生成が走り出す）。やめたことは失敗の文として残り、終わった・知らないジョブを
    やめても断らない。"""
    slots = GenerationSlots(1, 1)
    override_dependency(dependencies.get_generation_slots, lambda: slots)
    world.weather = GatedWeather()
    running, waiting = [(await _post_as(rider)).json()["job_id"] for rider in range(2)]
    cancelled = {"status": "failed", "error": GENERATION_CANCELLED_MESSAGE, "sequel_lost": False}

    assert (await client.delete(f"/api/routes/generate/{waiting}")).status_code == 204
    assert await _wait(client, waiting) == cancelled
    after = (await _post_as(2)).json()["job_id"]
    assert await asyncio.to_thread(world.weather.reached.wait, GATE_SECONDS)
    assert (await client.delete(f"/api/routes/generate/{running}")).status_code == 204
    await asyncio.sleep(0.1)
    assert (await client.get(f"/api/routes/generate/{after}")).json()["status"] == "queued"

    world.weather.gate.set()
    assert await _wait(client, running) == cancelled
    assert (await _wait(client, after))["status"] == "done"
    assert (await client.delete(f"/api/routes/generate/{running}")).status_code == 204
    assert (await client.delete("/api/routes/generate/unknown")).status_code == 204


async def test_a_cancelled_job_stops_only_after_the_step_running_in_a_thread_ends():
    """段の計算はスレッドで走るので途中では止められない。取り消しは段が終わってから効き、それまで枠を返さない。"""
    started, release = threading.Event(), threading.Event()

    def step():
        started.set()
        release.wait(5)
        return "end"

    job = asyncio.create_task(run_step(step))
    await asyncio.to_thread(started.wait, 5)
    for _ in range(2):  # 重ねて取り消されても待ち続ける
        job.cancel()
        await asyncio.sleep(0.05)
        assert not job.done()

    release.set()
    with pytest.raises(asyncio.CancelledError):
        await job


async def test_too_many_requests_from_one_client_are_refused(client):
    for _ in range(settings.generate_rate_limit_per_minute - 1):
        rate_limiter.check_rate_limit(f"generate:{CLIENT_HOST}", settings.generate_rate_limit_per_minute)

    assert (await _generate(client))["status"] == "done"
    assert (await _post(client)).status_code == 429


# --- 押した点を道でつなぐ口 ---


async def _post_road_line(client, points, **body):
    return await client.post("/api/routes/road-line", json={
        "points": points, "road_avoidance": {}, "assumed_speed_kmh": ASSUMED_SPEED_KMH,
        "start_time": ALWAYS_SENT["start_time"], **body})


async def test_pressed_points_come_back_at_once_as_a_road_that_can_be_placed_as_a_waypoint(client):
    """押した点をつないだ線は、受け付けて問い合わせる形でなくその場で返り、そのまま経由地の道として生成に送れる。"""
    response = await _post_road_line(client, [_point(SOUTH_WEST), _point(NORTH_EAST)])

    assert response.status_code == 200, response.text
    line = response.json()
    assert line["length_km"] > 0
    route = (await _generate(client, waypoints=[{"points": line["points"], "line": line["line"]}]))["result"]["routes"][0]
    assert route["road_joins"] == [0]


async def test_points_that_cannot_be_joined_by_roads_are_refused_in_words_the_rider_reads(client):
    response = await _post_road_line(client, [BEYOND_REACH, {**BEYOND_REACH, "latitude": 37.01}])

    assert response.status_code == 422
    assert JAPANESE.search(response.json()["detail"])


async def test_points_off_the_roads_inside_the_network_are_moved_onto_the_roads_and_joined(client):
    """道から遠い所を押しても、探す範囲を広げて近くの道へ寄せる（範囲の足りなさで例外に終わらない）。"""
    middle = {key: (_point(CENTER)[key] + _point(NORTH_EAST)[key]) / 2 for key in ("latitude", "longitude")}  # ます目の真ん中

    response = await _post_road_line(client, [middle, {**middle, "longitude": middle["longitude"] + 0.0001}])

    assert response.status_code == 200, response.text


@pytest.mark.parametrize("body", [
    {"points": [_point(CENTER), BEYOND_REACH]},
    {"points": [_point(CENTER), _point(NORTH_EAST)], "drawn": [{"line": [_point(CENTER), BEYOND_REACH], "half_m": 50.0}]},
])
async def test_points_and_lines_too_far_to_join_are_refused_in_words_the_rider_reads(client, body):
    response = await _post_road_line(client, **body)

    assert response.status_code == 422
    assert all(JAPANESE.search(error["msg"]) and not error["msg"].startswith("Value error") for error in response.json()["detail"])


async def test_too_many_road_lines_from_one_client_are_refused(client):
    for _ in range(settings.road_line_rate_limit_per_minute - 1):
        rate_limiter.check_rate_limit(f"road-line:{CLIENT_HOST}", settings.road_line_rate_limit_per_minute)
    points = [_point(SOUTH_WEST), _point(NORTH_EAST)]

    assert (await _post_road_line(client, points)).status_code == 200
    assert (await _post_road_line(client, points)).status_code == 429

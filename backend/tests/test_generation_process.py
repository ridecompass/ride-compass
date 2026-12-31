"""`services/generation_process.py`——生成を1件ずつ別のプロセスで動かす口。

ここで見ないもの:
- 生成そのもの → `test_route_generation_behavior.py`・`test_routes_generate.py`（アプリのプロセスの中で動かす）
- メモリの取り置きの量と断り → `test_graph_service.py`

プロセスは本物を起こす。差し替えるのは、コンテナのメモリ上限のファイル・道路網の置き場・天気の予報（`generation_calls.py`）。
"""

import asyncio
import os
import signal
from datetime import datetime
from functools import partial
from pickle import PicklingError
from types import MappingProxyType

import pytest
import pytest_asyncio

from app.domain.cost_preference import CostPreference
from app.domain.errors import GenerationMemoryError, SearchMemoryBusyError
from app.domain.model_settings import current_model_settings
from app.domain.route_request import DistanceTarget, FixedPoints, RequestedConditions
from app.domain.time_zone import JST
from app.infrastructure import container_memory
from app.infrastructure.msm_client import MsmUnavailableError
from app.infrastructure.process_template import packed, unpacked
from app.services.generation_process import GenerationProcesses, run_here, _portable, _rebuilt
from app.services.generation_slots import SEARCH_CUT, SEARCH_SEQUEL, SearchCut, SearchSequel
from app.services.graph_service import BYTES_PER_EDGE, RESERVED_BYTES, SEARCH_MEMORY, SearchMemory
from app.services.route_generation_job import generate_route_response
from tests import generation_calls
from tests.route_world import lattice_at, LATTICE, serve_road_network

#: テストが生成に回せるメモリ。道路網とJITの読み込みはひな形が済ませるので、小さな町の生成は収まる。
BUDGET_MB = 512

forks = pytest.mark.skipif(not hasattr(os, "fork"), reason="プロセスの枝分かれはLinuxにだけある")


def test_what_both_sides_hold_is_sent_by_name_and_comes_back_as_the_same_object():
    """道の区分が別の実体で届くと、枝が取込範囲全体の区分の列を作り直す（本番で約12秒）。"""
    settings = current_model_settings()

    sent = packed((settings, MappingProxyType({"a": 1})), {"road_classes": settings.road_classes})
    received, mapping = unpacked(sent[8:], {"road_classes": settings.road_classes})

    assert received.road_classes is settings.road_classes
    assert received == settings and mapping == {"a": 1}


def test_a_cut_asked_before_the_relay_starts_reaches_the_other_side():
    told: list[str] = []
    cut = SearchCut()
    cut.ask()

    with cut.relayed(lambda: told.append("切り上げ")):
        assert told == ["切り上げ"]

    cut.ask()
    assert told == ["切り上げ"]


@pytest_asyncio.fixture
async def memory(monkeypatch, tmp_path, road_network_root):
    """メモリの元締め。町の道路網を置き、コンテナの上限は取り置きに`BUDGET_MB`を足した大きさ。"""
    limit = tmp_path / "memory.max"
    limit.write_text(str(RESERVED_BYTES + BUDGET_MB * 2**20))
    monkeypatch.setattr(container_memory, "CGROUP_MEMORY_MAX", limit)
    monkeypatch.setenv(generation_calls.ROOT_VARIABLE, str(road_network_root))
    await serve_road_network(road_network_root, LATTICE)
    return SearchMemory()


@pytest_asyncio.fixture
async def run(memory):
    processes = GenerationProcesses(memory, debug=False, modules=(generation_calls.__name__,))
    yield processes
    processes.close()


@forks
async def test_a_generation_that_runs_out_of_memory_or_dies_ends_alone(run, memory):
    """使い切った1件だけが失敗し、同時に動いているほかの生成と、アプリのプロセスは続く。落ちた生成の取り置きは返る。"""
    whole = BUDGET_MB * 2**20 // BYTES_PER_EDGE

    outcomes = await asyncio.gather(
        run(partial(generation_calls.allocate, BUDGET_MB * 2)), run(partial(generation_calls.allocate, BUDGET_MB // 4)),
        run(partial(generation_calls.die, whole)), return_exceptions=True)

    assert [type(outcomes[0]), outcomes[1], type(outcomes[2])] == [
        GenerationMemoryError, BUDGET_MB // 4 * 2**20, GenerationMemoryError]
    assert await run(partial(generation_calls.reserve, whole)) == whole * BYTES_PER_EDGE

    held = await memory.reserve(whole)
    with pytest.raises(SearchMemoryBusyError) as raised:
        await run(partial(generation_calls.reserve, whole))
    memory.release(held)
    assert raised.value.edges == whole


@forks
async def test_a_cancelled_generation_is_gone_before_its_place_is_given_back(run, tmp_path):
    """計算の途中でもプロセスごと終わる。終わる前に戻ると、次の生成が同じメモリを使い始める。"""
    started = tmp_path / "started"
    running = asyncio.ensure_future(run(partial(generation_calls.compute_forever, started)))
    async with asyncio.timeout(60):
        while not started.exists():
            await asyncio.sleep(0.01)

    running.cancel()
    with pytest.raises(asyncio.CancelledError):
        await running

    async with asyncio.timeout(5):
        while _running(int(started.read_text())):
            await asyncio.sleep(0.01)


def _running(process_id: int) -> bool:
    try:
        os.kill(process_id, 0)
    except ProcessLookupError:
        return False
    return True


@forks
async def test_the_cut_the_count_and_the_sequel_cross_the_process(run):
    counts: list[int] = []
    cut, sequel = SearchCut(counts.append), SearchSequel("前の材料", "前の材料")
    SEARCH_CUT.set(cut)
    SEARCH_SEQUEL.set(sequel)

    searching = asyncio.ensure_future(run(generation_calls.search_until_cut))
    async with asyncio.timeout(60):
        while not cut.ready:
            await asyncio.sleep(0.01)
    assert cut.ask()

    assert await searching == ("切り上げた", "前の材料")
    assert (counts, sequel.left) == ([2], "次の材料")


@pytest.mark.parametrize("error", [SearchMemoryBusyError(7, 3), MsmUnavailableError("予報が無い"), KeyError("a")])
def test_an_error_crosses_the_process_as_the_same_kind_with_the_same_values(error):
    """利用者へ返す文は、例外の種類と持つ値で決まる。"""
    crossed = _rebuilt(*_portable(error))

    assert (type(crossed), str(crossed), vars(crossed)) == (type(error), str(error), vars(error))


@forks
async def test_a_generation_starts_again_after_the_template_died(run):
    await run.refresh()
    os.kill(run._template._process.pid, signal.SIGKILL)

    assert await run(partial(generation_calls.allocate, 1)) == 2**20


@forks
async def test_a_failure_comes_back_as_itself_and_not_as_running_out_of_memory(run):
    """利用者へ返す文は例外の種類で決まる。ほかの失敗をメモリ不足と返すと、距離を縮めても直らない。"""
    with pytest.raises(MsmUnavailableError, match="予報が無い"):
        await run(partial(generation_calls.refuse, "予報が無い"))
    with pytest.raises((AttributeError, RuntimeError, PicklingError)):
        await run(generation_calls.answer_with_what_cannot_be_sent)


@forks
async def test_the_routes_are_the_same_as_in_the_process_of_the_app(run, memory):
    requested = RequestedConditions(
        cost_preference=CostPreference(), road_avoidance={}, assumed_speed_kmh=20.0, map_marks=(), settings=current_model_settings())
    call = partial(
        generate_route_response, generation_calls.open_setup, requested, origin=lattice_at(1, 1),
        target=DistanceTarget(8.0, FixedPoints(waypoints=[], destination=None)), start_time=datetime(2026, 9, 22, 8, tzinfo=JST),
        max_routes=3, waypoints=None, destination=None)
    SEARCH_MEMORY.set(memory)

    apart, here = await run(call), await run_here(call)

    assert apart.routes and apart == here

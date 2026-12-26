"""`app/main.py`のlifespan（起動・終了）: 軸定義を読めなければ起動しない・起動で読み込んだものをGCの走査から外す・
定期ジョブが起動直後にも走る・失敗した定期ジョブがプロジェクトの接頭辞のロガーに残る。

ここで見ないもの: 定期ジョブそれぞれの中身（呼ぶ先のテスト）、CORSの結線（`test_main.py`）

`TestClient(app)`をcontext manager無しで生成するとASGIのlifespanイベント自体が
発火しない。ここでは`with TestClient(app) as client:`で実際に発火させる。

DBを触る呼び出しはすべてスタブへ差し替え、実接続を残さない（残すと、テストの
イベントループが閉じた後に接続の後始末が走り「Event loop is closed」になる）。
"""

import gc
import inspect
import logging
import time
from unittest.mock import create_autospec

import pytest
from apscheduler.events import EVENT_JOB_SUBMITTED
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.interval import IntervalTrigger
from fastapi.testclient import TestClient

from app import main as main_module
from app.main import app
from app.services.definitions_loading import refresh_definitions

_STARTUP_JOBS = {
    name: obj
    for name, obj in vars(main_module).items()
    if name.endswith("_job") and inspect.iscoroutinefunction(obj)
}
"""`lifespan`がスケジューラへ載せるジョブ。**名前を並べない。** 並べると、ジョブを1本足したときに無害化から漏れて本物が走る。"""


async def _noop(*args, **kwargs) -> None:
    return None


@pytest.fixture(autouse=True)
def _harmless_startup(monkeypatch):
    """**起動時ジョブはすべて無害化する**: いずれも起動直後に即時実行される登録のため、
    TestClientのcontext manager内でイベントループが回っている間に実際に発火しうる。
    本物は外部への実HTTP問い合わせや**実ディスクの削除**を行う。
    """
    monkeypatch.setattr(main_module, "refresh_definitions", create_autospec(refresh_definitions, side_effect=_noop))
    for name, job in _STARTUP_JOBS.items():
        monkeypatch.setattr(main_module, name, create_autospec(job, side_effect=_noop))


def test_lifespan_fails_fast_when_the_definitions_cannot_be_loaded(monkeypatch):
    """定義（区分・費用の軸）を読めない例外はlifespan内で捕捉されず、アプリ起動自体が失敗する。"""

    async def _raise(*args, **kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(main_module, "refresh_definitions", _raise)

    with pytest.raises(RuntimeError, match="boom"), TestClient(app):
        pass


def test_objects_loaded_at_startup_are_left_out_of_gc_collections(monkeypatch):
    """起動で読み込んだものが走査に残ると、生成の間の世代2のGCが長くなり、その間タイルとポーリングに応えられない。

    `gc.get_objects()`は凍らせたもの（恒久の世代）を返さないので、その中に無いことで走査の外を確かめる。
    """
    loaded: list[object] = []

    async def _load(*args, **kwargs) -> None:
        loaded.append({"axis": []})

    monkeypatch.setattr(main_module, "refresh_definitions", create_autospec(refresh_definitions, side_effect=_load))

    with TestClient(app):
        [definitions] = loaded
        assert not any(obj is definitions for obj in gc.get_objects())
    assert any(obj is definitions for obj in gc.get_objects())


def test_every_interval_job_also_runs_immediately_at_startup(monkeypatch):
    """起動直後に1回も走らないintervalジョブを作らない。

    走らないと、次の定期実行までキャッシュが空のままになり、その間のリクエストは502を返し続ける。
    **ジョブを名指ししない**——登録された側から導くので、ジョブを1本足したときにも効く。
    """
    submitted: set[str] = set()
    schedulers: list[AsyncIOScheduler] = []

    def _scheduler() -> AsyncIOScheduler:
        scheduler = AsyncIOScheduler()
        scheduler.add_listener(lambda event: submitted.add(event.job_id), EVENT_JOB_SUBMITTED)
        schedulers.append(scheduler)
        return scheduler

    monkeypatch.setattr(main_module, "AsyncIOScheduler", _scheduler)

    with TestClient(app):
        [scheduler] = schedulers
        interval_jobs = {job.id for job in scheduler.get_jobs() if isinstance(job.trigger, IntervalTrigger)}
        assert interval_jobs, "intervalジョブが1本も登録されていない"
        for _ in range(100):  # 5秒まで待つ（テストの時計は止まっているので、時刻でなく回数で切る）
            if interval_jobs <= submitted:
                break
            time.sleep(0.05)

    assert interval_jobs <= submitted, f"起動直後に走らなかった: {sorted(interval_jobs - submitted)}"


def test_a_failing_scheduled_job_is_logged_under_the_project_prefix(caplog, monkeypatch):
    """起動後のスケジューラで失敗した定期ジョブは、`ridecompass.`のロガーにWARNINGで残る。

    接頭辞の外にしか残らないと、接頭辞単位でレベルを絞ったときに失敗が見えなくなる。
    """
    name, job = next(iter(_STARTUP_JOBS.items()))

    async def _boom() -> None:
        raise RuntimeError("boom")

    monkeypatch.setattr(main_module, name, create_autospec(job, side_effect=_boom))

    def failures() -> list[logging.LogRecord]:
        return [r for r in caplog.records if r.name == "ridecompass.scheduler"]

    with caplog.at_level(logging.WARNING, logger="ridecompass.scheduler"), TestClient(app):
        for _ in range(100):  # 5秒まで待つ（テストの時計は止まっているので、時刻でなく回数で切る）
            if failures():
                break
            time.sleep(0.05)

    assert [r.levelno for r in failures()] == [logging.WARNING]
    assert "boom" in failures()[0].getMessage()

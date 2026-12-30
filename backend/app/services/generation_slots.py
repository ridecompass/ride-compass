"""ルート生成の同時実行の枠と、枠を待つ待ち行列、受け付けた生成の取り消しと切り上げ。"""

import asyncio
import contextlib
from collections.abc import Callable, Coroutine, Iterator
from contextvars import ContextVar
from typing import Any


class GenerationSlots:
    """同時に走る生成を`running`件までに絞り、超えた分を`queued`件まで受け付けた順に待たせる。"""

    def __init__(self, running: int, queued: int) -> None:
        # `asyncio.Semaphore`は待つ順に起こすので、待ちは受け付けた順に枠を取る。
        self._semaphore = asyncio.Semaphore(running)
        self._capacity = running + queued
        # 受け付けて終わっていないジョブ（ジョブのid→タスク）。イベントループはタスクへの強参照を持たないため、ここで
        # 保持しないとGCが実行中のジョブごと回収しうる。
        self._jobs: dict[str, asyncio.Task] = {}

    def full(self) -> bool:
        """走る分と待つ分を合わせた数が上限に達しているか。"""
        return len(self._jobs) >= self._capacity

    def start(self, job_id: str, job: Callable[[], Coroutine[Any, Any, None]]) -> None:
        """`job`を呼んで起動し、終わるまで受け付けの数に数える。"""
        task = asyncio.create_task(job())
        self._jobs[job_id] = task
        task.add_done_callback(lambda _: self._jobs.pop(job_id, None))

    def cancel(self, job_id: str) -> None:
        """終わっていないジョブを取り消す（asyncio のタスクの取り消し）。枠を待っている間ならその場で待ちから抜け、生成の
        途中なら走っている計算の段（`run_step`）を終えてから止まる。終わったジョブ・知らないジョブなら何もしない。"""
        task = self._jobs.get(job_id)
        if task is not None:
            task.cancel()

    async def acquire(self, wait_seconds: float) -> bool:
        """枠を取る。`wait_seconds`のうちに空かなければFalse。取れたら、成否によらず`release`で必ず返す。"""
        try:
            async with asyncio.timeout(wait_seconds):
                await self._semaphore.acquire()
        except TimeoutError:
            return False
        return True

    def release(self) -> None:
        self._semaphore.release()


class SearchCut:
    """走っている生成に、探すのを切り上げて、見つけたルートで終えるよう伝える合図。"""

    def __init__(self) -> None:
        self._asked = False
        self._listening = False

    def ask(self) -> bool:
        """切り上げるよう伝える。いま探していて、切り上げられるならTrue。"""
        self._asked = True
        return self._listening

    @contextlib.contextmanager
    def listened(self) -> Iterator[Callable[[], bool]]:
        """探す間だけ使う。切り上げるよう伝えられたかを返す関数を渡す。"""
        self._listening = True
        try:
            yield lambda: self._asked
        finally:
            self._listening = False


#: いまの生成の合図。`run_step`で移した先のスレッドからも読める。
SEARCH_CUT: ContextVar[SearchCut] = ContextVar("search_cut")


async def run_step[T](step: Callable[..., T], /, *args: Any, **kwargs: Any) -> T:
    """生成の途中でスレッドへ移す段（重い計算・ファイルの読み込み）を1つ走らせる（`asyncio.to_thread`と同じ）。ジョブが取り消されても段は最後まで走らせ、
    終わってから取り消しを伝える（待つ間に重ねて取り消されても、待ち続ける）。段がそのあと投げた例外は、取り消しに代わるので捨てる。

    `asyncio.to_thread`のまま取り消すと、待つ側だけが止まってスレッドは計算を続け、ジョブは枠とメモリの取り置きを返して
    しまう。次のジョブがその枠で走り出すと、同時に走る計算が上限を超える。"""
    running = asyncio.ensure_future(asyncio.to_thread(step, *args, **kwargs))
    try:
        return await asyncio.shield(running)
    except asyncio.CancelledError:
        while not running.done():
            with contextlib.suppress(asyncio.CancelledError):
                await asyncio.wait([running])
        running.exception()
        raise

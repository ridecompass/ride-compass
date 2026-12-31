"""ルート生成の同時実行の枠と、枠を待つ待ち行列、受け付けた生成の取り消しと切り上げ、生成の続きを探す材料の受け渡し。"""

import asyncio
import contextlib
from collections.abc import Callable, Coroutine, Iterator
from contextvars import ContextVar
from dataclasses import dataclass
from typing import Any

from app.domain.route_finding import Untried


class GenerationSlots:
    """同時に走る生成を`running`件までに絞り、超えた分を`queued`件まで受け付けた順に待たせる。"""

    def __init__(self, running: int, queued: int) -> None:
        # `asyncio.Semaphore`は待つ順に起こすので、待ちは受け付けた順に枠を取る。
        self._semaphore = asyncio.Semaphore(running)
        self._capacity = running + queued
        # 受け付けて終わっていないジョブ（ジョブのid→タスクと、探すのを切り上げる合図）。イベントループはタスクへの強参照を持たないため、ここで
        # 保持しないとGCが実行中のジョブごと回収しうる。
        self._jobs: dict[str, tuple[asyncio.Task, SearchCut]] = {}

    def full(self) -> bool:
        """走る分と待つ分を合わせた数が上限に達しているか。"""
        return len(self._jobs) >= self._capacity

    def start(self, job_id: str, cut: "SearchCut", job: Callable[[], Coroutine[Any, Any, None]]) -> None:
        """`job`を呼んで起動し、終わるまで受け付けの数に数える。`cut`は、`job`が探すのを切り上げる合図。"""
        task = asyncio.create_task(job())
        self._jobs[job_id] = task, cut
        task.add_done_callback(lambda _: self._jobs.pop(job_id, None))

    def cancel(self, job_id: str) -> None:
        """終わっていないジョブを取り消す（asyncio のタスクの取り消し）。枠を待っている間ならその場で待ちから抜け、生成の
        途中なら走っている計算の段（`run_step`）を終えてから止まる。終わったジョブ・知らないジョブなら何もしない。"""
        if job_id in self._jobs:
            self._jobs[job_id][0].cancel()

    def finish(self, job_id: str) -> None:
        """ジョブに、探すのを切り上げて、見つけたルートで終えさせる。まだ見せられるルートがそろっていない・終わった・知らない
        ジョブなら何もしない。"""
        if job_id in self._jobs and (cut := self._jobs[job_id][1]).ready:
            cut.ask()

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

    def __init__(self, on_showable: Callable[[int], None] = lambda count: None,
                 on_listening: Callable[[bool], None] = lambda listening: None) -> None:
        """`on_showable`は、切り上げれば見せられるルートの本数が変わるたびに、`on_listening`は、切り上げられる間の始めと終わりに、
        探しているスレッドから呼ばれる。"""
        self._asked = False
        self._relay: Callable[[], None] = lambda: None
        self._listening = False
        self._on_showable = on_showable
        self._on_listening = on_listening
        self._count = 0

    @property
    def ready(self) -> bool:
        """切り上げれば見せられるルートがそろっているか。"""
        return self._count > 0

    def showable(self, count: int) -> None:
        """切り上げれば見せられるルートの本数を伝える。"""
        if count != self._count:
            self._count = count
            self._on_showable(count)

    def ask(self) -> bool:
        """切り上げるよう伝える。いま探していて、切り上げられるならTrue。"""
        self._asked = True
        self._relay()
        return self._listening

    def listen(self, listening: bool) -> None:
        """切り上げられる間か。"""
        self._listening = listening
        self._on_listening(listening)

    @contextlib.contextmanager
    def relayed(self, relay: Callable[[], None]) -> Iterator[None]:
        """別のプロセスで探す間だけ使う。切り上げるよう伝えられたら（もう伝えられていれば今）、`relay`を呼ぶ。"""
        self._relay = relay
        if self._asked:
            relay()
        try:
            yield
        finally:
            self._relay = lambda: None
            self.listen(False)

    @contextlib.contextmanager
    def listened(self) -> Iterator[Callable[[], bool]]:
        """探す間だけ使う。切り上げるよう伝えられたかを返す関数を渡す。"""
        self.listen(True)
        try:
            yield lambda: self._asked
        finally:
            self.listen(False)


#: いまの生成の合図。`run_step`で移した先のスレッドからも読める。
SEARCH_CUT: ContextVar[SearchCut] = ContextVar("search_cut")


@dataclass(frozen=True)
class SearchLeft:
    """1回の生成が残した、続けて探す材料と、それを作った道路網の世代（`domain/road_network.py: RoadNetwork.revision`）。"""

    revision: int
    untried: Untried


@dataclass
class SearchSequel:
    """生成の続き。`resume`は、続きを探す生成が受け取る材料。生成が道を選び終えると、`left`に続けて探す材料（無ければNone）が入る。
    道を選ぶ前に終わったら、`left`は置いたときのまま変わらない（前の材料からもう一度探せる）。"""

    resume: SearchLeft | None
    left: SearchLeft | None


#: いまの生成の続き。生成のジョブだけが置き、ルート編集は置かない。
SEARCH_SEQUEL: ContextVar[SearchSequel] = ContextVar("search_sequel")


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

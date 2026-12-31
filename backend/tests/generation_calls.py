"""`test_generation_process.py`が生成のプロセスへ渡す呼び出し。プロセスをまたいで名指しで運ぶので、モジュールの関数で持つ。

生成のプロセスのひな形もこのモジュールを読み込む。道路網の置き場の差し替えはプロセスをまたがないので、読み込んだ時に環境変数から同じ置き場にする。
"""

import asyncio
import os
import signal
from contextlib import asynccontextmanager
from pathlib import Path

import numpy as np

from app.infrastructure import road_network_store
from app.infrastructure.msm_client import MsmUnavailableError
from app.services.generation_slots import SEARCH_CUT, SEARCH_SEQUEL
from app.services.graph_service import SEARCH_MEMORY, GraphService
from app.services.route_generation_setup import assemble_route_generation_setup
from tests.route_world import Weather

ROOT_VARIABLE = "TEST_ROAD_NETWORK_ROOT"
if ROOT_VARIABLE in os.environ:
    road_network_store.ROOT = Path(os.environ[ROOT_VARIABLE])


@asynccontextmanager
async def open_setup(requested, network):
    yield assemble_route_generation_setup(GraphService(SEARCH_MEMORY.get(), network), Weather(), requested)


async def allocate(megabytes: int) -> int:
    """`megabytes`MBを取って触り、触ったバイト数を返す。"""
    return int(np.ones(megabytes * 2**20, dtype=np.uint8).sum())


async def die(edges: int) -> None:
    """区間`edges`本の分のメモリを取り置いたまま、カーネルに止められる。"""
    await SEARCH_MEMORY.get().reserve(edges)
    os.kill(os.getpid(), signal.SIGKILL)


async def refuse(message: str) -> None:
    raise MsmUnavailableError(message)


async def answer_with_what_cannot_be_sent() -> object:
    return lambda: None


async def reserve(edges: int) -> int:
    return await SEARCH_MEMORY.get().reserve(edges)


async def compute_forever(started: Path) -> None:
    """始めたら、自分のプロセスの番号を`started`へ書き、スレッドで計算し続ける。"""

    def compute() -> None:
        started.with_suffix(".part").write_text(str(os.getpid()))
        started.with_suffix(".part").rename(started)
        while True:
            np.arange(1000).sum()

    await asyncio.to_thread(compute)


async def search_until_cut() -> tuple[str, object]:
    """見せられるルートが2本あると伝え、切り上げるよう言われるまで探し、続きの材料を残す。"""
    cut, sequel = SEARCH_CUT.get(), SEARCH_SEQUEL.get()
    with cut.listened() as stopped:
        cut.showable(2)
        while not stopped():
            await asyncio.sleep(0.01)
    resumed, sequel.left = sequel.resume, "次の材料"
    return "切り上げた", resumed

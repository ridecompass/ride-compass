"""`app`の JIT が、実行中に GIL を放すようにコンパイルされていること（docs/modules/backend/routing-engine.md「ルート生成のJIT」）。

GIL を放さない JIT は、`services/generation_slots.py: run_step`で外のスレッドへ出しても、計算の間ずっとイベントループ（地図のタイル・
ジョブのポーリング）と同時に走るほかの生成を止める。

母集団は`app`の全モジュールを読み込み、そのモジュールで定義した numba のディスパッチャの全部（`@njit`・`numba.jit`等の綴りに依らない）。
"""

import importlib
import pkgutil
from types import ModuleType

import pytest
from numba.core.dispatcher import Dispatcher

import app


def _jits(module: ModuleType) -> dict[str, Dispatcher]:
    return {
        name: value for name, value in vars(module).items()
        if isinstance(value, Dispatcher) and value.__module__ == module.__name__
    }


_JIT_MODULES = [
    module for module in (importlib.import_module(info.name) for info in pkgutil.walk_packages(app.__path__, "app."))
    if _jits(module)
]


@pytest.mark.parametrize("module", _JIT_MODULES, ids=lambda module: module.__name__)
def test_jit_releases_gil(module: ModuleType) -> None:
    assert [name for name, jit in _jits(module).items() if not jit.targetoptions.get("nogil")] == []

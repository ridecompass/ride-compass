"""`app`の JIT が、実行中に GIL を放すようにコンパイルされていること（docs/modules/backend/routing-engine.md「ルート生成のJIT」）。

GIL を放さない JIT は、`services/generation_slots.py: run_step`で外のスレッドへ出しても、計算の間ずっとイベントループ（地図のタイル・
ジョブのポーリング）と同時に走るほかの生成を止める。

母集団は、`tests/conftest.py`が読み込んだ`app`の全モジュールの最上位の名前に束ねた numba のディスパッチャ（`@njit`・`numba.jit`等の綴りに依らない）。
"""

import sys

import pytest
from numba.core.dispatcher import Dispatcher


@pytest.mark.jit
def test_jit_releases_gil() -> None:
    jits = {
        f"{name}.{attribute}": value
        for name, module in list(sys.modules.items()) if name == "app" or name.startswith("app.")
        for attribute, value in vars(module).items() if isinstance(value, Dispatcher) and value.__module__ == name
    }
    assert jits, "app の JIT が1つも無い"
    assert [name for name, jit in jits.items() if not jit.targetoptions.get("nogil")] == []

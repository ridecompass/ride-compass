"""`app/domain/search_kernels.py`——探索のJITをイメージの組み立てで焼く。

見るもの: 生成の経路がPythonから呼ぶJITが、焼いたものに限られること。
"""
import subprocess
import sys
from pathlib import Path

import pytest

from app.domain import search_kernels


@pytest.mark.jit
def test_route_generation_calls_from_python_only_the_jit_that_the_image_bakes(tmp_path):
    """イメージに焼くのは`compile_search_kernels`がPythonから呼ぶJITの型だけ。生成の経路がPythonからそれ以外のJIT
    （探索の中へ展開する部品等）や別の型を呼ぶと、コンテナの最初の生成がそのコンパイルを払う。

    焼いた型をディスクのキャッシュに置いてから、新しいプロセスで最初の生成を流し（`tests/first_generation_after_baking.py`）、
    生成が新しく読み込んだ・コンパイルした型が無いことを見る。"""
    search_kernels.compile_search_kernels()
    result = subprocess.run(
        [sys.executable, "-m", "tests.first_generation_after_baking", str(tmp_path / "road_network")],
        cwd=Path(__file__).parent.parent, capture_output=True, text=True, check=True,
    )
    assert result.stdout == ""

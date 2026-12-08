"""`app/domain/search_kernels.py`——探索のJITをイメージの組み立てで焼く。

見るもの: 焼いた後の探索がコンパイルしないことと、生成の経路がPythonから呼ぶJITが焼いたものに限られること。
"""
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest
from numba.core import event

from app.domain import routing, search_kernels
from tests.search_graph_world import build_all, make_grid, out_states


@pytest.mark.jit
def test_searches_compile_nothing_after_baking_whatever_arrays_the_caller_passes():
    """イメージの組み立てで焼いたコンパイル結果（`compile_search_kernels`）は、型の同じ呼び出しにしか効かない。
    探索の入口が型を揃えるため、呼び出し側の配列のdtype・並び・読み取り専用かに依らず、焼いた後の探索は
    コンパイルしない——本番の最初のルート生成がコンパイルを払わない。

    コンパイルはnumbaの出来事（`numba:compile`）で数える。ディスクのキャッシュから読んだ型は出来事を出さないが、
    キャッシュはJITを定義したファイルを書き換えると無効になるため、型を揃え損ねた変更は最初の実行でここに出る。"""
    search_kernels.compile_search_kernels()
    lazy, statics, structure = build_all(make_grid(3))
    state_count = structure.state_count
    read_only = np.ones((2, state_count))
    read_only.flags.writeable = False
    costs = [
        np.ones(state_count, dtype=np.float32),
        np.ones((state_count, 2)).T,  # C順でない
        read_only,
    ]
    origin_states = out_states(lazy, "n0_0").astype(np.int32)
    with event.install_recorder("numba:compile") as compiled:
        for cost in costs:
            routing.build_turn_expanded_tree(
                structure, cost, statics.edge_length_m.astype(np.float32), origin_states, lazy.node_count,
                edge_seconds=cost, bin_seconds=3600.0, transition_cost=structure.turn_seconds
            )
            routing.turn_expanded_shortest_path(
                structure, cost, np.zeros(lazy.node_count, dtype=np.float32), origin_states,
                lazy.node_id_to_index["n2_2"], edge_seconds=cost, bin_seconds=3600.0, transition_cost=structure.turn_seconds
            )
        routing.build_turn_expanded_tree(
            structure, costs[0], statics.edge_length_m, origin_states, lazy.node_count,
            reverse=True, edge_seconds=costs[0], transition_cost=structure.turn_seconds
        )

    assert compiled.buffer == []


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

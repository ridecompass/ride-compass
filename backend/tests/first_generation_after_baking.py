"""焼いた後に立ち上げたプロセスで最初のルート生成を流し、`app`のJITがその生成で新しく読み込んだ・コンパイルした型を出す。

`tests/test_route_kernels.py`が別のプロセスで走らせる（`python -m tests.first_generation_after_baking <道路網の置き場>`）。
JITの型は、プロセスの中で一度読んだ・コンパイルしたら残るので、同じプロセスで先に走ったテストが生成の経路を通していると
見えなくなる。新しいプロセスでは、焼いた型（`compile_route_kernels`がPythonから呼ぶもの）だけをディスクのキャッシュから読んでから
生成を流す——コンテナの最初の生成と同じ状態になる。

出すのは1行に1つの`<関数> <型>`で、何も出なければ生成は焼いた型だけをPythonから呼んだ。
"""
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
from numba.core.registry import CPUDispatcher

from app.domain import route_kernels
from app.domain.msm import MsmBlock, MsmGrid
from app.domain.route_request import FixedPoints
from app.domain.tuning import TUNING_VALUES
from app.infrastructure import road_network_store
from tests.standard_definitions import place_standard_definitions
from tests.route_world import (
    BASE_LAT, BASE_LON, NO_POINTS, NORTH_EAST, SOUTH_WEST, at, generator_for, grid_network, lattice_ways, node_point, road_network, town_coordinates, town_node,
)
from tests.tuning_fixture import TUNING
from tests.weather_forecast import weather_forecast


def loaded_signatures() -> set[tuple[str, tuple]]:
    """`app`の全モジュールが持つJITの関数ごとの、プロセスが読み込んだ・コンパイルした型。"""
    return {
        (value.py_func.__qualname__, signature)
        for name, module in list(sys.modules.items()) if name == "app" or name.startswith("app.")
        for value in vars(module).values() if isinstance(value, CPUDispatcher)
        for signature in value.signatures
    }


async def generate(root: Path) -> set[tuple[str, tuple]]:
    """焼いた型を読み込んでから目的地と周回のルートを生成し、生成が新しく読み込んだ・コンパイルした型を返す。"""
    TUNING_VALUES.update(TUNING)
    place_standard_definitions()
    road_network_store.ROOT = root
    route_kernels.compile_route_kernels()
    # 道路網を組むのは派生の作り直しで、生成の経路ではないので、見る前に組む。
    network, town = grid_network(), road_network(lattice_ways(17), town_coordinates(4))
    baked = loaded_signatures()

    wind = weather_forecast(datetime(2026, 9, 22), np.full((4, 24), 3.0), lattice=MsmBlock(
        grid=MsmGrid(lat_min=BASE_LAT, lon_min=BASE_LON, d_lat=0.018, d_lon=0.022, n_lat=2, n_lon=2), row0=0, col0=0, rows=2, cols=2,
    ))
    generator = await generator_for(root, network, wind)
    departure = datetime(2026, 9, 22, 8, tzinfo=timezone(timedelta(hours=9)))
    assert (await generator.generate(
        at(SOUTH_WEST), FixedPoints(waypoints=[], destination=at(NORTH_EAST)), None, max_routes=3, start_time=departure)).candidates
    generator = await generator_for(root, town, wind)
    assert (await generator.generate(
        node_point(town, town_node(2, 2)), NO_POINTS, 5.0, max_routes=3, start_time=departure)).candidates
    return loaded_signatures() - baked


if __name__ == "__main__":
    import asyncio

    for function, signature in sorted(asyncio.run(generate(Path(sys.argv[1]))), key=str):
        print(function, signature)

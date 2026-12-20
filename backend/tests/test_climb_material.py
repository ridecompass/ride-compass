"""登りの量の材料（`elevation_gain_m_per_km`）が、派生した区間の標高から、進行方向に登った量として道路網の配列に届くこと。

区間は道路網の形の導出（`batch/derive_topology.py`）が切り、標高は派生の段（`batch/derive_elevation.py`）が出したものを、道路網の
配列を組むとき（`infrastructure/road_network_assembly.py: build`）に区間の断面から1kmあたりの登りにする。道は東へ登って下る1本で、
峠から北を回って東の端へ戻る別の道を付けると、峠で2区間に切れる（どちらの形でも、南を回って両端をつなぐ道と輪をつくる。
区間を作る段は行き止まりの枝を道路網に入れない）。

ここで見ないもの:
- 区間の中の頂点から獲得標高を積むこと → `test_elevation_values.py`
"""

import numpy as np
import pytest

from app.batch import derive_topology, derive_way_directions
from app.domain.road_classes import EMPTY_ROAD_CLASSES
from app.domain.gsi_tiles import PRODUCT_PRIORITY
from app.domain.region import BoundingBox
from app.infrastructure import derived_data_meta, road_network_assembly
from app.infrastructure.road_graph_repository import NETWORK_TUNING, RoadGraphRepository
from tests.conftest import raw_connection
from tests.road_network_fixture import MemoryColumns
from tests.source_ingest import (
    derive_elevation_at_default_step, derive_nodes_at_default_radius, ingest_records, point_record, stage_tuning,
    store_dem_tiles, way_record,
)
from tests.tuning_fixture import TUNING

pytestmark = [pytest.mark.asyncio(loop_scope="module"), pytest.mark.usefixtures("dem_tile_root")]

CLIMB = "elevation_gain_m_per_km"
LAT = 35.68
#: 道1の頂点の経度。真ん中の頂点（ノード3）が峠。
LONS = (139.700, 139.702, 139.704, 139.706, 139.708)
#: 道1と、峠から北を回る道2と、南を回る道3を囲む範囲。
AREA = BoundingBox(min_latitude=LAT - 0.005, min_longitude=LONS[0] - 0.005,
                   max_latitude=LAT + 0.005, max_longitude=LONS[-1] + 0.005)
BASE_M, PEAK_M, END_M = 100.0, 120.0, 110.0
#: 標高を拾う間隔（m）。道1（約723m）を20の間に、峠までの半分を10の間に分け、峠に点が乗る幅にする——拾う点が峠を
#: 挟むと、峠の頂を削って登りを少なく数える。
PROFILE_STEP_M = 36.5


def _elevation(lon: float, lat: float) -> float:
    """峠まで登り、そこから下る。登りは20m、下りは10m。"""
    start, peak, end = LONS[0], LONS[2], LONS[-1]
    if lon <= peak:
        return BASE_M + (PEAK_M - BASE_M) * (lon - start) / (peak - start)
    return PEAK_M + (END_M - PEAK_M) * (lon - peak) / (end - peak)


async def _derive(*, cut_at_the_peak: bool) -> None:
    ways = [way_record(1, [(lon, LAT) for lon in LONS], [1, 2, 3, 4, 5], {"highway": "secondary"}),
            way_record(3, [(LONS[-1], LAT), (LONS[2], LAT - 0.002), (LONS[0], LAT)], [5, 7, 1], {"highway": "residential"})]
    if cut_at_the_peak:
        ways.append(way_record(2, [(LONS[2], LAT), (LONS[2], LAT + 0.002), (LONS[-1], LAT)], [3, 6, 5],
                               {"highway": "residential"}))
    await ingest_records("osm_way", ways, bbox=AREA)
    await ingest_records("osm_node", [point_record(n, lon, LAT) for n, lon in enumerate(LONS, start=1)]
                         + [point_record(6, LONS[2], LAT + 0.002), point_record(7, LONS[2], LAT - 0.002)])
    store_dem_tiles(PRODUCT_PRIORITY[0], 15, AREA, _elevation)
    async with raw_connection() as conn:
        await derive_topology.derive(conn, road_classes=EMPTY_ROAD_CLASSES)
        await derive_way_directions.derive(conn, **stage_tuning("directions"))
        await derive_nodes_at_default_radius(conn)
        await derive_elevation_at_default_step(conn, profile_step_m=PROFILE_STEP_M)
        await derived_data_meta.replace_tuning(conn, {param_id: TUNING[param_id] for param_id in NETWORK_TUNING})


async def _climb_of_way_1(session, *, cut_at_the_peak: bool, forward: bool) -> tuple[np.ndarray, np.ndarray]:
    """道1の区間の、材料の値（m/km）と長さ（m）。読んだ後に読むトランザクションを閉じる——開いたままだと、次の派生が表を
    作り直せずに待ち続ける。"""
    await _derive(cut_at_the_peak=cut_at_the_peak)
    async with raw_connection() as conn:
        segments = [row["segment_index"] for row in await conn.fetch(
            "SELECT segment_index FROM road_edges WHERE osm_way_id = 1 ORDER BY segment_index")]
    assert len(segments) == (2 if cut_at_the_peak else 1)
    network = await road_network_assembly.build(RoadGraphRepository(session), revision=0, columns=MemoryColumns(),
                                            ordered=MemoryColumns())
    await session.rollback()
    rows = np.flatnonzero((network.edge_way_id == 1) & (network.edge_forward == forward))
    return network.numeric_values[rows, network.numeric_ids.index(CLIMB)], network.distance_m[rows]


@pytest.mark.parametrize(("forward", "climbed_m"), [
    (True, PEAK_M - BASE_M),
    (False, PEAK_M - END_M),  # 逆向きに辿ると、順向きの下りを登る
], ids=["順向き", "逆向き"])
async def test_the_climb_is_what_the_road_climbs_in_the_direction_travelled(road_graph_session, forward, climbed_m):
    """向きを取り違えると、下り坂を登り坂として避け、登り坂を楽な道として選ぶ。"""
    values, distance_m = await _climb_of_way_1(road_graph_session, cut_at_the_peak=False, forward=forward)

    # 標高の画素（約4m）の分だけ、点の標高が道の上の値からずれる。
    assert values[0] * distance_m[0] / 1000 == pytest.approx(climbed_m, abs=0.5)

"""土地被覆の派生（`derive_landcover.derive`）を流し直したときの値。

見るのは、帯の画素だけを数えること・流し直すと前の値が残らないこと。

ここで見ないもの:
- 割合の出し方そのもの（有効画素の下限・クラスの割合）→ `test_landcover.py`
"""

import math

import asyncpg
import pytest
import pytest_asyncio

from app.batch import derive_landcover, derive_topology
from app.batch.source_adapters.raster_wkb import tile_raster_wkb
from app.domain.landcover import landcover_key
from app.domain.region import WEB_MERCATOR_HALF_M, tile_bounds_3857, tile_bounds_lonlat
from app.domain.road_classes import EMPTY_ROAD_CLASSES
from app.infrastructure.source_models import LULC_CLASS_PIXELS
from tests.source_ingest import ingest_records, stage_tuning, tile_record, way_record

# moduleスコープのroad_graph_engine（conftest.py）の上のDBを使うため、.claude/rules/testing-backend.mdのパターン2どおり
# loop_scope="module"が必須。
pytestmark = pytest.mark.asyncio(loop_scope="module")

#: 1辺が約2.4kmのタイル。中央に置いた道の帯（中心線から100m）はこの1枚に収まる。
ZOOM, X, Y = 14, 14550, 6451
SIZE = 256
WAY_ID = 100
#: 欠測値。`ST_Clip`がこの画素を外す。
NODATA = 0


def _raster(value: int) -> bytes:
    return tile_raster_wkb(bytes([value]) * (SIZE * SIZE), zoom=ZOOM, x=X, y=Y,
                           width=SIZE, height=SIZE, nodata=NODATA)


async def _ingest_tile(conn: asyncpg.Connection, rast: bytes) -> None:
    """土地被覆をタイル1枚（画素は`rast`）として取り込み直す。"""
    await ingest_records("lulc", [tile_record("tile", ZOOM, X, Y, rast,
                                              {"z": ZOOM, "x": X, "y": Y, "width": SIZE})], conn=conn)


def _road() -> tuple[tuple[float, float], tuple[float, float]]:
    """タイルの中央から東へ延びる道の両端 (経度, 緯度)。"""
    bounds = tile_bounds_lonlat(ZOOM, X, Y)
    lon = (bounds.min_longitude + bounds.max_longitude) / 2
    lat = (bounds.min_latitude + bounds.max_latitude) / 2
    return (lon, lat), (lon + 0.001, lat)


ROAD = _road()
#: 道の両端を南へ回ってつなぎ、輪にする道（区間を作る段は行き止まりの枝を道路網に入れない）。値は見ない。
RETURN = (200, [ROAD[1], ((ROAD[0][0] + ROAD[1][0]) / 2, ROAD[0][1] - 0.003), ROAD[0]], [2, 3, 1])

#: 帯の境目からこれより近い画素は欠測にする。距離を平面で近似した誤差と、画素が帯に入るかを
#: 段へ渡す帯の幅（較正値の宣言の既定）。
_DEFAULT_RING = stage_tuning("landcover")
#: 中心で決めるか触れるかの違い（画素の対角の半分、約5.5m）を吸収する。
BOUNDARY_MARGIN_M = 6.0


def _ring_raster(inside: int, ring: int, outside: int, inner_m: float, outer_m: float) -> bytes:
    """中心線からの距離で3つに塗り分けたタイル。帯（`inner_m`〜`outer_m`）より内側（路面）・帯・帯より外側。"""
    west, _south, east, north = tile_bounds_3857(ZOOM, X, Y)
    pixel = (east - west) / SIZE
    radius = WEB_MERCATOR_HALF_M / math.pi
    (lon0, lat), (lon1, _) = ROAD
    x0, x1 = radius * math.radians(lon0), radius * math.radians(lon1)
    y0 = radius * math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))
    meters_per_unit = math.cos(math.radians(lat))
    values = bytearray()
    for r in range(SIZE):
        py = north - (r + 0.5) * pixel
        for c in range(SIZE):
            px = west + (c + 0.5) * pixel
            d = math.hypot(max(x0 - px, 0.0, px - x1), py - y0) * meters_per_unit
            if min(abs(d - inner_m), abs(d - outer_m)) < BOUNDARY_MARGIN_M:
                values.append(NODATA)
            elif d < inner_m:
                values.append(inside)
            elif d < outer_m:
                values.append(ring)
            else:
                values.append(outside)
    return tile_raster_wkb(bytes(values), zoom=ZOOM, x=X, y=Y,
                           width=SIZE, height=SIZE, nodata=NODATA)


@pytest_asyncio.fixture(scope="module", loop_scope="module")
async def prepared_conn(derive_conn):
    """道1本（と輪を閉じる道）とタイル1枚を取り込み、区間まで作った状態。"""
    await ingest_records("osm_way", [way_record(WAY_ID, ROAD, [1, 2]), way_record(*RETURN)], conn=derive_conn)
    await _ingest_tile(derive_conn, _raster(next(iter(LULC_CLASS_PIXELS.values()))))
    await derive_topology.derive(derive_conn, road_classes=EMPTY_ROAD_CLASSES)
    return derive_conn


@pytest_asyncio.fixture(loop_scope="module")
async def landcover_conn(prepared_conn):
    """テストごとにタイルを1クラス一色へ戻す。画素を変えて取り込み直すテストがあるため。"""
    await _ingest_tile(prepared_conn, _raster(next(iter(LULC_CLASS_PIXELS.values()))))
    return prepared_conn


async def test_rerun_on_pixels_left_out_keeps_no_share_on_segments(landcover_conn):
    """画素が欠測になって流し直すと、区間は割合を持たない（有効画素が足りない）。"""
    first = landcover_key(next(iter(LULC_CLASS_PIXELS)))

    async def shares() -> list[float | None]:
        """区間ごとの、塗ったクラスの割合。"""
        return [r[f"lc_{first}"] for r in await landcover_conn.fetch(
            f"SELECT lc_{first} FROM road_edges LEFT JOIN edge_landcover USING (osm_way_id, segment_index)"
            " WHERE osm_way_id = $1", WAY_ID)]

    await derive_landcover.derive(landcover_conn, **_DEFAULT_RING)
    before = await shares()
    await _ingest_tile(landcover_conn, _raster(NODATA))
    await derive_landcover.derive(landcover_conn, **_DEFAULT_RING)

    # 前提: 1回目は区間に値が付いている。
    assert before == [pytest.approx(100)]
    assert await shares() == [None]


#: 既定の帯と、外・内の幅を両方変えた帯。変えた帯は既定の帯の内径・外径をまたぐ。
_RINGS = [_DEFAULT_RING, stage_tuning("landcover", ring_inner_m=30.0, ring_outer_m=60.0)]


@pytest.mark.parametrize("band", _RINGS, ids=["既定の帯", "幅を変えた帯"])
async def test_only_pixels_in_the_band_around_the_road_are_counted(landcover_conn, band):
    """数えるのは中心線から渡した帯の内径〜外径の画素だけ。路面そのもの（内径より内側）と、
    外径より外側の画素は、区間の割合に入らない。"""
    classes = list(LULC_CLASS_PIXELS.items())[:3]
    await _ingest_tile(landcover_conn, _ring_raster(*(value for _, value in classes),
                                                    inner_m=band["ring_inner_m"], outer_m=band["ring_outer_m"]))
    inside, ring, outside = (landcover_key(name) for name, _ in classes)

    await derive_landcover.derive(landcover_conn, **band)

    rows = await landcover_conn.fetch(
        f"SELECT lc_{inside} AS inside, lc_{ring} AS ring, lc_{outside} AS outside"
        " FROM edge_landcover WHERE osm_way_id = $1", WAY_ID)
    assert [(r["inside"], r["ring"], r["outside"]) for r in rows] == [(0, 100, 0)]

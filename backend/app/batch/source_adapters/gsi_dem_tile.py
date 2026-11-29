"""地理院の標高タイルの取得。**DB へは取り込まない**——置き場（`infrastructure/dem_tile_store.py`）のPNGを、読み手
（`infrastructure/dem_elevation.py`）が点ごとに直に引く。

**取るのは、取り込んだ道が通るタイルだけ**で、道の取込の後に取る（`ingest.py: Fetcher.after_ingest`）。標高を引く点は区間の断面の点
（道の上）なので、範囲を覆う全タイルを取ると、道の無い山や海のタイルが大半を占める。タイルの端の点は隣のタイルの画素を読むので、
道から1画素の内にあるタイルも取る。取った後に置き場に残る前のタイル（道が通らなくなったタイル）は、取得の入口が消す。

取得は**プロファイルが挙げた製品を、それぞれのズームで取る**。1つの製品が返したからといって他の製品を取りやめない。その製品に無い
タイル（404）は置かない。ほかの失敗は置かずに止まる。

どの製品をどのズームで読むかはプロファイルが持ち、実装は持たない。
"""

import asyncio
import logging
import time
from dataclasses import dataclass

import asyncpg
import httpx

from app.batch.common import PROGRESS_INTERVAL_SECONDS, asyncpg_dsn, format_progress
from app.batch.ingest import Fetcher, register_fetch_only
from app.batch.source_profile import SourceProfile, SourceProfileError, SourceSpec
from app.config import settings
from app.domain.gsi_tiles import DEM_PRODUCT_MAX_ZOOM, GSI_TILE_ORIGIN, PRODUCT_PRIORITY
from app.domain.region import WEB_MERCATOR_HALF_M
from app.infrastructure import dem_tile_store
from app.infrastructure.dem_elevation import DEM_TILE_SIZE
from app.infrastructure.gsi_dem_png import gsi_dem_png_path
from app.infrastructure.source_models import WAYS_SOURCE_SQL

logger = logging.getLogger("ridecompass.ingest.gsi_dem_tile")


@dataclass(frozen=True)
class DemGrid:
    """`gsi_dem_tile`の`grid`。"""

    #: 配信元の製品名（`dem5a`等）→ 読むズーム。
    products: dict[str, int]

    def __post_init__(self) -> None:
        unknown = sorted(set(self.products) - set(PRODUCT_PRIORITY))
        if not self.products or unknown:
            raise SourceProfileError(
                f"gsi_dem_tile の grid.products は {PRODUCT_PRIORITY} から"
                f"選んでください（知らない製品: {unknown}）")
        # 取るズームは配信元が公表する最大ズーム（`domain/gsi_tiles.py: DEM_PRODUCT_MAX_ZOOM`。地図の陰影も同じズームで読む）。
        wrong = {product: zoom for product, zoom in self.products.items() if zoom != DEM_PRODUCT_MAX_ZOOM[product]}
        if wrong:
            raise SourceProfileError(
                f"gsi_dem_tile の grid.products のズームは配信元の最大ズーム {DEM_PRODUCT_MAX_ZOOM} にしてください（違う製品: {wrong}）")


#: 配信元へ並べてよい数の上限。公共サービスなので控えめにする。
_MAX_CONCURRENT = 8

#: 進捗を数えて出す区切りの枚数。
_CHUNK = _MAX_CONCURRENT * 8

_REQUEST_TIMEOUT = httpx.Timeout(connect=5.0, read=30.0, write=10.0, pool=10.0)


async def _fetch_tile(client: httpx.AsyncClient, product: str, zoom: int,
                      x: int, y: int) -> bytes | None:
    """本文。その製品に無ければ（404）None。"""
    response = await client.get(
        f"{GSI_TILE_ORIGIN}/{gsi_dem_png_path(product, zoom, x, y)}", timeout=_REQUEST_TIMEOUT)
    if response.status_code == 404:
        return None
    response.raise_for_status()
    return response.content


async def _fetch_product(client: httpx.AsyncClient, product: str, zoom: int,
                         tiles: list[tuple[int, int]]) -> dict[str, int]:
    """1製品ぶんのタイルを取りに行く。結果の内訳を返す。"""
    root = dem_tile_store.TILE_ROOT
    counts = {"取得": 0, "区域外": 0}
    semaphore = asyncio.Semaphore(_MAX_CONCURRENT)
    started = time.perf_counter()

    async def one(x: int, y: int) -> None:
        async with semaphore:
            fetched = await _fetch_tile(client, product, zoom, x, y)
        if fetched is None:
            counts["区域外"] += 1
        else:
            dem_tile_store.write_tile(root, product, zoom, x, y, fetched)
            counts["取得"] += 1

    last_report = started
    for start in range(0, len(tiles), _CHUNK):
        await asyncio.gather(*(one(x, y) for x, y in tiles[start:start + _CHUNK]))
        now = time.perf_counter()
        done = counts["取得"] + counts["区域外"]
        if now - last_report < PROGRESS_INTERVAL_SECONDS and done < len(tiles):
            continue
        last_report = now
        logger.info("進捗 %s %s", product, format_progress(done, len(tiles), now - started, "枚"))
    return counts


#: ズーム`$1`で、道の形（Web Mercator）から1画素（`$2`m）の内に掛かるタイルの (x, y)。`$3`はタイルの一辺（m）。
_ROAD_TILES_SQL = f"""
SELECT DISTINCT x, y
FROM (SELECT ST_Transform(w.geom, 3857) AS g FROM {WAYS_SOURCE_SQL} w) r
CROSS JOIN LATERAL generate_series(floor((ST_XMin(r.g) - $2 + {WEB_MERCATOR_HALF_M}) / $3)::int,
                                   floor((ST_XMax(r.g) + $2 + {WEB_MERCATOR_HALF_M}) / $3)::int) x
CROSS JOIN LATERAL generate_series(floor(({WEB_MERCATOR_HALF_M} - ST_YMax(r.g) - $2) / $3)::int,
                                   floor(({WEB_MERCATOR_HALF_M} - ST_YMin(r.g) + $2) / $3)::int) y
WHERE ST_Intersects(r.g, ST_Expand(ST_TileEnvelope($1, x, y), $2))
ORDER BY x, y
"""


async def _road_tiles(conn: asyncpg.Connection, zoom: int) -> list[tuple[int, int]]:
    side = 2 * WEB_MERCATOR_HALF_M / 2**zoom
    return [(r["x"], r["y"]) for r in await conn.fetch(_ROAD_TILES_SQL, zoom, side / DEM_TILE_SIZE, side)]


async def _fetch_products(spec: SourceSpec) -> None:
    conn = await asyncpg.connect(asyncpg_dsn(settings.database_url))
    try:
        tiles_of = {int(zoom): await _road_tiles(conn, int(zoom)) for zoom in set(spec.grid.products.values())}
    finally:
        await conn.close()
    async with httpx.AsyncClient() as client:
        for product, zoom in spec.grid.products.items():
            tiles = tiles_of[int(zoom)]
            logger.info("標高タイル: product=%s zoom=%d 道の通る%d枚 / 置き場 %s",
                        product, zoom, len(tiles), dem_tile_store.TILE_ROOT)
            started = time.perf_counter()
            counts = await _fetch_product(client, str(product), int(zoom), tiles)
            logger.info("完了 product=%s zoom=%d: %s / %.1f秒", product, zoom,
                        " / ".join(f"{k} {v:,}" for k, v in counts.items()), time.perf_counter() - started)


def _fetch_dem_tiles(spec: SourceSpec, profile: SourceProfile) -> None:
    asyncio.run(_fetch_products(spec))


register_fetch_only("gsi_dem_tile", grid=DemGrid,
                    fetcher=Fetcher(_fetch_dem_tiles, lambda: (dem_tile_store.TILE_ROOT,), after_ingest=True))

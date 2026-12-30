"""地理院の標高タイルの取得。**DB へは取り込まない**——置き場（`infrastructure/dem_tile_store.py`）のPNGを、読み手
（`infrastructure/dem_elevation.py`）が点ごとに直に引く。

**取るのは、取り込んだ道が通るタイルだけ**で、道の取込の後に取る（`ingest.py: Fetcher.after_ingest`）。標高を引く点は区間の断面の点
（道の上）なので、範囲を覆う全タイルを取ると、道の無い山や海のタイルが大半を占める。タイルの端の点は隣のタイルの画素を読むので、
道から1画素の内にあるタイルも取る。取った後に置き場に残る前のタイル（道が通らなくなったタイル）は、取得の入口が消す。

取得は**プロファイルが挙げた製品を、それぞれのズームで取る**。1つの製品が返したからといって他の製品を取りやめない。その製品に無い
タイル（404）は置かない。ほかの失敗は置かずに止まる。道の通るタイルがあるのに、どの製品も全部404で1枚も置けなければ（配信元の
URL の変更・配信の終了）、上流が1つも出さなかった取得（`NothingServed`）にする。

どの製品をどのズームで読むかはプロファイルが持ち、実装は持たない。
"""

import asyncio
import functools
from dataclasses import dataclass

import asyncpg
import httpx

from app.batch.common import NothingServed, asyncpg_dsn
from app.batch.ingest import Fetcher, register_fetch_only
from app.batch.source_adapters.gsi_tile_fetch import fetch_tiles, road_tiles
from app.batch.source_profile import SourceProfile, SourceSpec
from app.config import settings
from app.domain.gsi_tiles import GSI_TILE_SIZE_PX
from app.domain.region import WEB_MERCATOR_HALF_M
from app.infrastructure import dem_tile_store
from app.infrastructure.gsi_dem_png import gsi_dem_png_path


@dataclass(frozen=True)
class DemGrid:
    """`gsi_dem_tile`の`grid`。"""

    #: 配信元の製品名（`dem5a`等。`domain/gsi_tiles.py: PRODUCT_PRIORITY`から選ぶ）→ 読むズーム。ズームは配信元が公表する最大ズーム
    #: （`domain/gsi_tiles.py: DEM_PRODUCT_MAX_ZOOM`）にする。
    products: dict[str, int]


async def _fetch_products(spec: SourceSpec) -> None:
    conn = await asyncpg.connect(asyncpg_dsn(settings.database_url))
    try:
        tiles_of = {zoom: await road_tiles(conn, zoom, 2 * WEB_MERCATOR_HALF_M / 2**zoom / GSI_TILE_SIZE_PX)
                    for zoom in set(spec.grid.products.values())}
    finally:
        await conn.close()
    placed = 0
    async with httpx.AsyncClient() as client:
        for product, zoom in spec.grid.products.items():
            placed += await fetch_tiles(client, f"{product} z{zoom}", tiles_of[zoom],
                                        functools.partial(gsi_dem_png_path, product, zoom),
                                        functools.partial(dem_tile_store.write_tile, dem_tile_store.TILE_ROOT, product, zoom))
    if not placed and any(tiles_of.values()):
        raise NothingServed("道の通る標高のタイルが、どの製品も配信元に1枚もありません")


def _fetch_dem_tiles(spec: SourceSpec, profile: SourceProfile) -> None:
    asyncio.run(_fetch_products(spec))


register_fetch_only("gsi_dem_tile", grid=DemGrid,
                    fetcher=Fetcher(_fetch_dem_tiles, lambda: (dem_tile_store.TILE_ROOT,), after_ingest=True))

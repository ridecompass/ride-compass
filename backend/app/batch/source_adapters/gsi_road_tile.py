"""国土地理院の道路中心線のタイルの取得。**DB へは取り込まない**——置き場のファイルを、読み手（`infrastructure/road_centerline.py`）が
点ごとに直に引く。

取るのは、取り込んだ橋に掛かるタイルだけ（橋の端のまわりを見るので、橋から`MATCH_AROUND_END_M`の内に掛かるタイルを含む）。
"""

import asyncio

import asyncpg
import httpx

from app.batch.bridge_ends import MATCH_AROUND_END_M
from app.batch.common import asyncpg_dsn
from app.batch.ingest import Fetcher, register_fetch_only
from app.batch.source_adapters.gsi_tile_fetch import fetch_tiles, road_tiles
from app.batch.source_profile import NoFields, SourceProfile, SourceSpec
from app.config import settings
from app.domain.gsi_tiles import ROAD_CENTERLINE_PRODUCT, ROAD_CENTERLINE_ZOOM
from app.domain.material_sql import IS_BRIDGE_SQL
from app.infrastructure import road_centerline


async def _fetch() -> None:
    conn = await asyncpg.connect(asyncpg_dsn(settings.database_url))
    try:
        # Web Mercator の長さは、日本の緯度では地表の長さの1.5倍を越えない。
        tiles = await road_tiles(conn, ROAD_CENTERLINE_ZOOM, 1.5 * MATCH_AROUND_END_M, ways=IS_BRIDGE_SQL)
    finally:
        await conn.close()
    async with httpx.AsyncClient() as client:
        await fetch_tiles(client, ROAD_CENTERLINE_PRODUCT, tiles, road_centerline.tile_url_path, road_centerline.write_tile)


def _fetch_road_tiles(spec: SourceSpec, profile: SourceProfile) -> None:
    asyncio.run(_fetch())


register_fetch_only("gsi_road_tile", grid=NoFields,
                    fetcher=Fetcher(_fetch_road_tiles, lambda: (road_centerline.TILE_ROOT,), after_ingest=True))

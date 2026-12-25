"""国土地理院の道路中心線のタイルの取得。**DB へは取り込まない**——置き場のファイルを、読み手（`infrastructure/road_centerline.py`）が
点ごとに直に引く。

取るのは、取り込んだ橋・トンネルと、その`AROUND_STRUCTURES_M`以内に掛かるタイルだけ（構造物の端から先へ、構造物が続く所を見る）。
"""

import asyncio

import asyncpg
import httpx

from app.batch.common import NothingServed, asyncpg_dsn
from app.batch.ingest import Fetcher, register_fetch_only
from app.batch.source_adapters.gsi_tile_fetch import fetch_tiles, road_tiles
from app.batch.source_profile import NoFields, SourceProfile, SourceSpec
from app.config import settings
from app.domain.gsi_tiles import ROAD_CENTERLINE_PRODUCT, ROAD_CENTERLINE_ZOOM
from app.domain.material_sql import IS_BRIDGE_SQL, IS_TUNNEL_SQL
from app.infrastructure import road_centerline

#: 橋・トンネルのまわりの、タイルを取る距離（m）。端から先へ続く長さは、多摩の丘・奥多摩で99%が32m以内。
#: 置き場にタイルの無い所では、構造物はそこで終わると読む。
AROUND_STRUCTURES_M = 100


async def _fetch() -> None:
    conn = await asyncpg.connect(asyncpg_dsn(settings.database_url))
    try:
        # Web Mercator の長さは、日本の緯度では地表の長さの1.5倍を越えない。
        tiles = await road_tiles(conn, ROAD_CENTERLINE_ZOOM, 1.5 * AROUND_STRUCTURES_M, ways=f"({IS_BRIDGE_SQL}) OR ({IS_TUNNEL_SQL})")
    finally:
        await conn.close()
    async with httpx.AsyncClient() as client:
        placed = await fetch_tiles(client, ROAD_CENTERLINE_PRODUCT, tiles, road_centerline.tile_url_path, road_centerline.write_tile,
                                   road_centerline.readable)
    # 提供実験の配信は予告なく終わりうる。
    if tiles and not placed:
        raise NothingServed("橋・トンネルの近くの道路中心線のタイルが、配信元に1枚もありません")


def _fetch_road_tiles(spec: SourceSpec, profile: SourceProfile) -> None:
    asyncio.run(_fetch())


register_fetch_only("gsi_road_tile", grid=NoFields,
                    fetcher=Fetcher(_fetch_road_tiles, lambda: (road_centerline.TILE_ROOT,), after_ingest=True))

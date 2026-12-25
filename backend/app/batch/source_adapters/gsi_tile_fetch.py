"""取り込んだ道が通る地理院タイルを、配信元から取って置き場へ写す、取得の共通の手順。"""

import asyncio
import logging
import time
from collections.abc import Callable

import asyncpg
import httpx

from app.batch.common import PROGRESS_INTERVAL_SECONDS, format_progress
from app.domain.gsi_tiles import GSI_TILE_ORIGIN
from app.domain.region import WEB_MERCATOR_HALF_M
from app.infrastructure.source_models import WAYS_SOURCE_SQL

logger = logging.getLogger("ridecompass.ingest.gsi_tile_fetch")

#: 配信元へ並べてよい数の上限。公共サービスなので控えめにする。
_MAX_CONCURRENT = 8

#: 進捗を数えて出す区切りの枚数。
_CHUNK = _MAX_CONCURRENT * 8

_REQUEST_TIMEOUT = httpx.Timeout(connect=5.0, read=30.0, write=10.0, pool=10.0)


async def _fetch_tile(client: httpx.AsyncClient, path: str) -> bytes | None:
    """本文。無いタイル（404）は None。"""
    response = await client.get(f"{GSI_TILE_ORIGIN}/{path}", timeout=_REQUEST_TIMEOUT)
    if response.status_code == 404:
        return None
    response.raise_for_status()
    return response.content


async def fetch_tiles(client: httpx.AsyncClient, name: str, tiles: list[tuple[int, int]], path: Callable[[int, int], str],
                      write: Callable[[int, int, bytes], None], readable: Callable[[bytes], bool] | None = None) -> int:
    """`tiles`を取って`write`で置く。置いた数を返す。配信元に無いタイルは置かず、ほかの失敗は止まる。`name`はログに出す名前。
    `readable`を渡すと、置いたうちの読み手が読めない本文の枚数を完了の行に出す（読めない本文も置く）。"""
    counts = {"取得": 0, "区域外": 0} | ({"読めない": 0} if readable else {})
    semaphore = asyncio.Semaphore(_MAX_CONCURRENT)
    started = time.perf_counter()
    logger.info("地理院タイル %s: 道の通る%d枚", name, len(tiles))

    async def one(x: int, y: int) -> None:
        async with semaphore:
            fetched = await _fetch_tile(client, path(x, y))
        if fetched is None:
            counts["区域外"] += 1
        else:
            write(x, y, fetched)
            counts["取得"] += 1
            if readable and not readable(fetched):
                counts["読めない"] += 1

    last_report = started
    for start in range(0, len(tiles), _CHUNK):
        await asyncio.gather(*(one(x, y) for x, y in tiles[start:start + _CHUNK]))
        now = time.perf_counter()
        if now - last_report >= PROGRESS_INTERVAL_SECONDS:
            last_report = now
            logger.info("進捗 %s %s", name, format_progress(counts["取得"] + counts["区域外"], len(tiles), now - started, "枚"))
    logger.info("完了 %s: %s / %.1f秒", name, " / ".join(f"{k} {v:,}" for k, v in counts.items()), time.perf_counter() - started)
    return counts["取得"]


async def road_tiles(conn: asyncpg.Connection, zoom: int, margin_m: float, *, ways: str = "true") -> list[tuple[int, int]]:
    """ズーム`zoom`で、道の形（Web Mercator）から`margin_m`（Web Mercator の長さ）の内に掛かるタイルの (x, y)。`ways`は道を選ぶSQLの条件
    （別名`w`の道の生データの行に当てる）。"""
    return [(r["x"], r["y"]) for r in await conn.fetch(f"""
SELECT DISTINCT x, y
FROM (SELECT ST_Transform(w.geom, 3857) AS g FROM {WAYS_SOURCE_SQL} w WHERE {ways}) r
CROSS JOIN LATERAL generate_series(floor((ST_XMin(r.g) - $2 + {WEB_MERCATOR_HALF_M}) / $3)::int,
                                   floor((ST_XMax(r.g) + $2 + {WEB_MERCATOR_HALF_M}) / $3)::int) x
CROSS JOIN LATERAL generate_series(floor(({WEB_MERCATOR_HALF_M} - ST_YMax(r.g) - $2) / $3)::int,
                                   floor(({WEB_MERCATOR_HALF_M} - ST_YMin(r.g) + $2) / $3)::int) y
WHERE ST_Intersects(r.g, ST_Expand(ST_TileEnvelope($1, x, y), $2))
ORDER BY x, y
""", zoom, margin_m, 2 * WEB_MERCATOR_HALF_M / 2**zoom)]

"""区間ごとに、入っている入場料の要る園の敷地（`edge_premises`）を書く。

区間の線のうち敷地の面の内側にある長さが、区間の長さの`domain/premises.py: INSIDE_SHARE`を超える区間を、敷地の中の区間とする。
自転車で通れると書かれた道（`domain/premises.py: bicycle_allowed_sql`）の区間は入れない。いくつもの敷地に入る区間は、内側の長さの
一番長い敷地を持つ。
"""

import logging

import asyncpg

from app.batch.common import affected_rows
from app.domain.premises import INSIDE_SHARE, bicycle_allowed_sql
from app.infrastructure.source_models import OSM_PREMISES_SOURCE_SQL, ways_lookup_sql

logger = logging.getLogger("ridecompass.derive_premises")

_INSERT_SQL = f"""
INSERT INTO edge_premises (osm_way_id, segment_index, premises_key)
SELECT DISTINCT ON (e.osm_way_id, e.segment_index) e.osm_way_id, e.segment_index, p.premises_key
FROM {OSM_PREMISES_SOURCE_SQL} p
JOIN road_edges e ON e.geom && p.geom AND ST_Intersects(e.geom, p.geom)
CROSS JOIN LATERAL (SELECT ST_Length(ST_Intersection(e.geom, p.geom)::geography) AS inside_m) i
JOIN LATERAL {ways_lookup_sql("e.osm_way_id")} w ON true
WHERE i.inside_m > {INSIDE_SHARE} * e.distance_m AND NOT {bicycle_allowed_sql("w.tags")}
ORDER BY e.osm_way_id, e.segment_index, i.inside_m DESC, p.premises_key
"""


async def derive(conn: asyncpg.Connection) -> None:
    async with conn.transaction():
        await conn.execute("TRUNCATE edge_premises")
        edges = affected_rows(await conn.execute(_INSERT_SQL))
        premises = await conn.fetchval(f"SELECT count(*) FROM {OSM_PREMISES_SOURCE_SQL} p")
    logger.info("取り込んだ入場料の要る園の敷地 %d件の中にある区間: %d本", premises, edges)

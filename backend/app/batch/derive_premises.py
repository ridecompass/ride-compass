"""区間ごとに、通り抜けられない施設の敷地（`edge_premises`）を書く。

区間の線のうち敷地の面の内側にある長さが、区間の長さの`domain/premises.py: INSIDE_SHARE`を超える区間を、敷地の中の区間とする。
敷地の中でも外さない道（`domain/premises.py: through_road_sql`）の区間は入れない。いくつもの敷地に入る区間は、有料の敷地、無ければ
面の一番小さい敷地で決め、それが通り抜けられる敷地なら入れない。
"""

import logging

import asyncpg

from app.batch.common import affected_rows
from app.domain.premises import INSIDE_SHARE, open_kind_sql, paid_sql, through_road_sql
from app.infrastructure.source_models import OSM_PREMISES_SOURCE_SQL, ways_lookup_sql

logger = logging.getLogger("ridecompass.derive_premises")

_INSERT_SQL = f"""
INSERT INTO edge_premises (osm_way_id, segment_index, premises_key)
SELECT osm_way_id, segment_index, premises_key FROM (
    SELECT DISTINCT ON (e.osm_way_id, e.segment_index) e.osm_way_id, e.segment_index, p.premises_key,
           {paid_sql("p.tags")} OR NOT {open_kind_sql("p.tags")} AS closed
    FROM {OSM_PREMISES_SOURCE_SQL} p
    JOIN road_edges e ON e.geom && p.geom AND ST_Intersects(e.geom, p.geom)
    JOIN LATERAL {ways_lookup_sql("e.osm_way_id")} w ON true
    WHERE NOT {through_road_sql("w.highway", "w.tags")}
      AND ST_Length(ST_Intersection(e.geom, p.geom)::geography) > {INSIDE_SHARE} * e.distance_m
    ORDER BY e.osm_way_id, e.segment_index, {paid_sql("p.tags")} DESC, ST_Area(p.geom), p.premises_key
) decided
WHERE closed
"""


async def derive(conn: asyncpg.Connection) -> None:
    async with conn.transaction():
        await conn.execute("TRUNCATE edge_premises")
        edges = affected_rows(await conn.execute(_INSERT_SQL))
        premises = await conn.fetchval(f"SELECT count(*) FROM {OSM_PREMISES_SOURCE_SQL} p")
    logger.info("取り込んだ施設の敷地 %d件のうち、通り抜けられない敷地の中にある区間: %d本", premises, edges)

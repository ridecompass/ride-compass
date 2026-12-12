"""道ごとに、入っている自転車ルートの関係（`way_bicycle_routes`）を書く。

関係に入った道は、関係のメンバーの並びにある道（種類`w`）で、役割は問わない。関係のメンバーの関係（入れ子のルート）はたどらない。
道路網に入らない道は行を持たない。

1本の道が2つ以上の関係に入るとき、種類（`network`）は一番広いものを、元の綴りのまま持つ（広い順は
`domain/material_value_labels.py: BICYCLE_ROUTE_NETWORK_VALUE_LABELS`の並びで、大文字と小文字は区別しない。並びに無い値は
その後ろで、綴りの順）。国のルートは幹線の車道の路肩を通ることが多く、広い種類ほど地元のルートと別の重さを付けたいので、
重なった道では広い側の性質が勝つ。名前は1つに絞らず、全部の関係の名前を種類の広い順・同じ種類の中は綴りの順につなぐ
（地元のルートの名前を、重なる国のルートの名前で隠さない）。
"""

import logging

import asyncpg

from app.batch.common import affected_rows
from app.domain.material_sql import sql_literals
from app.domain.material_value_labels import BICYCLE_ROUTE_NETWORK_VALUE_LABELS
from app.infrastructure.source_models import OSM_BICYCLE_ROUTES_SOURCE_SQL

logger = logging.getLogger("ridecompass.derive_bicycle_routes")

#: 名前をつなぐ区切り。
NAME_SEPARATOR = " / "

_INSERT_SQL = f"""
INSERT INTO way_bicycle_routes (osm_way_id, route_relation_ids, route_network, route_name)
WITH members AS (
  SELECT DISTINCT (m->>2)::bigint AS osm_way_id, r.relation_id,
         nullif(btrim(r.tags->>'network'), '') AS network, nullif(btrim(r.tags->>'name'), '') AS name
  FROM {OSM_BICYCLE_ROUTES_SOURCE_SQL} r CROSS JOIN LATERAL jsonb_array_elements(r.members::jsonb) m
  WHERE m->>0 = 'w'
),
ranked AS (
  SELECT m.*, coalesce(array_position(ARRAY[{sql_literals(BICYCLE_ROUTE_NETWORK_VALUE_LABELS)}], lower(m.network)),
                     {len(BICYCLE_ROUTE_NETWORK_VALUE_LABELS) + 1}) AS rank
  FROM members m JOIN road_ways USING (osm_way_id)
),
names AS (
  SELECT osm_way_id, string_agg(name, '{NAME_SEPARATOR}' ORDER BY rank, name) AS route_name
  FROM (SELECT osm_way_id, name, min(rank) AS rank FROM ranked WHERE name IS NOT NULL GROUP BY osm_way_id, name) n
  GROUP BY osm_way_id
)
SELECT r.osm_way_id, array_agg(DISTINCT r.relation_id ORDER BY r.relation_id),
       (array_agg(r.network ORDER BY r.rank, r.network) FILTER (WHERE r.network IS NOT NULL))[1], n.route_name
FROM ranked r LEFT JOIN names n USING (osm_way_id)
GROUP BY r.osm_way_id, n.route_name
"""


async def derive(conn: asyncpg.Connection) -> None:
    async with conn.transaction():
        await conn.execute("TRUNCATE way_bicycle_routes")
        ways = affected_rows(await conn.execute(_INSERT_SQL))
        relations = await conn.fetchval(f"SELECT count(*) FROM {OSM_BICYCLE_ROUTES_SOURCE_SQL} r")
    logger.info("自転車ルートの関係 %d件に入った道路網の道: %d本", relations, ways)

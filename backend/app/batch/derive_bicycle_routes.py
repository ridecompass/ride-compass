"""道ごとに、入っている自転車ルートの関係（`way_bicycle_routes`）を書く。

関係に入った道は、関係のメンバーの並びにある道（種類`w`）で、役割は問わない。関係のメンバーの関係（入れ子のルート）はたどらない。
道路網に入らない道は行を持たない。

1本の道が2つ以上の関係に入るとき、種類（`network`）は一番広いものを持つ（広い順は
`domain/material_value_labels.py: BICYCLE_ROUTE_NETWORK_VALUE_LABELS`の並びで、並びに無い値はその後ろで綴りの順）。国のルートは
幹線の車道の路肩を通ることが多く、広い種類ほど地元のルートと別の重さを付けたいので、重なった道では広い側の性質が勝つ。種類は前後の
空白を落として小文字にそろえて持ち、区分の条件と値の名前が綴りの揺れで割れないようにする（元の綴りは生データのタグに残る）。
名前は1つに絞らず、関係ごとに関係の id と同じ並びで持つ。名前は区分の条件に使うと、重なった区間（名前の付いた関係が2つ以上の道）を
落とすので材料にせず、どのルートの区間かを引くためにだけ持つ。
"""

import logging

import asyncpg

from app.batch.common import affected_rows
from app.domain.material_sql import sql_literals
from app.domain.material_value_labels import BICYCLE_ROUTE_NETWORK_VALUE_LABELS
from app.infrastructure.source_models import OSM_BICYCLE_ROUTES_SOURCE_SQL

logger = logging.getLogger("ridecompass.derive_bicycle_routes")

_INSERT_SQL = f"""
INSERT INTO way_bicycle_routes (osm_way_id, route_relation_ids, route_network, route_names)
WITH members AS (
  SELECT DISTINCT (m->>2)::bigint AS osm_way_id, r.relation_id,
         nullif(lower(btrim(r.tags->>'network')), '') AS network, nullif(btrim(r.tags->>'name'), '') AS name
  FROM {OSM_BICYCLE_ROUTES_SOURCE_SQL} r CROSS JOIN LATERAL jsonb_array_elements(r.members::jsonb) m
  WHERE m->>0 = 'w'
),
ranked AS (
  SELECT m.*, coalesce(array_position(ARRAY[{sql_literals(BICYCLE_ROUTE_NETWORK_VALUE_LABELS)}], m.network),
                     {len(BICYCLE_ROUTE_NETWORK_VALUE_LABELS) + 1}) AS rank
  FROM members m JOIN road_ways USING (osm_way_id)
)
SELECT osm_way_id, array_agg(relation_id ORDER BY relation_id),
       (array_agg(network ORDER BY rank, network) FILTER (WHERE network IS NOT NULL))[1],
       array_agg(name ORDER BY relation_id)
FROM ranked
GROUP BY osm_way_id
"""


async def derive(conn: asyncpg.Connection) -> None:
    async with conn.transaction():
        await conn.execute("TRUNCATE way_bicycle_routes")
        ways = affected_rows(await conn.execute(_INSERT_SQL))
        relations = await conn.fetchval(f"SELECT count(*) FROM {OSM_BICYCLE_ROUTES_SOURCE_SQL} r")
    logger.info("自転車ルートの関係 %d件に入った道路網の道: %d本", relations, ways)

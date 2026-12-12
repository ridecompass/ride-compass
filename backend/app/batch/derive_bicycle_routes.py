"""道ごとに、入っている自転車ルートの関係（`way_bicycle_routes`）を書く。

ルート・ルートの一部・道の「自分のルート」・「束ねる親」は`domain/bicycle_routes.py`の決まりのとおりで、道の値は次のとおり。
道路網に入らない道は行を持たない。

- 関係の id・名前: 自分のルートと束ねる親の全部（id の昇順で、名前は id と同じ並び。名前の無い関係の要素は値が無い）。
- 乗り物（自転車・MTB）: 自分のルートの値の和。束ねる親からは受け継がない——区間は自分の乗り物を持つ別のルートである。
- 種類（`network`）: 自分のルートと束ねる親の全部の中で一番広いもの（広い順は
  `domain/material_value_labels.py: BICYCLE_ROUTE_NETWORK_VALUE_LABELS`の並びで、並びに無い値はその後ろで綴りの順）。全国の
  ルートが superroute で描かれ、種類を親だけが持つときも取りこぼさない。前後の空白を落として小文字にそろえて持ち、区分の条件と値の
  名前が綴りの揺れで割れないようにする（元の綴りは生データのタグに残る）。

道を持つメンバーの役割は問わない（向きや本線との関係を表すが、どれもルートの一部である。
https://wiki.openstreetmap.org/wiki/Tag:route%3Dbicycle ）。名前は区分の条件に使うと、重なった区間（名前の付いた関係が2つ以上の
道）を落とすので材料にせず、どのルートの区間かを引くためにだけ持つ。
"""

import logging

import asyncpg

from app.batch.common import affected_rows
from app.domain.bicycle_routes import BICYCLE, MTB, ROUTE_TAG, route_part_sql, route_sql
from app.domain.material_sql import sql_literals
from app.domain.material_value_labels import BICYCLE_ROUTE_NETWORK_VALUE_LABELS
from app.infrastructure.source_models import OSM_BICYCLE_ROUTES_SOURCE_SQL

logger = logging.getLogger("ridecompass.derive_bicycle_routes")

_INSERT_SQL = f"""
INSERT INTO way_bicycle_routes (osm_way_id, route_relation_ids, route_network, route_names, in_bicycle_route, in_mtb_route)
WITH RECURSIVE relations AS (
  SELECT relation_id, members::jsonb AS members, tags->>'{ROUTE_TAG}' AS route, {route_sql("tags")} AS is_route,
         {route_part_sql("tags")} AS part, nullif(lower(btrim(tags->>'network')), '') AS network,
         nullif(btrim(tags->>'name'), '') AS name
  FROM {OSM_BICYCLE_ROUTES_SOURCE_SQL} r
),
member_relations AS (
  SELECT r.relation_id AS parent_id, c.relation_id AS child_id, c.part
  FROM relations r CROSS JOIN LATERAL jsonb_array_elements(r.members) m JOIN relations c ON c.relation_id = (m->>2)::bigint
  WHERE m->>0 = 'r'
),
-- ルートごとに、自分と、ルートの一部をたどった先の関係。UNION が同じ組を2回足さないので輪でも止まる。
parts (route_id, part_id) AS (
  SELECT relation_id, relation_id FROM relations WHERE is_route
  UNION
  SELECT p.route_id, mr.child_id FROM parts p JOIN member_relations mr ON mr.parent_id = p.part_id AND mr.part
),
-- ルートごとに、自分と束ねる親（自分を、自分か一部の子に持つルートを上へたどったもの）。UNION で輪でも止まる。
holders (route_id, holder_id) AS (
  SELECT relation_id, relation_id FROM relations WHERE is_route
  UNION
  SELECT h.route_id, p.route_id
  FROM holders h JOIN member_relations mr ON mr.child_id = h.holder_id JOIN parts p ON p.part_id = mr.parent_id
),
way_routes AS (
  SELECT DISTINCT w.osm_way_id, w.route_id
  FROM (
    SELECT (m->>2)::bigint AS osm_way_id, p.route_id
    FROM parts p JOIN relations r ON r.relation_id = p.part_id CROSS JOIN LATERAL jsonb_array_elements(r.members) m
    WHERE m->>0 = 'w'
  ) w JOIN road_ways USING (osm_way_id)
),
way_holders AS (
  SELECT DISTINCT w.osm_way_id, h.holder_id FROM way_routes w JOIN holders h USING (route_id)
)
SELECT k.osm_way_id, h.ids, h.network, h.names, k.bicycle, k.mtb
FROM (
  SELECT w.osm_way_id, bool_or(r.route = '{BICYCLE}') AS bicycle, bool_or(r.route = '{MTB}') AS mtb
  FROM way_routes w JOIN relations r ON r.relation_id = w.route_id
  GROUP BY w.osm_way_id
) k
JOIN (
  SELECT wh.osm_way_id, array_agg(wh.holder_id ORDER BY wh.holder_id) AS ids, array_agg(r.name ORDER BY wh.holder_id) AS names,
         (array_agg(r.network ORDER BY coalesce(array_position(ARRAY[{sql_literals(BICYCLE_ROUTE_NETWORK_VALUE_LABELS)}],
                                                               r.network), {len(BICYCLE_ROUTE_NETWORK_VALUE_LABELS) + 1}),
                               r.network) FILTER (WHERE r.network IS NOT NULL))[1] AS network
  FROM way_holders wh JOIN relations r ON r.relation_id = wh.holder_id
  GROUP BY wh.osm_way_id
) h USING (osm_way_id)
"""


async def derive(conn: asyncpg.Connection) -> None:
    async with conn.transaction():
        await conn.execute("TRUNCATE way_bicycle_routes")
        ways = affected_rows(await conn.execute(_INSERT_SQL))
        relations = await conn.fetchval(f"SELECT count(*) FROM {OSM_BICYCLE_ROUTES_SOURCE_SQL} r")
    logger.info("取り込んだ関係（ルートの一部になりうる関係を含む） %d件から、自転車ルートに入った道路網の道: %d本", relations, ways)

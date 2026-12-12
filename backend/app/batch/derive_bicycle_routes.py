"""道ごとに、入っている自転車ルートの関係（`way_bicycle_routes`）を書く。

ルートは、乗り物（`route`か`proposed:route`）を持つ関係のうち、`route`が自転車・MTB か、`proposed:route`を持つものである——どの
乗り物の関係を採るかは取込の条件（プロファイルの`rows.any_of`）だけが決め、派生は取り込んだ関係を信じて、`route`の値は今ある
自転車ルートと MTB のルートを分けるためにだけ読む。ルートに入った道は、ルートのメンバーの並びにある道（種類`w`）と、ルートの一部の子
（`domain/bicycle_routes.py: is_route_part`）をたどった先の道で、役割は問わない——役割は向き（`forward`等）や本線との関係
（`alternative`等）を表すが、どれも標識のあるルートの一部である（https://wiki.openstreetmap.org/wiki/Tag:route%3Dbicycle ）。
同じ関係を2回たどらないので、関係が輪になっていても止まる。道路網に入らない道は行を持たない。

道は、どの性質のルートに入るかを分けて持つ: 今ある自転車ルート（`route=bicycle`）、今ある MTB のルート（`route=mtb`。山道を走る
ためのルートで、ふつうの自転車のルートとは分ける。https://wiki.openstreetmap.org/wiki/Tag:route%3Dmtb ）、計画中のルート（まだ
標識が無い。https://wiki.openstreetmap.org/wiki/Key:state ）。計画中は、乗り物を接頭辞の`proposed:route`でだけ持つルートと、
ルートから道までの道筋のどこかの関係が`state=proposed`のもの（計画中のルートの下の迂回の区間も計画中のまま）で、同じ部分に
いくつもの道筋で届けば、どれか1つが計画中なら計画中とする。`state`のほかの値（迂回・別ルート等）は今あるルートに数える。

区間のルートを親のルート（superroute 等）が束ねるとき、区間の道は親のルートにも入り、関係の id と名前には親も入る
（https://wiki.openstreetmap.org/wiki/Relation:superroute ）。性質（今あるか・計画中か・乗り物）は親から受け継がない——区間は
自分の乗り物を持つ別のルートで、計画中の区間が今あるルートに化けないようにする。

今ある自転車ルートの道の種類（`network`）は、その道を持つルートと、それを束ねる親のルートの種類のうち一番広いものである（広い順は
`domain/material_value_labels.py: BICYCLE_ROUTE_NETWORK_VALUE_LABELS`の並びで、並びに無い値はその後ろで綴りの順）。superroute
は区間と違う種類を持てる（国をまたぐ superroute の区間が国のルート等）。国のルートは幹線の車道の路肩を通ることが多く、広い種類ほど
地元のルートと別の重さを付けたいので、重なった道では広い側が勝つ。種類は前後の空白を落として小文字にそろえて持ち、区分の条件と値の
名前が綴りの揺れで割れないようにする（元の綴りは生データのタグに残る）。名前は1つに絞らず、関係ごとに関係の id と同じ並びで持つ。
名前は区分の条件に使うと、重なった区間（名前の付いた関係が2つ以上の道）を落とすので材料にせず、どのルートの区間かを引くためにだけ
持つ。
"""

import logging

import asyncpg

from app.batch.common import affected_rows
from app.domain.bicycle_routes import BICYCLE, MTB, PROPOSED_ROUTE_TAG, ROUTE_TAG, route_part_sql
from app.domain.material_sql import sql_literals
from app.domain.material_value_labels import BICYCLE_ROUTE_NETWORK_VALUE_LABELS
from app.infrastructure.source_models import OSM_BICYCLE_ROUTES_SOURCE_SQL

logger = logging.getLogger("ridecompass.derive_bicycle_routes")

_VEHICLES = sql_literals((BICYCLE, MTB))

_INSERT_SQL = f"""
INSERT INTO way_bicycle_routes (osm_way_id, route_relation_ids, route_network, route_names,
                                in_bicycle_route, in_mtb_route, in_proposed_route)
WITH RECURSIVE relations AS (
  SELECT relation_id, members::jsonb AS members, tags->>'{ROUTE_TAG}' AS route, tags->>'{PROPOSED_ROUTE_TAG}' AS proposed_route,
         coalesce(tags->>'state' = 'proposed', false) AS proposed, nullif(lower(btrim(tags->>'network')), '') AS network,
         nullif(btrim(tags->>'name'), '') AS name, {route_part_sql("tags")} AS part
  FROM {OSM_BICYCLE_ROUTES_SOURCE_SQL} r
),
routes AS (
  SELECT relation_id, CASE WHEN route IN ({_VEHICLES}) THEN route END AS vehicle,
         coalesce(route NOT IN ({_VEHICLES}), true) AS planned
  FROM relations WHERE route IN ({_VEHICLES}) OR proposed_route IS NOT NULL
),
member_relations AS (
  SELECT r.relation_id AS parent_id, c.relation_id AS child_id, c.part, c.proposed
  FROM relations r CROSS JOIN LATERAL jsonb_array_elements(r.members) m JOIN relations c ON c.relation_id = (m->>2)::bigint
  WHERE m->>0 = 'r'
),
-- ルートごとに、自分と、ルートの一部の子をたどった先の関係と、そこまでの道筋に state=proposed があるか。UNION が同じ組を
-- 2回足さないので輪でも止まる（組の数は部分ごとに2つまで）。
paths (route_id, part_id, proposed) AS (
  SELECT r.relation_id, r.relation_id, rel.proposed FROM routes r JOIN relations rel USING (relation_id)
  UNION
  SELECT p.route_id, mr.child_id, p.proposed OR mr.proposed
  FROM paths p JOIN member_relations mr ON mr.parent_id = p.part_id AND mr.part
),
parts AS (
  SELECT route_id, part_id, bool_or(proposed) AS proposed FROM paths GROUP BY route_id, part_id
),
-- ルートごとに、自分と、それを区間として束ねる親のルートを上へたどったもの。UNION で輪でも止まる。
holders (route_id, holder_id) AS (
  SELECT relation_id, relation_id FROM routes
  UNION
  SELECT h.route_id, p.route_id
  FROM holders h JOIN member_relations mr ON mr.child_id = h.holder_id JOIN parts p ON p.part_id = mr.parent_id
),
kinds AS (
  SELECT DISTINCT w.osm_way_id, w.route_id,
         coalesce(r.vehicle = '{BICYCLE}', false) AND NOT (r.planned OR w.proposed) AS bicycle,
         coalesce(r.vehicle = '{MTB}', false) AND NOT (r.planned OR w.proposed) AS mtb,
         r.planned OR w.proposed AS proposed
  FROM (
    SELECT (m->>2)::bigint AS osm_way_id, p.route_id, p.proposed
    FROM parts p JOIN relations rel ON rel.relation_id = p.part_id CROSS JOIN LATERAL jsonb_array_elements(rel.members) m
    WHERE m->>0 = 'w'
  ) w JOIN routes r ON r.relation_id = w.route_id JOIN road_ways USING (osm_way_id)
),
way_holders AS (
  SELECT k.osm_way_id, h.holder_id, bool_or(k.bicycle) AS bicycle
  FROM kinds k JOIN holders h USING (route_id)
  GROUP BY k.osm_way_id, h.holder_id
)
SELECT k.osm_way_id, h.ids, h.network, h.names, k.bicycle, k.mtb, k.proposed
FROM (
  SELECT osm_way_id, bool_or(bicycle) AS bicycle, bool_or(mtb) AS mtb, bool_or(proposed) AS proposed
  FROM kinds GROUP BY osm_way_id
) k
JOIN (
  SELECT wh.osm_way_id, array_agg(wh.holder_id ORDER BY wh.holder_id) AS ids, array_agg(r.name ORDER BY wh.holder_id) AS names,
         (array_agg(r.network ORDER BY coalesce(array_position(ARRAY[{sql_literals(BICYCLE_ROUTE_NETWORK_VALUE_LABELS)}],
                                                               r.network), {len(BICYCLE_ROUTE_NETWORK_VALUE_LABELS) + 1}),
                               r.network) FILTER (WHERE wh.bicycle AND r.network IS NOT NULL))[1] AS network
  FROM way_holders wh JOIN relations r ON r.relation_id = wh.holder_id
  GROUP BY wh.osm_way_id
) h USING (osm_way_id)
"""


async def derive(conn: asyncpg.Connection) -> None:
    async with conn.transaction():
        await conn.execute("TRUNCATE way_bicycle_routes")
        ways = affected_rows(await conn.execute(_INSERT_SQL))
        relations = await conn.fetchval(f"SELECT count(*) FROM {OSM_BICYCLE_ROUTES_SOURCE_SQL} r")
    logger.info("取り込んだ関係（入れ子の子を含む） %d件から、自転車ルートに入った道路網の道: %d本", relations, ways)

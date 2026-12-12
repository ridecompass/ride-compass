"""道ごとに、入っている自転車ルートの関係（`way_bicycle_routes`）を書く。

ルートは、乗り物（`route`か`proposed:route`）が自転車・MTB の関係である。ルートに入った道は、ルートのメンバーの並びにある道
（種類`w`）と、ルートの一部の子（`domain/bicycle_routes.py: is_route_part`）をたどった先の道で、役割は問わない——役割は向き
（`forward`等）や本線との関係（`alternative`等）を表すが、どれも標識のあるルートの一部である
（https://wiki.openstreetmap.org/wiki/Tag:route%3Dbicycle ）。同じ関係を2回たどらないので、関係が輪になっていても止まる。
道路網に入らない道は行を持たない。

道は、どの性質のルートに入るかを分けて持つ: 今ある自転車ルート（`route=bicycle`）、今ある MTB のルート（`route=mtb`。山道を走る
ためのルートで、ふつうの自転車のルートとは分ける。https://wiki.openstreetmap.org/wiki/Tag:route%3Dmtb ）、計画中のルート
（`state=proposed`の自転車・MTB のルートか、接頭辞の`proposed:route`が自転車・MTB のもの。まだ標識が無い。
https://wiki.openstreetmap.org/wiki/Key:state ）。`state`は道に一番近い関係のもの（ルートの一部の子が持てば子の値）を読み、ほかの
値（迂回・別ルート等）は今あるルートに数える。タグの値は、取込が関係を採る条件（プロファイルの`rows.any_of`。値の完全一致）と
同じく、綴りのまま比べる。

区間のルートを親のルート（superroute 等）が束ねるとき、区間の道は親のルートにも入る: 関係の id と名前には親も入り、区間が種類
（`network`）を持たなければ一番近い親の種類を使う（superroute は区間と同じ種類のタグを持ち、区間は種類を省くことがある。
https://wiki.openstreetmap.org/wiki/Relation:superroute ）。性質（今あるか・計画中か・乗り物）は親から受け継がない——区間は自分の
乗り物を持つ別のルートで、計画中の区間が今あるルートに化けないようにする。

1本の道が今ある自転車ルートの2つ以上に入るとき、種類は一番広いものを持つ（広い順は
`domain/material_value_labels.py: BICYCLE_ROUTE_NETWORK_VALUE_LABELS`の並びで、並びに無い値はその後ろで綴りの順）。国のルートは
幹線の車道の路肩を通ることが多く、広い種類ほど地元のルートと別の重さを付けたいので、重なった道では広い側の性質が勝つ。種類は前後の
空白を落として小文字にそろえて持ち、区分の条件と値の名前が綴りの揺れで割れないようにする（元の綴りは生データのタグに残る）。
名前は1つに絞らず、関係ごとに関係の id と同じ並びで持つ。名前は区分の条件に使うと、重なった区間（名前の付いた関係が2つ以上の道）を
落とすので材料にせず、どのルートの区間かを引くためにだけ持つ。
"""

import logging

import asyncpg

from app.batch.common import affected_rows
from app.domain.bicycle_routes import route_part_sql
from app.domain.material_sql import sql_literals
from app.domain.material_value_labels import BICYCLE_ROUTE_NETWORK_VALUE_LABELS
from app.infrastructure.source_models import OSM_BICYCLE_ROUTES_SOURCE_SQL

logger = logging.getLogger("ridecompass.derive_bicycle_routes")

_INSERT_SQL = f"""
INSERT INTO way_bicycle_routes (osm_way_id, route_relation_ids, route_network, route_names,
                                in_bicycle_route, in_mtb_route, in_proposed_route)
WITH RECURSIVE relations AS (
  SELECT relation_id, members::jsonb AS members, tags->>'route' AS route, tags->>'proposed:route' AS proposed_route,
         tags->>'state' AS state, nullif(lower(btrim(tags->>'network')), '') AS network,
         nullif(btrim(tags->>'name'), '') AS name, {route_part_sql("tags")} AS part
  FROM {OSM_BICYCLE_ROUTES_SOURCE_SQL} r
),
routes AS (
  SELECT * FROM relations WHERE route IN ('bicycle', 'mtb') OR proposed_route IN ('bicycle', 'mtb')
),
member_relations AS (
  SELECT r.relation_id AS parent_id, c.relation_id AS child_id, c.part, c.state
  FROM relations r CROSS JOIN LATERAL jsonb_array_elements(r.members) m JOIN relations c ON c.relation_id = (m->>2)::bigint
  WHERE m->>0 = 'r'
),
-- ルートごとに、自分と、ルートの一部の子をたどった先の関係と、道に一番近い state。UNION が同じ組を2回足さないので輪でも止まる。
parts (route_id, part_id, state) AS (
  SELECT relation_id, relation_id, state FROM routes
  UNION
  SELECT p.route_id, mr.child_id, coalesce(mr.state, p.state)
  FROM parts p JOIN member_relations mr ON mr.parent_id = p.part_id AND mr.part
),
-- ルートごとに、自分と、それを区間として束ねる親のルートを上へたどったもの（近い順の深さ）。
holders (route_id, holder_id, depth, path) AS (
  SELECT relation_id, relation_id, 0, ARRAY[relation_id] FROM routes
  UNION ALL
  SELECT h.route_id, p.route_id, h.depth + 1, h.path || p.route_id
  FROM holders h JOIN member_relations mr ON mr.child_id = h.holder_id JOIN parts p ON p.part_id = mr.parent_id
  WHERE p.route_id <> ALL(h.path)
),
route_networks AS (
  SELECT DISTINCT ON (h.route_id) h.route_id, r.network
  FROM holders h JOIN relations r ON r.relation_id = h.holder_id
  WHERE r.network IS NOT NULL
  ORDER BY h.route_id, h.depth, r.network
),
way_routes AS (
  SELECT DISTINCT (m->>2)::bigint AS osm_way_id, p.route_id, p.state
  FROM parts p JOIN relations r ON r.relation_id = p.part_id CROSS JOIN LATERAL jsonb_array_elements(r.members) m
  WHERE m->>0 = 'w'
),
kinds AS (
  SELECT w.osm_way_id, w.route_id, n.network,
         coalesce(r.route = 'bicycle' AND w.state IS DISTINCT FROM 'proposed', false) AS bicycle,
         coalesce(r.route = 'mtb' AND w.state IS DISTINCT FROM 'proposed', false) AS mtb,
         coalesce(r.route IN ('bicycle', 'mtb') AND w.state = 'proposed', false)
           OR coalesce(r.proposed_route IN ('bicycle', 'mtb'), false) AS proposed,
         coalesce(array_position(ARRAY[{sql_literals(BICYCLE_ROUTE_NETWORK_VALUE_LABELS)}], n.network),
                  {len(BICYCLE_ROUTE_NETWORK_VALUE_LABELS) + 1}) AS rank
  FROM way_routes w JOIN routes r ON r.relation_id = w.route_id LEFT JOIN route_networks n USING (route_id)
  JOIN road_ways USING (osm_way_id)
),
way_holders AS (
  SELECT DISTINCT k.osm_way_id, h.holder_id, r.name
  FROM kinds k JOIN holders h USING (route_id) JOIN relations r ON r.relation_id = h.holder_id
)
SELECT k.osm_way_id, h.ids, k.network, h.names, k.bicycle, k.mtb, k.proposed
FROM (
  SELECT osm_way_id, (array_agg(network ORDER BY rank, network) FILTER (WHERE bicycle AND network IS NOT NULL))[1] AS network,
         bool_or(bicycle) AS bicycle, bool_or(mtb) AS mtb, bool_or(proposed) AS proposed
  FROM kinds GROUP BY osm_way_id
) k
JOIN (
  SELECT osm_way_id, array_agg(holder_id ORDER BY holder_id) AS ids, array_agg(name ORDER BY holder_id) AS names
  FROM way_holders GROUP BY osm_way_id
) h USING (osm_way_id)
"""


async def derive(conn: asyncpg.Connection) -> None:
    async with conn.transaction():
        await conn.execute("TRUNCATE way_bicycle_routes")
        ways = affected_rows(await conn.execute(_INSERT_SQL))
        relations = await conn.fetchval(f"SELECT count(*) FROM {OSM_BICYCLE_ROUTES_SOURCE_SQL} r")
    logger.info("取り込んだ関係（入れ子の子を含む） %d件から、自転車ルートに入った道路網の道: %d本", relations, ways)

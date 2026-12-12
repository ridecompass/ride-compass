"""道ごとに、入っている自転車ルートの関係（`way_bicycle_routes`）を書く。

関係に入った道は、関係のメンバーの並びにある道（種類`w`）と、性質のタグ（`domain/bicycle_routes.py: ROUTE_NATURE_TAGS`）を
持たないメンバーの関係（入れ子。区間を束ねる superroute の下で道を束ねるだけの関係）をたどった先の道で、役割は問わない——役割は
向き（`forward`等）や本線との関係（`alternative`等）を表すが、どれも標識のあるルートの一部である
（https://wiki.openstreetmap.org/wiki/Tag:route%3Dbicycle ）。性質のタグを持つ子は親の性質を受け継がない別のルートで、たどりを
そこで止め、その子が自分でルートなら自分の行で数える。同じ関係を2回たどらないので、関係が輪になっていても止まる。道路網に入らない
道は行を持たない。

道は、どの性質のルートに入るかを分けて持つ: 今ある自転車ルート（`route=bicycle`）、今ある MTB のルート（`route=mtb`。山道を走る
ためのルートで、ふつうの自転車のルートとは分ける。https://wiki.openstreetmap.org/wiki/Tag:route%3Dmtb ）、計画中のルート
（`state=proposed`の自転車・MTB のルートか、接頭辞の`proposed:route`が自転車・MTB のもの。まだ標識が無い。
https://wiki.openstreetmap.org/wiki/Key:state ）。`state`のほかの値（迂回・別ルート等）は今あるルートに数える。タグの値は、取込が
関係を採る条件（プロファイルの`rows.any_of`。値の完全一致）と同じく、綴りのまま比べる。取り込んだ関係はどれも、この3つの
どれかに入るか、性質のタグを持たない入れ子の子である。

1本の道が今ある自転車ルートの2つ以上に入るとき、種類（`network`）は一番広いものを持つ（広い順は
`domain/material_value_labels.py: BICYCLE_ROUTE_NETWORK_VALUE_LABELS`の並びで、並びに無い値はその後ろで綴りの順）。国のルートは
幹線の車道の路肩を通ることが多く、広い種類ほど地元のルートと別の重さを付けたいので、重なった道では広い側の性質が勝つ。種類は前後の
空白を落として小文字にそろえて持ち、区分の条件と値の名前が綴りの揺れで割れないようにする（元の綴りは生データのタグに残る）。
名前は1つに絞らず、関係ごとに関係の id と同じ並びで持つ。名前は区分の条件に使うと、重なった区間（名前の付いた関係が2つ以上の道）を
落とすので材料にせず、どのルートの区間かを引くためにだけ持つ。
"""

import logging

import asyncpg

from app.batch.common import affected_rows
from app.domain.bicycle_routes import ROUTE_NATURE_TAGS
from app.domain.material_sql import sql_literals
from app.domain.material_value_labels import BICYCLE_ROUTE_NETWORK_VALUE_LABELS
from app.infrastructure.source_models import OSM_BICYCLE_ROUTES_SOURCE_SQL

logger = logging.getLogger("ridecompass.derive_bicycle_routes")

_INSERT_SQL = f"""
INSERT INTO way_bicycle_routes (osm_way_id, route_relation_ids, route_network, route_names,
                                in_bicycle_route, in_mtb_route, in_proposed_route)
WITH RECURSIVE relations AS (
  SELECT relation_id, tags, members::jsonb AS members, tags ?| ARRAY[{sql_literals(sorted(ROUTE_NATURE_TAGS))}] AS has_nature
  FROM {OSM_BICYCLE_ROUTES_SOURCE_SQL} r
),
routes AS (
  SELECT relation_id, nullif(lower(btrim(tags->>'network')), '') AS network, nullif(btrim(tags->>'name'), '') AS name,
         coalesce(tags->>'route' = 'bicycle' AND tags->>'state' IS DISTINCT FROM 'proposed', false) AS bicycle,
         coalesce(tags->>'route' = 'mtb' AND tags->>'state' IS DISTINCT FROM 'proposed', false) AS mtb,
         coalesce(tags->>'route' IN ('bicycle', 'mtb') AND tags->>'state' = 'proposed', false)
           OR coalesce(tags->>'proposed:route' IN ('bicycle', 'mtb'), false) AS proposed
  FROM relations
),
-- ルートごとに、自分と、性質のタグを持たない子をたどった先の関係。UNION が同じ組を2回足さないので、輪になっていても止まる。
reach (route_id, part_id) AS (
  SELECT relation_id, relation_id FROM routes WHERE bicycle OR mtb OR proposed
  UNION
  SELECT reach.route_id, child.relation_id
  FROM reach JOIN relations p ON p.relation_id = reach.part_id CROSS JOIN LATERAL jsonb_array_elements(p.members) m
  JOIN relations child ON child.relation_id = (m->>2)::bigint AND NOT child.has_nature
  WHERE m->>0 = 'r'
),
members AS (
  SELECT DISTINCT (m->>2)::bigint AS osm_way_id, reach.route_id AS relation_id
  FROM reach JOIN relations p ON p.relation_id = reach.part_id CROSS JOIN LATERAL jsonb_array_elements(p.members) m
  WHERE m->>0 = 'w'
),
ranked AS (
  SELECT m.osm_way_id, m.relation_id, r.name, r.network, r.bicycle, r.mtb, r.proposed,
         coalesce(array_position(ARRAY[{sql_literals(BICYCLE_ROUTE_NETWORK_VALUE_LABELS)}], r.network),
                  {len(BICYCLE_ROUTE_NETWORK_VALUE_LABELS) + 1}) AS rank
  FROM members m JOIN routes r USING (relation_id) JOIN road_ways USING (osm_way_id)
)
SELECT osm_way_id, array_agg(relation_id ORDER BY relation_id),
       (array_agg(network ORDER BY rank, network) FILTER (WHERE bicycle AND network IS NOT NULL))[1],
       array_agg(name ORDER BY relation_id), bool_or(bicycle), bool_or(mtb), bool_or(proposed)
FROM ranked
GROUP BY osm_way_id
"""


async def derive(conn: asyncpg.Connection) -> None:
    async with conn.transaction():
        await conn.execute("TRUNCATE way_bicycle_routes")
        ways = affected_rows(await conn.execute(_INSERT_SQL))
        relations = await conn.fetchval(f"SELECT count(*) FROM {OSM_BICYCLE_ROUTES_SOURCE_SQL} r")
    logger.info("取り込んだ関係（入れ子の子を含む） %d件から、自転車ルートに入った道路網の道: %d本", relations, ways)

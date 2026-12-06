"""道1本の性質（通行方向・上下線分離）を`way_directions`へ書く。区間粒度の対応物を持たない値。

**通行方向は物理の造りで決める**（`domain/traffic.py: physical_direction_sql`）。片向きにしか走れない造りの道は OSM のタグの
向き、ほかは両方向。標識の一方通行は法規なので、交通規制の段が区間の当たりとして持つ。タグの引き当ての表と式は
`domain/traffic.py`が持ち、このバッチはそれを差し込んだSQL文を組むだけで、タグを読むために行を取り出さない。

**上下線分離の判定は、タグの通行方向で行う**。

**全部の道（`road_ways`）が行を持つ**——探索は区間の道の通行方向を読んで逆向きの枝を作るかを決め、行の無い道は
通行方向を持たない。
"""

import logging
import time

import asyncpg

from app.batch.common import affected_rows
from app.domain import divided_carriageway as dc
from app.infrastructure.source_models import WAYS_SOURCE_SQL
from app.domain.traffic import (
    DIRECTION_RULES,
    direction_or_default_sql,
    first_rule_sql,
    physical_direction_sql,
    rule_match_sql,
)

logger = logging.getLogger("ridecompass.derive_way_directions")


def direction_sql(source: str) -> str:
    """`source`（`id`・`tags`を返す関係）の各行へ、通行方向（`direction`）と、それを決めたタグの名前（`tag_key`。`DIRECTION_RULES`の
    どれにも当たらなければNULL）を付ける。どれにも当たらない行も返る——道は必ずどちらかに通れる。"""
    return f"""
WITH src AS ({source}),
matched AS ({rule_match_sql("src", DIRECTION_RULES)}),
best AS ({first_rule_sql("matched")})
SELECT s.id, {direction_or_default_sql("b.result")} AS direction, b.tag_key
FROM src s LEFT JOIN best b ON b.id = s.id
"""


#: 引き当てる側が期待する形（`id`・`tags`）へ生データを写す。
_SOURCE_WAYS = f"SELECT osm_way_id AS id, tags FROM {WAYS_SOURCE_SQL} w"

#: 上下線の片側の道（`way_directions.divided`）と、相方を引くのに要る値（`domain/divided_carriageway.py`の部品が読む列）。
#: 上下線の片側の通行方向はタグの通行方向なので、上下線の判定と同じ向きで相方を見る。
DIVIDED_WAYS_SQL = f"""
SELECT w.osm_way_id, w.geom, x.direction, w.highway, {dc.facts_sql("w", "x.direction")}
FROM way_directions x
JOIN {WAYS_SOURCE_SQL} w ON w.osm_way_id = x.osm_way_id
WHERE x.divided
"""

#: 道ごとのタグの通行方向と、上下線の判定に要るものを1つの表へまとめ、索引を張る。相方探しは自分自身を何度も引くため、
#: `source_features`の全ソースが載る親表を毎回たどらせない。
_WAY_FACTS = f"""
CREATE TEMP TABLE _way_facts ON COMMIT DROP AS
SELECT w.osm_way_id, w.geom, d.direction, w.highway, w.tags->>'junction' AS junction,
       {dc.facts_sql("w", "d.direction")}
FROM road_ways r
JOIN ({direction_sql(_SOURCE_WAYS)}) d ON d.id = r.osm_way_id
JOIN {WAYS_SOURCE_SQL} w ON w.osm_way_id = r.osm_way_id
"""


def _insert_sql(named_gap_m: float, geometric_gap_m: float, bearing_tolerance_deg: float) -> str:
    return f"""
INSERT INTO way_directions (osm_way_id, direction, divided)
SELECT x.osm_way_id, {physical_direction_sql("x.direction", "x.highway", "x.junction", "x.divided")}, x.divided
FROM (SELECT t.osm_way_id, t.direction, t.highway, t.junction,
             {dc.divided_sql("t", "_way_facts", named_gap_m, geometric_gap_m, bearing_tolerance_deg)} AS divided
      FROM _way_facts t) x
"""


async def derive(conn: asyncpg.Connection, *, named_gap_m: float, geometric_gap_m: float,
                 bearing_tolerance_deg: float) -> None:
    """上下線の相方は、同じ路線番号・名前なら`named_gap_m`、形だけなら`geometric_gap_m`以内で、向きの差が
    `bearing_tolerance_deg`以内の逆向きの一方通行（較正値`divided.*`）。"""
    async with conn.transaction():
        await conn.execute("TRUNCATE way_directions")
        await conn.execute(_WAY_FACTS)
        await conn.execute("CREATE INDEX ON _way_facts USING GIST (geom)")
        await conn.execute("ANALYZE _way_facts")
        started = time.perf_counter()
        count = affected_rows(await conn.execute(_insert_sql(named_gap_m, geometric_gap_m, bearing_tolerance_deg)))
        divided = await conn.fetchval("SELECT count(*) FROM way_directions WHERE divided")
        logger.info("通行方向を決めた: %d本（上下線の片側 %d本） / %.1f秒", count, divided, time.perf_counter() - started)

"""道の区分のうち、派生の作り直しで決める性質（車道に付く道。`attached_ways`）と、頂点ごとに集まる道の本数
（`node_branches`）を作る。

車道に付く道は、区分の判定（`domain/road_classes.py: attached_rows`）を道ごとに当てて決める。条件が読む事実は道のタグから
読むものに限られ（`domain/road_classes.py: undeclared_references`）、値は道1本ごとに決まるので、道の値を DB で事実の値の組に
まとめ、組ごとに判定する——道の数だけ行をプロセスへ取り出さない。
"""

import json
import logging
import time

import asyncpg

from app.batch.common import affected_rows
from app.domain.attributes import CategoricalColumn, MaterialColumn
from app.domain.material_catalog import MATERIAL_CATALOG
from app.domain.road_classes import RoadClassDefinitions, attached_fact_keys, attached_rows
from app.infrastructure.road_graph_repository import float_array
from app.infrastructure.source_models import WAYS_SOURCE_SQL

logger = logging.getLogger("ridecompass.derive_classes")

#: 頂点ごとの本数: 頂点を端に持つ区間の端の数。車道に付く道の区間は、車道に付かない道が通り抜ける頂点（その道の端が2つ以上
#: 集まる頂点。車道に付く道が取り付く所）では数えず、ほかの頂点（歩道と横断歩道の分かれ目等）では数える。端を持つ区間が無い
#: 頂点も0の行を持つ。
_INSERT_BRANCHES = """
INSERT INTO node_branches (osm_node_id, branch_count)
SELECT n.osm_node_id,
       CASE WHEN count(*) FILTER (WHERE NOT x.attached) >= 2 THEN count(*) FILTER (WHERE NOT x.attached)
            ELSE count(x.node_id) END
FROM road_nodes n
LEFT JOIN (SELECT unnest(ARRAY[e.from_node_id, e.to_node_id]) AS node_id,
                  EXISTS (SELECT FROM attached_ways a WHERE a.osm_way_id = e.osm_way_id) AS attached
           FROM road_edges e) x
       ON x.node_id = n.osm_node_id
GROUP BY n.osm_node_id
"""


def _column(material_id: str, values: list) -> MaterialColumn:
    """事実の値の並びを、区分の判定が読む列にする（分類は語彙の番号、ほかは数。真偽は1.0/0.0、値なしはNaN）。"""
    if MATERIAL_CATALOG[material_id].dtype == "categorical":
        return CategoricalColumn.encode(values)
    return float_array(values)


async def _insert_attached(conn: asyncpg.Connection, road_classes: RoadClassDefinitions) -> int:
    """車道に付く道を`attached_ways`に入れ、事実の値の組の数を返す。"""
    keys = attached_fact_keys(road_classes)
    expressions = ", ".join(f"({MATERIAL_CATALOG[key].value_sql})" for key in keys)
    await conn.execute(f"""CREATE TEMP TABLE _way_facts ON COMMIT DROP AS
SELECT w.osm_way_id, jsonb_build_array({expressions})::text AS facts
FROM road_ways r JOIN {WAYS_SOURCE_SQL} w ON w.osm_way_id = r.osm_way_id""")
    combos = [row["facts"] for row in await conn.fetch("SELECT DISTINCT facts FROM _way_facts")]
    values = [json.loads(combo) for combo in combos]
    facts = {key: _column(key, [row[i] for row in values]) for i, key in enumerate(keys)}
    attached = attached_rows(road_classes, facts, len(combos))
    await conn.execute("INSERT INTO attached_ways (osm_way_id) SELECT osm_way_id FROM _way_facts WHERE facts = ANY($1::text[])",
                       [combo for combo, hit in zip(combos, attached, strict=True) if hit])
    return len(combos)


async def derive(conn: asyncpg.Connection, *, road_classes: RoadClassDefinitions) -> None:
    started = time.perf_counter()
    async with conn.transaction():
        await conn.execute("TRUNCATE attached_ways, node_branches")
        combos = await _insert_attached(conn, road_classes)
        await conn.execute("ANALYZE attached_ways")
        nodes = await conn.execute(_INSERT_BRANCHES)
        attached = await conn.fetchval("SELECT count(*) FROM attached_ways")
    logger.info("導出完了: 車道に付く道 %d本（事実の値の組 %d） / 本数を数えた頂点 %d / %.1f秒",
                attached, combos, affected_rows(nodes), time.perf_counter() - started)

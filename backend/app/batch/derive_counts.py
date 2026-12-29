"""区間に付く「数」の値（停止要因・交差点）と、区間の上の柵・車止め等の点の種類を埋め（`edge_counts`）、停止要因の場所の中にある頂点
（`stop_place_nodes`）と、区間の上の自転車を降りる点（`edge_dismount_points`）を書く。

**停止要因は、まとまり1つを道路網の上の1つの場所として数える。**場所に端から入る区間と
出る区間が0.5ずつ持ち、場所を通り抜ける区間が1を持つので、経路上ではどう通っても合計1回に
なる。走る向きを言う一時停止の標識だけは、その向きに標識の点へ着く区間が1を持つ。規則の中身は
`docs/modules/backend/static-road-attributes.md`「停止要因の数え方」。
"""

import json
import logging
import time

import asyncpg

from app.batch.common import affected_rows
from app.domain.attributes import VALUE_SEPARATOR
from app.domain.hard_spots import dismount_point
from app.domain.material_sql import normalized_tag_sql, sql_literals
from app.domain.tuning import STOP_CLUSTER_DISTANCE_ID, require_tuning
from app.infrastructure.osm_conditional import read_conditionals
from app.infrastructure.source_models import (
    NODES_SOURCE_SQL,
    nodes_lookup_sql,
    way_node_count_sql,
    way_node_id_sql,
    ways_source_sql,
)
from app.domain.traffic import (
    BARRIER_KIND,
    BARRIER_TAG,
    DIRECTION_BACKWARD,
    DIRECTION_FORWARD,
    INTERSECTION_DEGREE_THRESHOLD,
    PLACE_SHARE_PER_END,
    POI_COUNT_KINDS,
    SIGNAL_COUNT_KIND,
    STOP_COUNT_KIND,
    STOP_DIRECTION_COLUMNS,
    count_kind_sql,
    place_count_sql,
    poi_count_column,
    stop_cluster_sql,
)

logger = logging.getLogger("ridecompass.derive_counts")

#: 同じ種別の点をまとまりへ分ける。信号は、交差点の段の信号の交差点（`signal_place_nodes`）を1つのまとまりにする——曲がる所の
#: 信号の待ちと同じ交差点で数える。まとまりの点はすべて残す——どの区間に触れるかを点ごとに見るため。
_CLUSTER_SQL = f"""
CREATE TEMP TABLE _stop_nodes ON COMMIT DROP AS
WITH classified AS (
    SELECT nm.osm_node_id, {count_kind_sql("nm", "sp.place_id")} AS count_kind, sp.place_id, n.geom,
           nm.kind = '{BARRIER_KIND}' AS skips_junction, {normalized_tag_sql("direction", "n.tags")} AS direction
    FROM node_kinds nm
    LEFT JOIN signal_place_nodes sp ON sp.osm_node_id = nm.osm_node_id
    JOIN LATERAL {nodes_lookup_sql("nm.osm_node_id")} n ON true
    WHERE {count_kind_sql("nm", "sp.place_id")} IS NOT NULL
)
SELECT osm_node_id, count_kind, geom, skips_junction,
       CASE WHEN count_kind = '{STOP_COUNT_KIND}' AND direction IN ({sql_literals(STOP_DIRECTION_COLUMNS)}) THEN direction END AS direction,
       CASE WHEN count_kind = '{SIGNAL_COUNT_KIND}' THEN place_id
            ELSE {stop_cluster_sql("geom", "$1", "count_kind")} END AS cluster_id
FROM classified
"""

def _touches_sql(points: str, carried: str) -> str:
    """点の関係`points`（別名`s`。`osm_node_id`・`geom`・`skips_junction`を持ち、点1つが1行）の点が乗る区間を、点の列`carried`と
    並べて返す文。点は、その id を構成ノードに持つ道の区間のうち、点と交わるものに乗る（区間の形は道の構成ノードの座標をそのまま頂点に
    持つ）。交わるだけでは、点を構成に持たない道（点の上を跨ぐ橋等）にも付く。道を空間で絞ってから、その区間を主キーで引く。点が区間の
    端点なら`at_end`。`skips_junction`の点は、道路網の分かれ目（`road_nodes`の道の本数が`$1`以上の頂点）ならどの区間にも乗せない。
    """
    return f"""
SELECT {carried}, s.osm_node_id, e.osm_way_id, e.segment_index,
       e.from_node_id, e.to_node_id, s.osm_node_id IN (e.from_node_id, e.to_node_id) AS at_end
FROM {points} s
JOIN {ways_source_sql(extra_columns=("payload",))} w ON w.geom && s.geom AND ST_Intersects(w.geom, s.geom)
JOIN road_edges e ON e.osm_way_id = w.osm_way_id AND ST_Intersects(e.geom, s.geom)
WHERE EXISTS (SELECT FROM generate_series(0, {way_node_count_sql("w.payload")} - 1) AS i
              WHERE {way_node_id_sql("w.payload", "i")} = s.osm_node_id)
  AND NOT (s.skips_junction AND EXISTS (
      SELECT FROM road_nodes b WHERE b.osm_node_id = s.osm_node_id AND b.branch_count >= $1))
"""


_STOP_TOUCHES_SQL = ("CREATE TEMP TABLE _stop_touches ON COMMIT DROP AS "
                     + _touches_sql("(SELECT * FROM _stop_nodes WHERE direction IS NULL)", "s.count_kind, s.cluster_id"))

#: 走る向きを言う一時停止の標識。その向きに、標識の点を途中か終わりに持つ区間が数える（点から始まる区間は、着いた区間が数えている）。
_EDGE_DIRECTED_STOPS = f"""
UPDATE edge_counts m SET {", ".join(f"{column} = c.{column}" for column in STOP_DIRECTION_COLUMNS.values())}
FROM (
    SELECT t.osm_way_id, t.segment_index,
           {", ".join(f"count(DISTINCT t.cluster_id) FILTER (WHERE t.direction = '{direction}' AND t.osm_node_id <> t.{start}) AS {STOP_DIRECTION_COLUMNS[direction]}"
                      for direction, start in ((DIRECTION_FORWARD, "from_node_id"), (DIRECTION_BACKWARD, "to_node_id")))}
    FROM ({_touches_sql("(SELECT * FROM _stop_nodes WHERE direction IS NOT NULL)", "s.direction, s.cluster_id")}) t
    GROUP BY t.osm_way_id, t.segment_index
) c
WHERE c.osm_way_id = m.osm_way_id AND c.segment_index = m.segment_index
"""

#: 降りる点になりうる点とそのタグ。
_DISMOUNT_CANDIDATES = f"""
SELECT n.osm_node_id, n.tags FROM {NODES_SOURCE_SQL} n WHERE n.tags ? '{BARRIER_TAG}' OR n.tags->>'highway' = 'elevator'
"""
#: エレベーターは、分かれ目にあっても、そこを通る道ならどれも乗る。
_EDGE_DISMOUNT_POINTS = f"""
INSERT INTO edge_dismount_points (osm_way_id, segment_index, osm_node_id, position, kind)
SELECT DISTINCT t.osm_way_id, t.segment_index, t.osm_node_id, t.position, t.kind
FROM ({_touches_sql(f"""(
    SELECT d.osm_node_id, d.kind, n.geom, d.kind <> 'elevator' AS skips_junction
    FROM _dismount_nodes d JOIN LATERAL {nodes_lookup_sql("d.osm_node_id")} n ON true)""",
                    "s.kind, ST_LineLocatePoint(e.geom, s.geom) AS position")}) t
"""

#: 柵・車止め等の点（止まる出来事に数えない値も、値を選ばずに持つ）。
_BARRIER_POINTS = f"""(
SELECT n.osm_node_id, n.geom, true AS skips_junction, {normalized_tag_sql(BARRIER_TAG, 'n.tags')} AS barrier
FROM {NODES_SOURCE_SQL} n WHERE n.tags ? '{BARRIER_TAG}'
)"""

#: 区間の上の柵等の種類。区間に乗る点の値を全部、区切りでつないで持つ。
_EDGE_BARRIERS = f"""
UPDATE edge_counts m SET barrier = b.barrier
FROM (
    SELECT t.osm_way_id, t.segment_index, string_agg(DISTINCT t.barrier, '{VALUE_SEPARATOR}' ORDER BY t.barrier) AS barrier
    FROM ({_touches_sql(_BARRIER_POINTS, "s.barrier")}) t
    GROUP BY t.osm_way_id, t.segment_index
) b
WHERE b.osm_way_id = m.osm_way_id AND b.segment_index = m.segment_index
"""

#: 停止要因の件数の列。種別は`POI_COUNT_KINDS`から導く——ここで並べると、種別を足したときに
#: 材料とタイルの列は増えるのにこの段が数えず、新しい列が0のまま残る。
_STOP_COLUMNS = {kind: poi_count_column(kind) for kind in POI_COUNT_KINDS}

#: 区間の両端のノード（区間1本につき2行）。
_EDGE_ENDS = """ends AS (
    SELECT osm_way_id, segment_index, from_node_id AS node_id FROM road_edges
    UNION ALL
    SELECT osm_way_id, segment_index, to_node_id FROM road_edges
)"""

#: まとまりが占める場所の内側のノードは、点が乗るノードと、点を途中に持つ区間が2本以上集まる
#: ノード。区間の値は内側の端の数で決まる（`place_count_sql`）。
_STOP_INSIDE_SQL = """
CREATE TEMP TABLE _stop_inside ON COMMIT DROP AS
SELECT count_kind, cluster_id, osm_node_id AS node_id FROM _stop_touches WHERE at_end
UNION
SELECT t.count_kind, t.cluster_id, u.node_id
FROM (SELECT DISTINCT count_kind, cluster_id, osm_way_id, segment_index, from_node_id, to_node_id
      FROM _stop_touches WHERE NOT at_end) t,
     unnest(ARRAY[t.from_node_id, t.to_node_id]) AS u(node_id)
GROUP BY t.count_kind, t.cluster_id, u.node_id HAVING count(*) >= 2
"""

#: 場所の中にある頂点。区間の数と同じ内側から書くので、出発点がその中なら、最初の区間はその場所の半分を持つ。
_STOP_PLACE_NODES = """
INSERT INTO stop_place_nodes (osm_node_id, count_kind)
SELECT DISTINCT node_id, count_kind FROM _stop_inside
"""

#: 内側の端を持たない区間は、点を途中に持つときだけ数える。
_EDGE_STOP_COUNTS = f"""
WITH {_EDGE_ENDS},
through AS (
    SELECT DISTINCT count_kind, cluster_id, osm_way_id, segment_index
    FROM _stop_touches WHERE NOT at_end
),
bounded AS (
    SELECT i.count_kind, i.cluster_id, e.osm_way_id, e.segment_index, count(*) AS inside_ends
    FROM _stop_inside i JOIN ends e ON e.node_id = i.node_id
    GROUP BY i.count_kind, i.cluster_id, e.osm_way_id, e.segment_index
),
counted AS (
    SELECT count_kind, osm_way_id, segment_index,
           {place_count_sql("coalesce(b.inside_ends, 0)")} AS n
    FROM through t
    FULL JOIN bounded b USING (count_kind, cluster_id, osm_way_id, segment_index)
)
UPDATE edge_counts m SET
    {", ".join(f"{c} = COALESCE(p.{c}, 0)" for c in _STOP_COLUMNS.values())}
FROM (
    SELECT osm_way_id, segment_index,
           {", ".join(f"sum(n) FILTER (WHERE count_kind = '{k}') AS {c}"
                      for k, c in _STOP_COLUMNS.items())}
    FROM counted GROUP BY osm_way_id, segment_index
) p
WHERE p.osm_way_id = m.osm_way_id AND p.segment_index = m.segment_index
"""

#: 全区間の行を0で作ってから数える。停止要因が1つも無い区間は0のまま残る。
_EDGE_ROWS = f"""
INSERT INTO edge_counts (osm_way_id, segment_index, intersection_count,
                         {", ".join(_STOP_COLUMNS.values())})
SELECT osm_way_id, segment_index, 0, {", ".join("0" for _ in _STOP_COLUMNS)} FROM road_edges
"""

#: 交差点のノードも、停止要因の場所と同じく端を持つ区間が分け持つ（経路上で1回になる）。
_EDGE_INTERSECTIONS = f"""
WITH {_EDGE_ENDS}
UPDATE edge_counts m SET intersection_count = c.n
FROM (
    SELECT e.osm_way_id, e.segment_index,
           count(*) FILTER (WHERE nm.branch_count >= $1) * {PLACE_SHARE_PER_END} AS n
    FROM ends e JOIN road_nodes nm ON nm.osm_node_id = e.node_id
    GROUP BY e.osm_way_id, e.segment_index
) c
WHERE c.osm_way_id = m.osm_way_id AND c.segment_index = m.segment_index
"""


async def _write_dismount_points(conn: asyncpg.Connection) -> int:
    kinds = []
    for row in await conn.fetch(_DISMOUNT_CANDIDATES):
        tags = {key: value.strip().lower() for key, value in json.loads(row["tags"]).items()}
        if (kind := dismount_point(*read_conditionals(tags))) is not None:
            kinds.append((row["osm_node_id"], kind))
    await conn.execute("CREATE TEMP TABLE _dismount_nodes (osm_node_id bigint, kind text) ON COMMIT DROP")
    await conn.copy_records_to_table("_dismount_nodes", records=kinds)
    await conn.execute("ANALYZE _dismount_nodes")
    return affected_rows(await conn.execute(_EDGE_DISMOUNT_POINTS, INTERSECTION_DEGREE_THRESHOLD))


async def derive(conn: asyncpg.Connection, *, cluster_distance_m: float) -> None:
    require_tuning({STOP_CLUSTER_DISTANCE_ID: cluster_distance_m}, cluster_distance_m >= 0, "0以上")
    started = time.perf_counter()

    async with conn.transaction():
        await conn.execute(_CLUSTER_SQL, cluster_distance_m)
        await conn.execute("ANALYZE _stop_nodes")
        await conn.execute(_STOP_TOUCHES_SQL, INTERSECTION_DEGREE_THRESHOLD)
        await conn.execute("ANALYZE _stop_touches")
        [stops] = await conn.fetch(
            "SELECT (SELECT count(*) FROM _stop_nodes) AS points,"
            " (SELECT count(DISTINCT (count_kind, cluster_id)) FROM _stop_nodes) AS clusters,"
            " (SELECT count(DISTINCT osm_node_id) FROM _stop_touches) AS on_network")
        await conn.execute(_STOP_INSIDE_SQL)
        await conn.execute("ANALYZE _stop_inside")
        await conn.execute("TRUNCATE edge_counts, stop_place_nodes, edge_dismount_points")
        await conn.execute(_STOP_PLACE_NODES)
        await conn.execute(_EDGE_ROWS)
        await conn.execute("ANALYZE edge_counts")
        await conn.execute(_EDGE_STOP_COUNTS)
        directed_edges = affected_rows(await conn.execute(_EDGE_DIRECTED_STOPS, INTERSECTION_DEGREE_THRESHOLD))
        await conn.execute(_EDGE_INTERSECTIONS, INTERSECTION_DEGREE_THRESHOLD)
        barrier_edges = affected_rows(await conn.execute(_EDGE_BARRIERS, INTERSECTION_DEGREE_THRESHOLD))
        dismount_points = await _write_dismount_points(conn)

    logger.info("数の値を埋めた: 停止要因 %d点（まとまり %d・向きを言わず区間に乗る点 %d）・向きを言う一時停止のある区間 %d・柵等のある区間 %d・"
                "降りる点 %d / %.1f秒",
                stops["points"], stops["clusters"], stops["on_network"], directed_edges, barrier_edges, dismount_points,
                time.perf_counter() - started)

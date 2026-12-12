"""区間に付く「数」の値（停止要因・交差点）を埋める（`edge_counts`）。

**停止要因は、まとまり1つを道路網の上の1つの場所として数える。**場所に端から入る区間と
出る区間が0.5ずつ持ち、場所を通り抜ける区間が1を持つので、経路上ではどう通っても合計1回に
なる。規則の中身は`docs/modules/backend/static-road-attributes.md`「停止要因の数え方」。
"""

import logging
import time

import asyncpg

from app.domain.tuning import STOP_CLUSTER_DISTANCE_ID, require_tuning
from app.infrastructure.source_models import (
    nodes_lookup_sql,
    way_node_count_sql,
    way_node_id_sql,
    ways_source_sql,
)
from app.domain.traffic import (
    BARRIER_KIND,
    INTERSECTION_DEGREE_THRESHOLD,
    PLACE_SHARE_PER_END,
    POI_COUNT_KINDS,
    SIGNAL_COUNT_KIND,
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
           nm.kind = '{BARRIER_KIND}' AS skips_junction
    FROM node_kinds nm
    LEFT JOIN signal_place_nodes sp ON sp.osm_node_id = nm.osm_node_id
    JOIN LATERAL {nodes_lookup_sql("nm.osm_node_id")} n ON true
    WHERE {count_kind_sql("nm", "sp.place_id")} IS NOT NULL
)
SELECT osm_node_id, count_kind, geom, skips_junction,
       CASE WHEN count_kind = '{SIGNAL_COUNT_KIND}' THEN place_id
            ELSE {stop_cluster_sql("geom", "$1", "count_kind")} END AS cluster_id
FROM classified
"""

#: 点が道の構成ノードに現れる所（道1本の中の1回ごとに1行。`way_end`は道の端か）。
_STOP_OCCURRENCES_SQL = f"""
CREATE TEMP TABLE _stop_occurrences ON COMMIT DROP AS
SELECT s.count_kind, s.cluster_id, s.osm_node_id, s.geom, s.skips_junction, w.osm_way_id,
       i IN (0, {way_node_count_sql("w.payload")} - 1) AS way_end
FROM _stop_nodes s
JOIN {ways_source_sql(extra_columns=("payload",))} w ON w.geom && s.geom AND ST_Intersects(w.geom, s.geom)
CROSS JOIN LATERAL generate_series(0, {way_node_count_sql("w.payload")} - 1) AS i
WHERE {way_node_id_sql("w.payload", "i")} = s.osm_node_id
"""

#: 点が乗る区間。点は、その id を構成ノードに持つ道（道路網に入れる道の生データ）の区間に乗る。構成ノードを持つ道は点と交わるので、
#: 点と交わる道に絞ってから構成ノードの id で当てる——交わるだけでは、点を構成に持たない道（点の上を跨ぐ橋等）にも付く。区間の形は
#: 道の構成ノードの座標をそのまま頂点に持つので、道の区間のうち点と交わるものが、その点を頂点に持つ区間になる。点が区間の端点なら
#: `at_end`。
#:
#: 柵等の点（`skips_junction`）は、道の分かれ目（区間を持つ道（`road_ways`）の構成ノードに3回以上現れるか、2回のうち道の途中の
#: ものがある点）ならどの区間にも乗せない。道路網に入らない道（行き止まりの枝・車道に付く歩道等）が付くだけの点は分かれ目でない。
#: OSM は分かれ目に barrier を置かないと決めており（https://wiki.openstreetmap.org/wiki/Key:barrier ）、
#: GraphHopper も分かれ目の barrier を読まない（https://github.com/graphhopper/graphhopper/blob/3291b1fc347362ee14c84d10178fa05b61bb1ac1/core/src/main/java/com/graphhopper/reader/osm/WaySegmentParser.java#L147-L219
#: の`JUNCTION_NODE`）——乗せると、枝の道の入口の門が本線で数えられる。信号等のほかの点は分かれ目にも乗せる（信号は交差点の点に
#: 置く。https://wiki.openstreetmap.org/wiki/Tag:highway%3Dtraffic_signals ）。
#:
#: 区間を持つ道との突き合わせは、現れる所を表にして件数を数えてから行う——点と道の突き合わせの件数の見積もりが1行へ外れ、
#: 同じ文の中で区間を持つ道を突き合わせると、区間を持つ道を点の数だけ読み直す計画になる。
_STOP_TOUCHES_SQL = """
CREATE TEMP TABLE _stop_touches ON COMMIT DROP AS
SELECT DISTINCT o.count_kind, o.cluster_id, o.osm_node_id, e.osm_way_id, e.segment_index,
       e.from_node_id, e.to_node_id, o.osm_node_id IN (e.from_node_id, e.to_node_id) AS at_end
FROM (
    SELECT o.*, count(*) OVER node AS passes, bool_and(o.way_end) OVER node AS at_way_ends
    FROM _stop_occurrences o JOIN road_ways r USING (osm_way_id)
    WINDOW node AS (PARTITION BY o.osm_node_id)
) o
JOIN road_edges e ON e.osm_way_id = o.osm_way_id AND ST_Intersects(e.geom, o.geom)
WHERE NOT o.skips_junction OR o.passes = 1 OR o.passes = 2 AND o.at_way_ends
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
#: ノード。区間の値は内側の端の数で決まる（`place_count_sql`）。内側の端を持たない区間は、点を
#: 途中に持つときだけ数える。
_EDGE_STOP_COUNTS = f"""
WITH {_EDGE_ENDS},
through AS (
    SELECT DISTINCT count_kind, cluster_id, osm_way_id, segment_index, from_node_id, to_node_id
    FROM _stop_touches WHERE NOT at_end
),
inside AS (
    SELECT count_kind, cluster_id, osm_node_id AS node_id FROM _stop_touches WHERE at_end
    UNION
    SELECT t.count_kind, t.cluster_id, u.node_id
    FROM through t, unnest(ARRAY[t.from_node_id, t.to_node_id]) AS u(node_id)
    GROUP BY t.count_kind, t.cluster_id, u.node_id HAVING count(*) >= 2
),
bounded AS (
    SELECT i.count_kind, i.cluster_id, e.osm_way_id, e.segment_index, count(*) AS inside_ends
    FROM inside i JOIN ends e ON e.node_id = i.node_id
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
    FROM ends e JOIN node_branches nm ON nm.osm_node_id = e.node_id
    GROUP BY e.osm_way_id, e.segment_index
) c
WHERE c.osm_way_id = m.osm_way_id AND c.segment_index = m.segment_index
"""

async def derive(conn: asyncpg.Connection, *, cluster_distance_m: float) -> None:
    require_tuning({STOP_CLUSTER_DISTANCE_ID: cluster_distance_m}, cluster_distance_m >= 0, "0以上")
    started = time.perf_counter()

    async with conn.transaction():
        await conn.execute(_CLUSTER_SQL, cluster_distance_m)
        await conn.execute("ANALYZE _stop_nodes")
        await conn.execute(_STOP_OCCURRENCES_SQL)
        await conn.execute("ANALYZE _stop_occurrences")
        await conn.execute(_STOP_TOUCHES_SQL)
        await conn.execute("ANALYZE _stop_touches")
        [stops] = await conn.fetch(
            "SELECT (SELECT count(*) FROM _stop_nodes) AS points,"
            " (SELECT count(DISTINCT (count_kind, cluster_id)) FROM _stop_nodes) AS clusters,"
            " (SELECT count(DISTINCT osm_node_id) FROM _stop_touches) AS on_network")
        await conn.execute("TRUNCATE edge_counts")
        await conn.execute(_EDGE_ROWS)
        await conn.execute("ANALYZE edge_counts")
        await conn.execute(_EDGE_STOP_COUNTS)
        await conn.execute(_EDGE_INTERSECTIONS, INTERSECTION_DEGREE_THRESHOLD)

    logger.info("数の値を埋めた: 停止要因 %d点（まとまり %d・区間に乗る点 %d） / %.1f秒",
                stops["points"], stops["clusters"], stops["on_network"],
                time.perf_counter() - started)

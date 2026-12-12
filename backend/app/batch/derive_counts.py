"""区間に付く「数」の値（停止要因・交差点）と、区間の上の柵・車止め等の点の種類を埋める（`edge_counts`）。

**停止要因は、まとまり1つを道路網の上の1つの場所として数える。**場所に端から入る区間と
出る区間が0.5ずつ持ち、場所を通り抜ける区間が1を持つので、経路上ではどう通っても合計1回に
なる。規則の中身は`docs/modules/backend/static-road-attributes.md`「停止要因の数え方」。
"""

import logging
import time

import asyncpg

from app.batch.common import affected_rows
from app.domain.material_sql import sql_literals
from app.domain.material_value_labels import BARRIER_VALUE_LABELS
from app.domain.tuning import STOP_CLUSTER_DISTANCE_ID, require_tuning
from app.infrastructure.source_models import (
    NODES_SOURCE_SQL,
    nodes_lookup_sql,
    way_node_count_sql,
    way_node_id_sql,
    ways_source_sql,
)
from app.domain.traffic import (
    BARRIER_TAG,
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
    SELECT nm.osm_node_id, {count_kind_sql("nm", "sp.place_id")} AS count_kind, sp.place_id, n.geom
    FROM node_kinds nm
    LEFT JOIN signal_place_nodes sp ON sp.osm_node_id = nm.osm_node_id
    JOIN LATERAL {nodes_lookup_sql("nm.osm_node_id")} n ON true
    WHERE {count_kind_sql("nm", "sp.place_id")} IS NOT NULL
)
SELECT osm_node_id, count_kind, geom,
       CASE WHEN count_kind = '{SIGNAL_COUNT_KIND}' THEN place_id
            ELSE {stop_cluster_sql("geom", "$1", "count_kind")} END AS cluster_id
FROM classified
"""


def _occurrences_sql(points: str, carried: str) -> str:
    """点の関係`points`（別名`s`。`osm_node_id`・`geom`を持つ）の点を構成ノードに持つ道路網の道の生データと、点の列`carried`を並べて
    返す文。点が道に2度現れれば2行。構成ノードを持つ道は点と交わるので、道を空間で絞ってから構成ノードの id で当てる——空間だけで
    当てると、点を構成に持たない道（点の上を跨ぐ橋等）にも付く。点が道の端（構成ノードの最初か最後）なら`way_end`。"""
    count = way_node_count_sql("w.payload")
    return f"""
SELECT {carried}, s.osm_node_id, s.geom, w.osm_way_id, i IN (0, {count} - 1) AS way_end
FROM {points} s
JOIN {ways_source_sql(extra_columns=("payload",))} w ON w.geom && s.geom
CROSS JOIN LATERAL generate_series(0, {count} - 1) AS i
WHERE {way_node_id_sql("w.payload", "i")} = s.osm_node_id
"""


def _touches_sql(occurrences: str, carried: str) -> str:
    """点が構成に持たれる道（`_occurrences_sql`の行の関係`occurrences`。別名`o`）の区間のうち点が乗るものを、点の列`carried`と並べて
    返す文。区間の形は道の構成ノードの座標をそのまま頂点に持つので、道の区間のうち点と交わるものが、その点を頂点に持つ区間になる。
    点が区間の端点なら`at_end`。"""
    return f"""
SELECT DISTINCT {carried}, o.osm_node_id, e.osm_way_id, e.segment_index,
       e.from_node_id, e.to_node_id, o.osm_node_id IN (e.from_node_id, e.to_node_id) AS at_end
FROM {occurrences} o
JOIN road_edges e ON e.osm_way_id = o.osm_way_id AND ST_Intersects(e.geom, o.geom)
"""


_STOP_TOUCHES_SQL = ("CREATE TEMP TABLE _stop_touches ON COMMIT DROP AS "
                     + _touches_sql(f"({_occurrences_sql('_stop_nodes', 's.count_kind, s.cluster_id')})", "o.count_kind, o.cluster_id"))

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

def _barrier_rank_sql(value: str) -> str:
    """柵等の種類`value`の、自転車を止める強さの順位（小さいほど強い。`domain/material_value_labels.py: BARRIER_VALUE_LABELS`の
    並び。並びに無い値はその後ろ）。"""
    return f"coalesce(array_position(ARRAY[{sql_literals(BARRIER_VALUE_LABELS)}], {value}), {len(BARRIER_VALUE_LABELS) + 1})"


#: 柵・車止め等の点と、点の種類（タグの値を`;`で区切った値のうち一番強いもの。前後の空白を落とした小文字）。止まる出来事に数えない
#: 値も、値を選ばずに持つ。
_BARRIER_POINTS = f"""(
SELECT n.osm_node_id, n.geom, b.barrier
FROM {NODES_SOURCE_SQL} n
CROSS JOIN LATERAL (
    SELECT btrim(u.raw) AS barrier
    FROM unnest(string_to_array(lower(n.tags->>'{BARRIER_TAG}'), ';')) AS u(raw)
    WHERE btrim(u.raw) <> ''
    ORDER BY {_barrier_rank_sql("btrim(u.raw)")}, 1 LIMIT 1
) b
WHERE n.tags ? '{BARRIER_TAG}'
)"""

#: 区間の上の柵等の種類。道の分かれ目（道路網の道の構成ノードに3回以上現れるか、2回のうち道の途中のものがある点）の柵等は区間に
#: 付けない。OSM は分かれ目に barrier を置かないと決めており（https://wiki.openstreetmap.org/wiki/Key:barrier ）、GraphHopper も
#: 分かれ目の barrier を読まない（https://github.com/graphhopper/graphhopper/blob/3291b1fc347362ee14c84d10178fa05b61bb1ac1/core/src/main/java/com/graphhopper/reader/osm/WaySegmentParser.java#L147-L219
#: の`JUNCTION_NODE`）——付けると、枝の道の入口の門が本線の区間に付く。区間の値は1つなので、2つ以上の種類があれば自転車を止める強さの一番強いものにする
#: （点の値は生データに残る）。
_EDGE_BARRIERS = f"""
WITH occurrences AS ({_occurrences_sql(_BARRIER_POINTS, "s.barrier")}),
on_way AS (
    SELECT * FROM occurrences WHERE osm_node_id IN (
        SELECT osm_node_id FROM occurrences GROUP BY osm_node_id
        HAVING count(*) = 1 OR count(*) = 2 AND bool_and(way_end))
)
UPDATE edge_counts m SET barrier = b.barrier
FROM (
    SELECT osm_way_id, segment_index, (array_agg(barrier ORDER BY {_barrier_rank_sql("barrier")}, barrier))[1] AS barrier
    FROM ({_touches_sql("on_way", "o.barrier")}) t GROUP BY osm_way_id, segment_index
) b
WHERE b.osm_way_id = m.osm_way_id AND b.segment_index = m.segment_index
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
        barrier_edges = affected_rows(await conn.execute(_EDGE_BARRIERS))

    logger.info("数の値を埋めた: 停止要因 %d点（まとまり %d・区間に乗る点 %d）・柵等のある区間 %d / %.1f秒",
                stops["points"], stops["clusters"], stops["on_network"], barrier_edges,
                time.perf_counter() - started)

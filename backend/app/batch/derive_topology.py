"""生データから道路網の形（`road_edges`）と、区間を持つ道の鍵（`road_ways`）と、区間の端点（`road_nodes`）と、頂点に集まる
道の本数（`node_branches`）を作る。

道を交差点で切って区間にする。**切る位置は「2本以上の道が通るノード」**で、これは道路網に入れる道の参照ノード列だけから
決まる——道路網の形は他の派生に依存しない。道路網に入れないのは、次の2つ:
- 道の区分の車道に付く区分に当たる道（車道の一部を別の線で描いた歩道・横断歩道等）。区分は道のタグの事実で当てる
  （`domain/road_classes.py: selected_rows`）。区分の定義は作り直しを始めるときに読むので、車道に付く区分と、
  それを持つ分け方の条件の書き換えは、この段からの作り直しで効く。
- 行き止まりの枝。端が1つの頂点を繰り返し外して消える区間で、周回は通らない。道の種類は見ない。外したあとに道が1本だけ
  通る頂点では切らない（外した枝が取り付いていた所は、交差点でなくなる）。

頂点に集まる道の本数は、頂点を端に持つ区間の端の数。

**処理はDB内で完結する。**入力も出力もDBにあり、道ごと・区間ごとの行をプロセスへ取り出さない（区分の判定には、道の事実の値の
組だけを取り出す）。

`road_nodes`と`road_ways`を先に入れる。`road_edges`の端点と親の道は、それぞれへの
外部キーで縛られている。区間・道・頂点の値は後ろの段がそれぞれの表へ書く。
"""

import json
import logging
import time

import asyncpg

from app.batch.common import affected_rows
from app.domain.attributes import CategoricalColumn, MaterialColumn
from app.domain.geo import bearing_sql
from app.domain.material_catalog import MATERIAL_CATALOG
from app.domain.road_classes import RoadClassDefinitions, attached_fact_keys, selected_rows
from app.infrastructure.road_graph_repository import float_array
from app.infrastructure.source_models import ways_source_sql

logger = logging.getLogger("ridecompass.derive_topology")


def _decode_ways_sql(fact_keys: list[str]) -> str:
    """道路網に入れる道を、参照ノード列・区間に切る範囲（参照ノード列の順の位置。はじめは全部）・車道に付く区分の判定が読む
    事実の値の組（`fact_keys`の順に並べた JSON の文字）とともに読む文。

    `payload`はリトルエンディアンの符号付き64bit整数を並べたもの（取込の`source_adapters/osm_pbf.py: way_payload`が書く）。
    最上位バイトのシフトは桁あふれを折り返すが、それが符号付き64bitの解釈そのものなので値は正しい。
    """
    facts = ", ".join(f"({MATERIAL_CATALOG[key].value_sql})" for key in fact_keys)
    return f"""
CREATE TEMP TABLE _way ON COMMIT DROP AS
SELECT w.osm_way_id AS way_id, d.node_ids, w.geom, 1 AS first_ord, cardinality(d.node_ids) AS last_ord,
       jsonb_build_array({facts})::text AS facts
FROM {ways_source_sql(extra_columns=("payload",))} w
CROSS JOIN LATERAL (
  SELECT array_agg(
           ((get_byte(w.payload, i * 8 + 7)::bigint << 56)
          | (get_byte(w.payload, i * 8 + 6)::bigint << 48)
          | (get_byte(w.payload, i * 8 + 5)::bigint << 40)
          | (get_byte(w.payload, i * 8 + 4)::bigint << 32)
          | (get_byte(w.payload, i * 8 + 3)::bigint << 24)
          | (get_byte(w.payload, i * 8 + 2)::bigint << 16)
          | (get_byte(w.payload, i * 8 + 1)::bigint <<  8)
          |  get_byte(w.payload, i * 8    )::bigint) ORDER BY i) AS node_ids
  FROM generate_series(0, octet_length(w.payload) / 8 - 1) AS i
) d
"""


#: 道を区間に切る位置（`_span`。区間ごとの、参照ノード列の順の始まりと終わりの位置と、両端のノード）。道の範囲
#: （`first_ord`〜`last_ord`）の中だけを読む。切る位置は範囲の両端と「2本以上の道が通るノード」。始点と終点が同じになる区間は、
#: 閉じた線に方位が定義できないため、中間の位置でもう1回切って端点を別にする（同じノードを2度通るwayでも同じ形の区間が
#: できるので、始点＝終点の区間全般に当てはめる）。
_SPANS = """
CREATE TEMP TABLE _span ON COMMIT DROP AS
WITH n AS (
  SELECT w.way_id, u.ord, u.node_id, w.first_ord, w.last_ord
  FROM _way w, unnest(w.node_ids) WITH ORDINALITY AS u(node_id, ord)
  WHERE u.ord BETWEEN w.first_ord AND w.last_ord),
passes AS (SELECT node_id, count(*) AS c FROM n GROUP BY 1),
cuts0 AS (
  SELECT n.way_id, n.ord
  FROM n JOIN passes p ON p.node_id = n.node_id
  WHERE n.ord = n.first_ord OR n.ord = n.last_ord OR p.c >= 2),
span0 AS (
  SELECT way_id, ord AS start_ord, lead(ord) OVER w AS end_ord
  FROM cuts0 WINDOW w AS (PARTITION BY way_id ORDER BY ord)),
mid AS (
  SELECT s.way_id, (s.start_ord + s.end_ord) / 2 AS ord
  FROM span0 s
  JOIN n a ON a.way_id = s.way_id AND a.ord = s.start_ord
  JOIN n z ON z.way_id = s.way_id AND z.ord = s.end_ord
  WHERE s.end_ord IS NOT NULL AND a.node_id = z.node_id
    AND s.end_ord - s.start_ord >= 2),
cuts AS (SELECT way_id, ord FROM cuts0 UNION SELECT way_id, ord FROM mid),
span AS (
  SELECT way_id, ord AS start_ord, lead(ord) OVER w AS end_ord,
         (row_number() OVER w) - 1 AS segment_index
  FROM cuts WINDOW w AS (PARTITION BY way_id ORDER BY ord))
SELECT s.way_id, s.segment_index, s.start_ord, s.end_ord, a.node_id AS from_node_id, z.node_id AS to_node_id
FROM span s
JOIN n a ON a.way_id = s.way_id AND a.ord = s.start_ord
JOIN n z ON z.way_id = s.way_id AND z.ord = s.end_ord
WHERE s.end_ord IS NOT NULL
"""

#: 行き止まりの枝を外す支度: 区間の端（`_end`。区間1つに端2つ）と、頂点ごとの端の数（`_degree`）と、端が1つの頂点（`_leaf`）。
#: 区間は道と始まりの位置で指す。
_PRUNE_START = """
CREATE TEMP TABLE _end ON COMMIT DROP AS
SELECT way_id, start_ord, from_node_id AS node_id FROM _span
UNION ALL
SELECT way_id, start_ord, to_node_id FROM _span;
CREATE INDEX ON _end (node_id);
CREATE INDEX ON _end (way_id, start_ord);
CREATE TEMP TABLE _degree ON COMMIT DROP AS SELECT node_id, count(*)::int AS degree FROM _end GROUP BY node_id;
ALTER TABLE _degree ADD PRIMARY KEY (node_id);
CREATE TEMP TABLE _leaf ON COMMIT DROP AS SELECT node_id FROM _degree WHERE degree = 1;
ANALYZE _end, _degree;
"""

#: 端が1つの頂点に端を持つ区間を外し、外した区間の端の数だけ頂点の端の数を減らし、端が1つになった頂点を次の`_leaf`にする。
#: 1回で外れるのは枝の先の1区間ずつなので、`_leaf`が空になるまで繰り返す。外す区間を毎回全部の区間から探さず、前の回で
#: 端の数が減った頂点からだけ探す。枝を刈る操作は PostGIS に無く、pgRouting は入れていないので、ここで繰り返す。
_PRUNE_STEP = """
CREATE TEMP TABLE _drop ON COMMIT DROP AS SELECT DISTINCT e.way_id, e.start_ord FROM _end e JOIN _leaf l USING (node_id);
CREATE TEMP TABLE _touched ON COMMIT DROP AS
SELECT e.node_id, count(*)::int AS ends FROM _end e JOIN _drop d USING (way_id, start_ord) GROUP BY e.node_id;
DELETE FROM _end e USING _drop d WHERE e.way_id = d.way_id AND e.start_ord = d.start_ord;
UPDATE _degree g SET degree = g.degree - t.ends FROM _touched t WHERE g.node_id = t.node_id;
TRUNCATE _leaf;
INSERT INTO _leaf SELECT node_id FROM _degree JOIN _touched USING (node_id) WHERE degree = 1;
DROP TABLE _drop, _touched;
"""

#: 外したあとの道の範囲を、残った区間の範囲に縮める（区間が残らなければ道を外す）。道の残る区間は参照ノード列の順に
#: 続いている——途中の区間だけが外れるには、その区間の端の頂点が端1つになる必要があるが、前後の区間が残る間は両端とも端を
#: 2つ以上持つ。
_NARROW_WAYS = """
CREATE TEMP TABLE _kept ON COMMIT DROP AS
SELECT s.way_id, min(s.start_ord) AS first_ord, max(s.end_ord) AS last_ord
FROM _span s
WHERE EXISTS (SELECT FROM _end e WHERE e.way_id = s.way_id AND e.start_ord = s.start_ord)
GROUP BY s.way_id;
DELETE FROM _way w WHERE NOT EXISTS (SELECT FROM _kept k WHERE k.way_id = w.way_id);
UPDATE _way w SET first_ord = k.first_ord, last_ord = k.last_ord FROM _kept k WHERE k.way_id = w.way_id;
DROP TABLE _span, _end, _degree, _leaf, _kept;
"""

#: 区間の形と長さと方位（`_seg`）。形は、切った位置の間の頂点をそのまま並べたもの。
#:
#: 長さは測地線（楕円体）で測る。利用者が見る距離であり、時間コストの分母でもある。
#: 球で近似しても費用は変わらないので、近似する理由が無い。
_SEGMENTS = f"""
CREATE TEMP TABLE _seg ON COMMIT DROP AS
WITH pts AS (
  SELECT w.way_id, dp.path[1] AS ord, dp.geom AS pt
  FROM _way w, ST_DumpPoints(w.geom) AS dp),
built AS (
  SELECT s.way_id, s.segment_index, s.from_node_id, s.to_node_id,
         ST_MakeLine(p.pt ORDER BY p.ord) AS geom
  FROM _span s JOIN pts p
    ON p.way_id = s.way_id AND p.ord BETWEEN s.start_ord AND s.end_ord
  GROUP BY s.way_id, s.segment_index, s.from_node_id, s.to_node_id)
SELECT way_id AS osm_way_id, segment_index::smallint AS segment_index, from_node_id, to_node_id, geom,
       ST_Length(geom::geography)::real AS distance_m,
       ({bearing_sql("ST_StartPoint(geom)", "ST_EndPoint(geom)")})::real AS bearing_deg
FROM built
"""

#: 表へ入れられない区間。数を出してから落とす——黙って減ると、次に数えたときに
#: 「取り込めていない」のか「元から無い」のかが分からない。
_USABLE = ("bearing_deg IS NOT NULL AND distance_m > 0"
           " AND NOT ST_IsEmpty(geom) AND ST_NumPoints(geom) >= 2")

_COUNT_UNUSABLE = f"""
SELECT count(*) FILTER (WHERE bearing_deg IS NULL)                        AS no_bearing,
       count(*) FILTER (WHERE distance_m <= 0)                            AS zero_length,
       count(*) FILTER (WHERE ST_IsEmpty(geom) OR ST_NumPoints(geom) < 2) AS degenerate
FROM _seg WHERE NOT ({_USABLE})
"""

_INSERT_NODES = """
INSERT INTO road_nodes (osm_node_id)
SELECT from_node_id FROM _seg
UNION
SELECT to_node_id FROM _seg
"""

_INSERT_WAYS = """
INSERT INTO road_ways (osm_way_id)
SELECT DISTINCT osm_way_id FROM _seg
"""

_INSERT_EDGES = """
INSERT INTO road_edges (osm_way_id, segment_index, from_node_id, to_node_id,
                        geom, distance_m, bearing_deg)
SELECT osm_way_id, segment_index, from_node_id, to_node_id,
       geom, distance_m, bearing_deg
FROM _seg
"""

#: 頂点ごとの本数: 頂点を端に持つ区間の端の数。どの頂点も区間の端なので、どの頂点も行を持つ。
_INSERT_BRANCHES = """
INSERT INTO node_branches (osm_node_id, branch_count)
SELECT node_id, count(*)
FROM (SELECT from_node_id AS node_id FROM road_edges UNION ALL SELECT to_node_id FROM road_edges) e
GROUP BY node_id
"""


def _column(material_id: str, values: list) -> MaterialColumn:
    """事実の値の並びを、区分の判定が読む列にする（分類は語彙の番号、ほかは数。真偽は1.0/0.0、値なしはNaN）。"""
    if MATERIAL_CATALOG[material_id].dtype == "categorical":
        return CategoricalColumn.encode(values)
    return float_array(values)


async def _drop_attached(conn: asyncpg.Connection, road_classes: RoadClassDefinitions) -> tuple[int, int]:
    """車道に付く区分に当たる道を`_way`から外し、外した道の数と事実の値の組の数を返す。区分は道の事実の値の組ごとに当てる
    （値は道1本ごとに決まる）——道の数だけ行をプロセスへ取り出さない。"""
    keys = attached_fact_keys(road_classes)
    combos = [row["facts"] for row in await conn.fetch("SELECT DISTINCT facts FROM _way")]
    values = [json.loads(combo) for combo in combos]
    facts = {key: _column(key, [row[i] for row in values]) for i, key in enumerate(keys)}
    attached = selected_rows(road_classes, road_classes.attached_classes, facts, len(combos))
    dropped = await conn.execute("DELETE FROM _way WHERE facts = ANY($1::text[])",
                                 [combo for combo, hit in zip(combos, attached, strict=True) if hit])
    return affected_rows(dropped), len(combos)


async def _prune_dead_ends(conn: asyncpg.Connection) -> int:
    """行き止まりの枝を外し、道の範囲を残った区間に縮める。繰り返した回数を返す。"""
    await conn.execute(_PRUNE_START)
    rounds = 0
    while await conn.fetchval("SELECT EXISTS (SELECT FROM _leaf)"):
        await conn.execute(_PRUNE_STEP)
        rounds += 1
    await conn.execute(_NARROW_WAYS)
    return rounds


async def derive(conn: asyncpg.Connection, *, road_classes: RoadClassDefinitions) -> None:
    started = time.perf_counter()

    async with conn.transaction():
        await conn.execute(_decode_ways_sql(attached_fact_keys(road_classes)))
        ways = await conn.fetchval("SELECT count(*) FROM _way")
        attached, combos = await _drop_attached(conn, road_classes)
        await conn.execute("ANALYZE _way")
        logger.info("道 %d本を読み、車道に付く道 %d本を外した（事実の値の組 %d）。区間へ切る", ways, attached, combos)
        await conn.execute(_SPANS)
        spans = await conn.fetchval("SELECT count(*) FROM _span")
        rounds = await _prune_dead_ends(conn)
        await conn.execute("ANALYZE _way")
        logger.info("行き止まりの枝を外した: 区間の候補 %d本から、%d回 / 残る道 %d本", spans, rounds,
                    await conn.fetchval("SELECT count(*) FROM _way"))
        await conn.execute(_SPANS)
        await conn.execute("ANALYZE _span")
        await conn.execute(_SEGMENTS)
        logger.info("切り終えた: 区間の候補 %d本。表へ入れる",
                    await conn.fetchval("SELECT count(*) FROM _seg"))

        [unusable] = await conn.fetch(_COUNT_UNUSABLE)
        if any(unusable.values()):
            logger.warning(
                "表へ入れられない区間を落とした: 方位が定義できない %d本 / 長さ0 %d本 / "
                "頂点不足 %d本", unusable["no_bearing"], unusable["zero_length"],
                unusable["degenerate"])
            await conn.execute(f"DELETE FROM _seg WHERE NOT ({_USABLE})")
        await conn.execute("ANALYZE _seg")

        # 外部キーがある以上、参照する側とされる側は1文で空にする（2文に分けると
        # 同じトランザクション内でも「参照されている表は削除できない」で止まる）。CASCADEは、これらを外部キーで指す
        # 値の表も空にする——区間・道・頂点を作り直せば、その値は後ろの段が書き直す。
        await conn.execute("TRUNCATE road_edges, road_nodes, road_ways CASCADE")
        # 外部キーが指す先を先に作る。
        nodes = await conn.execute(_INSERT_NODES)
        await conn.execute(_INSERT_WAYS)
        edges = await conn.execute(_INSERT_EDGES)
        await conn.execute(_INSERT_BRANCHES)

    logger.info("導出完了: way %d本 → 区間 %d本 / ノード %d点 / %.1f秒",
                ways, affected_rows(edges), affected_rows(nodes), time.perf_counter() - started)

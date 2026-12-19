"""OSM の規制（ルートと所要時間が読む）を作り、区間と曲がる所へ当てる。規制1件の判断は`domain/osm_regulations.py`が持つ。

**道のタグから作る規制は、道の全区間へ当てる**。曲がりの禁止の関係から作る規制は、経由の点で入る区間から出る区間への
曲がりに当てる: 入る区間は`from`の道の区間のうち経由の点を端に持つ区間（経由の点へ向かう向き）、出る区間は`to`の道の区間のうち経由の点を
端に持つ区間で、`no_*`はその出口を、`only_*`は経由の点から出る区間のうち`to`のどの出口でもないもの（`from`の道へ折り返す区間も）を
禁じる。`from`か`to`が複数なら、入る区間のどれからも同じに禁じる。`from`か`to`が無い関係と、メンバーの道のどれかが経由の点を端に持つ区間を
ちょうど1つ持たない関係（道が経由の点で切れていない・道路網に無い道を指す）は当てない。
"""

import json
import logging
from collections import Counter
from dataclasses import astuple

import asyncpg

from app.batch.derive_way_directions import direction_sql
from app.batch.regulation_rows import copy_regulations
from app.domain.material_sql import sql_literals
from app.domain.osm_regulations import (
    OSM_TURN_REGULATION_KIND,
    READ_KEYS,
    RESTRICTION_READ_KEYS,
    VIA_ROLE,
    turn_restriction,
    way_regulations,
)
from app.domain.traffic import normalized_text_sql
from app.domain.traffic_regulation import RegulationPlace, RegulationShape, RegulationSource
from app.infrastructure.osm_conditional import read_conditionals
from app.infrastructure.source_models import OSM_RESTRICTIONS_SOURCE_SQL, WAYS_SOURCE_SQL

logger = logging.getLogger("ridecompass.osm_regulation_hits")


def _keys_sql(keys: tuple[str, ...]) -> str:
    return f"ARRAY[{sql_literals(keys)}]"


def _read_tags_sql(tags: str, keys: tuple[str, ...]) -> str:
    """タグの JSON`tags`のうち鍵`keys`の値だけを、比べる形（`domain/traffic.py: normalized_text_sql`）にした JSON の文字。"""
    return (f"(SELECT jsonb_object_agg(key, {normalized_text_sql('value')}) FROM jsonb_each_text({tags})"
            f" WHERE key = ANY({_keys_sql(keys)}))::text")

#: OSM の規制を作るかもしれない道（規制を作るタグのどれかを持つ道路網の道）と、物理の通行方向・通行方向を決めたタグ。タグは`READ_KEYS`の
#: 値だけを渡す。
_OSM_WAYS_SQL = f"""
WITH o AS MATERIALIZED (
  SELECT w.osm_way_id AS id, w.tags, d.direction AS physical
  FROM {WAYS_SOURCE_SQL} w JOIN way_directions d USING (osm_way_id)
  WHERE w.tags ?| {_keys_sql(READ_KEYS)}
)
SELECT o.id AS osm_way_id, o.physical, t.tag_key AS decided_by, {_read_tags_sql("o.tags", READ_KEYS)} AS tags
FROM o JOIN ({direction_sql("SELECT id, tags FROM o")}) t USING (id)
"""

#: OSM の道の規制を、道の全区間へ当てる。
_OSM_WAY_HITS_SQL = """
INSERT INTO edge_traffic_regulations (osm_way_id, segment_index, regulation_id, kind, place, forward)
SELECT e.osm_way_id, e.segment_index, r.regulation_id, r.kind, k.place, r.forward
FROM _osm_way_regulations r JOIN road_edges e USING (osm_way_id) JOIN traffic_regulation_kinds k USING (kind)
"""


#: 曲がりの禁止の関係（関係の id・メンバーの並び）と、`RESTRICTION_READ_KEYS`のタグ。
_OSM_RESTRICTIONS_SQL = f"""
SELECT r.relation_id, r.members, {_read_tags_sql("r.tags", RESTRICTION_READ_KEYS)} AS tags
FROM {OSM_RESTRICTIONS_SOURCE_SQL} r
"""

#: 曲がりの禁止を、入る区間（経由の点を端に持つ`from`の道の区間。経由の点へ向かう向き）から出る区間への曲がりへ当てる（当て方は
#: モジュールの説明）。区間の端は経由の点ごとに等号で引く（端の2列のどちらかで結ぶと、区間の全部を入る区間ごとに読み直す）。
_OSM_RESTRICTION_HITS_SQL = f"""
WITH ends AS MATERIALIZED (
  SELECT e.osm_way_id, e.segment_index, e.from_node_id AS node, false AS toward
  FROM road_edges e WHERE e.from_node_id IN (SELECT via FROM _osm_restrictions)
  UNION
  SELECT e.osm_way_id, e.segment_index, e.to_node_id, true FROM road_edges e WHERE e.to_node_id IN (SELECT via FROM _osm_restrictions)
), member AS (
  SELECT r.regulation_id, r.is_from, r.mandatory, r.via, e.osm_way_id, e.segment_index, e.toward,
         count(*) OVER (PARTITION BY r.regulation_id, r.is_from, r.way) AS n
  FROM _osm_restrictions r JOIN ends e ON e.node = r.via AND e.osm_way_id = r.way
), placed AS (
  SELECT r.regulation_id FROM _osm_restrictions r
  LEFT JOIN member m ON (m.regulation_id, m.is_from, m.osm_way_id) = (r.regulation_id, r.is_from, r.way)
  GROUP BY r.regulation_id
  HAVING bool_and(m.n IS NOT DISTINCT FROM 1) AND bool_or(r.is_from) AND bool_or(NOT r.is_from)
)
INSERT INTO edge_traffic_regulations (osm_way_id, segment_index, regulation_id, kind, place, forward, exit_osm_way_id,
                                      exit_segment_index)
SELECT DISTINCT en.osm_way_id, en.segment_index, en.regulation_id, '{OSM_TURN_REGULATION_KIND.value}', '{RegulationPlace.TURN.value}',
       en.toward, x.osm_way_id, x.segment_index
FROM member en JOIN placed USING (regulation_id) JOIN ends x ON x.node = en.via
WHERE en.is_from AND EXISTS (SELECT FROM member t WHERE t.regulation_id = en.regulation_id AND NOT t.is_from
                             AND (t.osm_way_id, t.segment_index) = (x.osm_way_id, x.segment_index)) <> en.mandatory
"""

#: 曲がる所に1つも当たらなかった OSM の曲がりの禁止の数。
_OSM_UNHIT_RESTRICTIONS_SQL = f"""SELECT count(*) FROM traffic_regulations t WHERE t.source = '{RegulationSource.OSM.value}'
  AND t.kind = '{OSM_TURN_REGULATION_KIND.value}'
  AND NOT EXISTS (SELECT FROM edge_traffic_regulations h WHERE h.regulation_id = t.regulation_id)"""


async def _write_osm(conn: asyncpg.Connection) -> tuple[Counter[str], int]:
    """OSM のタグから規制を作って書く。種類ごとの規制の数と、読めなかった時間帯つきの値の数。"""
    regulations: list[tuple[str, str, str, str]] = []
    slots: list[tuple[object, ...]] = []
    way_hits: list[tuple[str, int, str, bool | None]] = []
    unreadable = 0
    for row in await conn.fetch(_OSM_WAYS_SQL):
        built, failed = way_regulations(*read_conditionals(json.loads(row["tags"])), row["physical"], row["decided_by"])
        unreadable += failed
        for regulation in built:
            regulation_id = f"osm-way-{row['osm_way_id']}-{regulation.kind.value}"
            regulations.append((regulation_id, regulation.kind.value, RegulationShape.LINE.value, RegulationSource.OSM.value))
            slots.extend((regulation_id, number, *astuple(slot)) for number, slot in enumerate(regulation.slots, start=1))
            way_hits.append((regulation_id, row["osm_way_id"], regulation.kind.value, regulation.forward))
    await copy_regulations(conn, regulations, slots)
    await conn.execute("CREATE TEMP TABLE _osm_way_regulations (regulation_id text, osm_way_id bigint, kind text, forward boolean)"
                       " ON COMMIT DROP")
    await conn.copy_records_to_table("_osm_way_regulations", records=way_hits,
                                     columns=["regulation_id", "osm_way_id", "kind", "forward"])
    await conn.execute(_OSM_WAY_HITS_SQL)
    return Counter(kind for _, kind, _, _ in regulations), unreadable


async def _write_osm_restrictions(conn: asyncpg.Connection) -> tuple[int, int, int]:
    """OSM の曲がりの禁止の関係から規制を作って書き、曲がる所へ当てる。作った規制の数と、曲がる所に当たらなかった数と、読めなかった
    値の数。"""
    regulations: list[tuple[str, str, str, str]] = []
    slots: list[tuple[object, ...]] = []
    members_at_via: set[tuple[str, int, bool, bool, int]] = set()
    unreadable = 0
    for row in await conn.fetch(_OSM_RESTRICTIONS_SQL):
        built, failed = turn_restriction(*read_conditionals(json.loads(row["tags"] or "{}")))
        unreadable += failed
        if built is None:
            continue
        members = json.loads(row["members"])
        (via,) = (ref for _, role, ref in members if role == VIA_ROLE)
        regulation_id = f"osm-restriction-{row['relation_id']}"
        regulations.append((regulation_id, OSM_TURN_REGULATION_KIND.value, RegulationShape.POINT.value, RegulationSource.OSM.value))
        slots.extend((regulation_id, number, *astuple(slot)) for number, slot in enumerate(built.slots, start=1))
        members_at_via.update((regulation_id, via, built.mandatory, role == "from", ref)
                              for kind, role, ref in members if kind == "w" and role in ("from", "to"))
    await copy_regulations(conn, regulations, slots)
    await conn.execute("CREATE TEMP TABLE _osm_restrictions (regulation_id text, via bigint, mandatory boolean, is_from boolean,"
                       " way bigint) ON COMMIT DROP")
    await conn.copy_records_to_table("_osm_restrictions", records=members_at_via,
                                     columns=["regulation_id", "via", "mandatory", "is_from", "way"])
    await conn.execute(_OSM_RESTRICTION_HITS_SQL)
    return len(regulations), await conn.fetchval(_OSM_UNHIT_RESTRICTIONS_SQL), unreadable


async def write(conn: asyncpg.Connection) -> None:
    """OSM の道のタグと曲がりの禁止の関係から規制を作って書き、区間と曲がる所へ当てる（当て方はモジュールの説明）。"""
    osm_counts, unreadable = await _write_osm(conn)
    logger.info("OSM の交通規制: 種類ごと %s。読めなかった時間帯つきの値 %d", osm_counts, unreadable)
    restrictions, unhit, unreadable = await _write_osm_restrictions(conn)
    logger.info("OSM の曲がりの禁止: %d件（曲がる所に当たらなかった %d件）。読めなかった値 %d", restrictions, unhit, unreadable)

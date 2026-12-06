"""交通規制を、規制と条件の組（`traffic_regulations`・`traffic_regulation_slots`）にし、区間へ当てる
（`edge_traffic_regulations`）。規制は2つの出どころ（`domain/traffic_regulation.py: RegulationSource`）から作る——OSM のタグから作る
規制（`domain/osm_regulations.py`）をルートと所要時間が読み、JARTIC の配布の規制は地図の参考の層だけが読む。

**OSM の規制は、道のタグから作る規制を道の全区間へ当てる**。曲がりの禁止の関係から作る規制は、経由の点で入る区間から出る区間への
曲がりに当てる: 入る区間は`from`の道の区間のうち経由の点を端に持つ区間（経由の点へ向かう向き）、出る区間は`to`の道の区間のうち経由の点を
端に持つ区間で、`no_*`はその出口を、`only_*`は経由の点から出る区間のうち`to`のどの出口でもないもの（`from`の道へ折り返す区間も）を
禁じる。`from`か`to`が複数なら、入る区間のどれからも同じに禁じる。`from`か`to`が無い関係と、メンバーの道のどれかが経由の点を端に持つ区間を
ちょうど1つ持たない関係（道が経由の点で切れていない・道路網に無い道を指す）は当てない。

規制がいつ・誰に効くかは畳まずに組のまま持ち、通る時刻に効くかは読む側が`domain/traffic_regulation.py: active_between`で
決める。

**JARTIC の規制は、配布の形から SQL で区間へ当てる**（`_hit_lines`・`_AREA_HITS_SQL`・`_hit_points`）。配布は道の番号を
持たず、形だけで道を指すので、形の近さで当てる。

- **線の規制**は、線から探す半径の帯に、区間の長さと線の長さの短い方の一定の割合以上が入り、区間のうち帯に入る部分の向きが線のそばの
  向きと揃う（同じ向きか逆向きの、較正値の向きの差の中）区間へ当てる——線を横切るだけの区間と、長い線の端が交差点の先へ少しはみ出しただけの
  区間には当てない。向きを持つ規制（一方通行）は、線の走れる向き（`source_models.py: JARTIC_REGULATIONS_SOURCE_SQL`の
  `travel_along`）に区間を物理の通行方向（`way_directions.direction`）で走れる区間にだけ当て、走れる向きの逆に効く。走れる向きの
  読めない線は当てない。区間の向かいの線の点に一番近い道が道路網の外の道なら、その区間には当てない（下の点の規制と同じ）。帯に入れば
  上下線の反対側の区間にも当たる。
- **当てる区間が段の違う別の道へ重なって分かれた線は当てない**——配布の線は段（高架・地上・地下）を持たず、首都高の高架とその下の
  一般道のように真上・真下に重なる道の両方に掛かる。当てる区間に、橋かトンネルの区間と、当てる区間どうしでつながらない別の道（路線番号か、
  無ければ名前で比べる。どちらかに無ければ別の道と見る）の地面の区間があり、地面の区間の長さの割合以上が橋かトンネルの区間から探す半径の中にあれば、どちらの段の
  規制か決められない。
- **面の規制**は、区間の長さのうち割合以上が面の中にある区間へ当てる。
- **点の規制と、交差点の手前の点の規制（曲がる所・区間の終わり）**は、規制地点から探す半径の中で一番近い区間へ当てる。一番近い道が
  道路網の外の道（駐車場の通路・構内の道・歩道等。`OFF_NETWORK_WAYS_SQL`）なら当てない——規制はそうした道の上にも掛かり、当てると
  近くの道路網の道を塞ぐ。交差点の手前の点は、区間を規制地点に近い方の端へ向かって通る向きに当て（物理で片向きの道では、走れる向きのときだけ。
  線の規制と同じ）、規制地点が分かれ道に重なる
  （説明書の交差点中央部）なら、規制地点の代わりに、規制地点に重ならない進入方向の点ごとに一番近い区間へ当てる。曲がる所の規制は
  入る区間にだけ当て、出る区間を持たない。点の規制は当てた区間にだけ効き、上下線の反対側へは足さない。
"""

import json
import logging
import time
from collections import Counter
from dataclasses import astuple

import asyncpg

from app.batch.common import affected_rows, format_duration
from app.batch.derive_way_directions import direction_sql
from app.domain.divided_carriageway import ident_sql
from app.domain.geo import bearing_sql, degrees_covering_m, turn_deg_sql
from app.domain.material_sql import IS_BRIDGE_SQL, IS_TUNNEL_SQL, sql_literals
from app.domain.osm_regulations import (
    OSM_TURN_REGULATION_KIND,
    READ_KEYS,
    RESTRICTION_READ_KEYS,
    turn_restriction,
    way_regulations,
)
from app.domain.traffic import DIRECTION_BACKWARD, INTERSECTION_DEGREE_THRESHOLD, one_way_sql
from app.domain.tuning import REGULATION_BEARING_TOLERANCE_ID, require_tuning
from app.domain.traffic_regulation import (
    REGULATION_SPECS,
    SLOT_FIELDS,
    RegulationPlace,
    RegulationShape,
    RegulationSource,
)
from app.infrastructure.source_models import (
    JARTIC_REGULATIONS_SOURCE_SQL,
    OFF_NETWORK_WAYS_SQL,
    OSM_RESTRICTIONS_SOURCE_SQL,
    REGULATION_KIND_CODES,
    WAYS_SOURCE_SQL,
    ways_lookup_sql,
    regulation_slots,
)

logger = logging.getLogger("ridecompass.derive_traffic_regulations")

#: 共通規制種別コードが`$1`のどれかの規制。
_READ_SQL = (f"SELECT regulation_id, kind AS code, slots::text AS slots, shape FROM {JARTIC_REGULATIONS_SOURCE_SQL} r"
             " WHERE kind = ANY($1::text[])")

#: 規制地点からこの距離（m）の中の分かれ道は、規制地点が重なる（説明書の交差点中央部。規制地点では入る区間が決まらない）とみなす。
_JUNCTION_NEAR_M = 3.0
#: 進入方向の点が規制地点に重なる（向きを表さない）とみなす距離（m）。
_POINT_NEAR_M = 5.0
#: 線の帯を切る片の頂点の数の上限。帯は長い線の周りの大きな多角形で、そのままでは索引で絞れず、重なりの計算も重いので、
#: `ST_Subdivide`で小さな片に切ってから区間と重ねる。
_BAND_PIECE_VERTICES = 32


#: 道路網の外の道の形の一時表。空間の索引と統計を持たせ、道路網の外かを引く文が、道の表の統計によらず索引で近い道だけを引くように
#: する（道のタグの条件を重ねた絞り込みは、残る行を少なく見積もられやすく、そう見積もられると道の全件と当たりの総当たりになる）。
_OFF_NETWORK = f"CREATE TEMP TABLE _off_network ON COMMIT DROP AS SELECT geom FROM {OFF_NETWORK_WAYS_SQL} w"


def _off_network_nearer_sql(point: str, distance: str, box: str) -> str:
    """点`point`から道路網の区間までの距離`distance`より近い、道路網の外の道（一時表`_off_network`）があるか（`box`は前置フィルタの度の幅）。"""
    return (f"EXISTS (SELECT FROM _off_network w WHERE ST_DWithin(w.geom, {point}, {box})"
            f" AND ST_Distance(w.geom::geography, ({point})::geography) < {distance})")


#: JARTIC の規制と、種類の当たる場所・向きを持つか・配布の形。
_JARTIC = f"""traffic_regulations t JOIN traffic_regulation_kinds k USING (kind) JOIN {JARTIC_REGULATIONS_SOURCE_SQL} j USING (regulation_id)
  WHERE t.source = '{RegulationSource.JARTIC.value}'"""
_INSERT_HITS = "INSERT INTO edge_traffic_regulations (osm_way_id, segment_index, regulation_id, kind, place, forward)"


async def _step(conn: asyncpg.Connection, name: str, *statements: tuple) -> None:
    """当てる段の一歩`name`の文`statements`（文と引数の組）を順に打ち、かかった時間をログへ出す。"""
    started = time.perf_counter()
    for sql, *args in statements:
        await conn.execute(sql, *args)
    logger.info("JARTIC の交通規制を当てる一歩 %s 完了 / %s", name, format_duration(time.perf_counter() - started))


#: 線の規制を区間へ当てる段の一時表。段ごとに索引と統計を持たせ、所要を一歩ごとにログへ出す（`_hit_lines`）。
#: 当てる線（`$1`は探す半径（m））。向きを持つ規制は、線を走れる向きに揃える。
_LINES = f"""CREATE TEMP TABLE _lines ON COMMIT DROP AS
SELECT t.regulation_id, t.kind, k.place, k.directed, ST_Length(j.geom::geography) AS line_m,
       CASE WHEN k.directed AND NOT j.travel_along THEN ST_Reverse(j.geom) ELSE j.geom END AS line,
       ST_Buffer(j.geom::geography, $1::float8)::geometry AS band
FROM {_JARTIC} AND t.shape = '{RegulationShape.LINE.value}' AND k.place = '{RegulationPlace.EDGE.value}'
  AND ST_Length(j.geom) > 0 AND (NOT k.directed OR j.travel_along IS NOT NULL)
"""
#: 線ごとに、帯に入る区間と、区間のうち帯に入る部分`covered`とその長さ。
_LINE_COVERED = f"""CREATE TEMP TABLE _line_covered ON COMMIT DROP AS
SELECT regulation_id, osm_way_id, segment_index, sum(ST_Length(part::geography)) AS covered_m, ST_Collect(part) AS covered
FROM (SELECT p.regulation_id, e.osm_way_id, e.segment_index, ST_Intersection(e.geom, p.piece) AS part
      FROM (SELECT regulation_id, ST_Subdivide(band, {_BAND_PIECE_VERTICES}) AS piece FROM _lines) p
      JOIN road_edges e ON ST_Intersects(e.geom, p.piece)) x
GROUP BY 1, 2, 3
"""
#: 線ごとの、帯に入る区間の形をまとめたもの（線から一番近い道路網の道までの距離を、区間を1本ずつ引き直さずに1回で引く）。
_LINE_NETWORK = """CREATE TEMP TABLE _line_network ON COMMIT DROP AS
SELECT c.regulation_id, ST_Collect(e.geom) AS geom FROM _line_covered c JOIN road_edges e USING (osm_way_id, segment_index) GROUP BY c.regulation_id
"""
#: 当たり（`$1`は長さの割合、`$2`は向きの差（度））。`turn_deg`は区間の向きから線のそばの向きへ回る角度（`turn_deg_sql`）。区間の向きは、帯に入る部分の
#: 区間の頭に近い端`cs`から尻に近い端`ce`を見た向きで（曲がった区間の片腕だけに沿う線も、沿う腕の向きで比べる）、線のそばの向きは、
#: `cs`と`ce`を線へ落とした2点を、線の頭に近い方から見た向き。`facing`は区間の向かいの線の点（区間の真ん中に一番近い線の点）、
#: `forward`は向きを持つ規制の効く向き（走れる向きが区間の形の向きの逆なら真）。
_LINE_HITS = f"""CREATE TEMP TABLE _line_hits ON COMMIT DROP AS
SELECT x.*, ({IS_BRIDGE_SQL} OR {IS_TUNNEL_SQL}) AS raised, {ident_sql('w')} AS ident
FROM (
  SELECT t.*, CASE WHEN t.directed THEN abs(t.turn_deg) > 180 - $2::float8 END AS forward
  FROM (
    SELECT s.regulation_id, s.kind, s.place, s.directed, e.osm_way_id, e.segment_index, e.from_node_id, e.to_node_id, e.geom, e.distance_m,
           d.direction, ST_ClosestPoint(s.line, ST_LineInterpolatePoint(e.geom, 0.5)) AS facing,
           {turn_deg_sql(bearing_sql("g.cs", "g.ce"),
                         bearing_sql("CASE WHEN f.a <= f.b THEN f.pa ELSE f.pb END", "CASE WHEN f.a <= f.b THEN f.pb ELSE f.pa END"))} AS turn_deg
    FROM _line_covered c JOIN _lines s USING (regulation_id) JOIN road_edges e USING (osm_way_id, segment_index)
    JOIN way_directions d USING (osm_way_id)
    CROSS JOIN LATERAL (SELECT ST_ClosestPoint(c.covered, ST_StartPoint(e.geom)) AS cs, ST_ClosestPoint(c.covered, ST_EndPoint(e.geom)) AS ce) g
    CROSS JOIN LATERAL (SELECT ST_LineLocatePoint(s.line, g.cs) AS a, ST_LineLocatePoint(s.line, g.ce) AS b,
                               ST_ClosestPoint(s.line, g.cs) AS pa, ST_ClosestPoint(s.line, g.ce) AS pb) f
    WHERE c.covered_m >= $1 * least(e.distance_m, s.line_m)) t
  WHERE abs(t.turn_deg) < $2::float8 OR abs(t.turn_deg) > 180 - $2::float8) x
LEFT JOIN LATERAL {ways_lookup_sql("x.osm_way_id")} w ON true
-- 向きを持つ規制は、物理で片向きの道では走れる向きに走れる区間にだけ当てる。
WHERE NOT (x.directed AND {one_way_sql("x.direction")} AND (x.direction = '{DIRECTION_BACKWARD}') <> x.forward)
"""
#: 区間の向かいの線の点に一番近い道が道路網の外の道なら、その区間の当たりを外す（`$1`は前置フィルタの度の幅）。一番近い道路網の
#: 道は、その線の帯に入る区間（`_line_network`）から引く（向かいの点は線の上にあり、探す半径の中の道路網の道はどれも帯に入る）。
_LINE_OFF_NETWORK = f"""DELETE FROM _line_hits x
WHERE {_off_network_nearer_sql("x.facing", """(SELECT ST_Distance(r.geom::geography, x.facing::geography)
                                               FROM _line_network r WHERE r.regulation_id = x.regulation_id)""", "$1")}"""
#: 段で分かれたかを見る組: 同じ規制の、橋かトンネルの区間`a`と、名乗り（`ident_sql`）が同じと言えない（どちらかに無ければ違うと見る）地面の区間`b`で、
#: `b`の長さの割合以上が`a`から探す半径の中にあるもの（`$1`は探す半径（m）、`$2`は長さの割合、`$3`は`$1`を覆う度の幅）。
_LINE_PAIRS = """CREATE TEMP TABLE _line_pairs ON COMMIT DROP AS
SELECT a.regulation_id, a.osm_way_id AS a_way, a.segment_index AS a_segment, b.osm_way_id AS b_way, b.segment_index AS b_segment
FROM _line_hits a JOIN _line_hits b ON b.regulation_id = a.regulation_id AND ST_DWithin(b.geom, a.geom, $3)
WHERE a.raised AND NOT b.raised
  AND NOT coalesce(a.ident = b.ident, false)
  AND ST_Length(ST_Intersection(b.geom, ST_Buffer(a.geom::geography, $1::float8)::geometry)::geography) >= $2 * b.distance_m
"""
#: 組を持つ規制の当てる区間を、規制ごとに区間の端の点を分け合うつながりへ分けた番号。区間の端は道のつなぎ目の点なので、端の点の
#: 重なりで見れば、高架と下の道のように端を持たずに交差するだけの区間はつながらない。
_LINE_PARTS = """CREATE TEMP TABLE _line_part ON COMMIT DROP AS
SELECT regulation_id, osm_way_id, segment_index,
       ST_ClusterDBSCAN(ST_Collect(ST_StartPoint(geom), ST_EndPoint(geom)), 0, 1) OVER (PARTITION BY regulation_id) AS part
FROM _line_hits WHERE regulation_id IN (SELECT regulation_id FROM _line_pairs)
"""
#: 段で分かれた線: 組の`a`と`b`が当てる区間でつながらない規制。
_LINE_STACKED = """CREATE TEMP TABLE _line_stacked ON COMMIT DROP AS
SELECT DISTINCT p.regulation_id
FROM _line_pairs p
JOIN _line_part pa ON (pa.regulation_id, pa.osm_way_id, pa.segment_index) = (p.regulation_id, p.a_way, p.a_segment)
JOIN _line_part pb ON (pb.regulation_id, pb.osm_way_id, pb.segment_index) = (p.regulation_id, p.b_way, p.b_segment)
WHERE pa.part <> pb.part
"""
_LINE_WRITE = f"""{_INSERT_HITS}
SELECT osm_way_id, segment_index, regulation_id, kind, place, forward FROM _line_hits
WHERE regulation_id NOT IN (SELECT regulation_id FROM _line_stacked)
"""


async def _hit_lines(conn: asyncpg.Connection, radius_m: float, edge_share: float, tolerance_deg: float, box: float) -> None:
    """線の規制の当たりを一時表`_line_hits`に作り、段で分かれた線を`_line_stacked`に置く（書き込みは呼び手）。"""
    await _step(conn, "線", (_LINES, radius_m), ("ANALYZE _lines",))
    await _step(conn, "帯の区間", (_LINE_COVERED, ), ("CREATE INDEX ON _line_covered (regulation_id)",), ("ANALYZE _line_covered",),
                (_LINE_NETWORK,), ("CREATE UNIQUE INDEX ON _line_network (regulation_id)",))
    await _step(conn, "向き", (_LINE_HITS, edge_share, tolerance_deg))
    await _step(conn, "道路網の外", (_LINE_OFF_NETWORK, box), ("CREATE INDEX ON _line_hits (regulation_id)",), ("ANALYZE _line_hits",))
    await _step(conn, "段の組", (_LINE_PAIRS, radius_m, edge_share, box), ("ANALYZE _line_pairs",))
    await _step(conn, "つながり", (_LINE_PARTS,), ("CREATE INDEX ON _line_part (regulation_id, osm_way_id, segment_index)",))
    await _step(conn, "段で分かれた線", (_LINE_STACKED,))


#: 面の規制の当たり。`$1`は長さの割合。
_AREA_HITS_SQL = f"""{_INSERT_HITS}
WITH a AS MATERIALIZED (
  SELECT t.regulation_id, t.kind, k.place, j.geom
  FROM {_JARTIC} AND t.shape = '{RegulationShape.AREA.value}' AND k.place = '{RegulationPlace.EDGE.value}')
SELECT DISTINCT e.osm_way_id, e.segment_index, a.regulation_id, a.kind, a.place, NULL::boolean
FROM a JOIN road_edges e ON e.geom && a.geom
WHERE ST_Length(ST_Intersection(e.geom, a.geom)::geography) >= $1 * e.distance_m
"""

#: 点の規制と交差点の手前の点の規制を区間へ当てる段の一時表（`_hit_points`）。
#: 当てる点（規制地点`p`と、交差点中央部の規制地点の進入方向の点`approach`）。
_POINTS = f"""CREATE TEMP TABLE _points ON COMMIT DROP AS
SELECT t.regulation_id, t.kind, k.place, k.directed, j.geom AS p, j.approach
FROM {_JARTIC} AND ((t.shape = '{RegulationShape.POINT.value}' AND k.place = '{RegulationPlace.EDGE.value}')
                    OR k.place <> '{RegulationPlace.EDGE.value}')
"""
#: 規制地点が分かれ道に重なる（説明書の交差点中央部）交差点の手前の点の規制。
_POINT_CENTERS = f"""CREATE TEMP TABLE _point_centers ON COMMIT DROP AS
SELECT DISTINCT s.regulation_id
FROM _points s JOIN road_edges e ON ST_DWithin(e.geom, s.p, {degrees_covering_m(_JUNCTION_NEAR_M)!r})
JOIN road_nodes n ON n.osm_node_id IN (e.from_node_id, e.to_node_id)
WHERE s.place <> '{RegulationPlace.EDGE.value}' AND n.branch_count >= {INTERSECTION_DEGREE_THRESHOLD}
  AND ST_DWithin((CASE n.osm_node_id WHEN e.from_node_id THEN ST_StartPoint(e.geom) ELSE ST_EndPoint(e.geom) END)::geography,
                 s.p::geography, {_JUNCTION_NEAR_M!r})
"""
#: 一番近い区間を引く点`q`: 規制地点か、交差点中央部なら規制地点に重ならない進入方向の点。
_POINT_QUERIES = f"""CREATE TEMP TABLE _point_queries ON COMMIT DROP AS
SELECT row_number() OVER () AS ref, x.* FROM (
  SELECT s.regulation_id, s.kind, s.place, s.directed, s.p, a.geom AS q
  FROM _points s JOIN _point_centers USING (regulation_id) CROSS JOIN LATERAL ST_Dump(s.approach) a
  WHERE NOT ST_DWithin(a.geom::geography, s.p::geography, {_POINT_NEAR_M!r})
  UNION ALL
  SELECT s.regulation_id, s.kind, s.place, s.directed, s.p, s.p FROM _points s
  WHERE s.regulation_id NOT IN (SELECT regulation_id FROM _point_centers)) x
"""
#: 点ごとに、探す半径を覆う度の幅（`$1`）の中で一番近い区間。一番近いものは区間の番号と距離だけで選び、形はあとから引く
#: （形を持ったまま選ぶと、選ぶための並べ替えが作業メモリから溢れる）。
_POINT_NEAR = """CREATE TEMP TABLE _point_near ON COMMIT DROP AS
SELECT r.*, n.osm_way_id, n.segment_index, e.geom, n.distance
FROM (SELECT DISTINCT ON (r.ref) r.ref, e.osm_way_id, e.segment_index, ST_Distance(e.geom::geography, r.q::geography) AS distance
      FROM _point_queries r JOIN road_edges e ON ST_DWithin(e.geom, r.q, $1)
      ORDER BY r.ref, distance, e.osm_way_id, e.segment_index) n
JOIN _point_queries r USING (ref) JOIN road_edges e USING (osm_way_id, segment_index)
"""
#: 半径の外の区間と、一番近い道が道路網の外の道の点を外す（`$1`は探す半径、`$2`はそれを覆う度の幅）。
_POINT_OFF_NETWORK = f"""DELETE FROM _point_near n WHERE n.distance > $1 OR {_off_network_nearer_sql("n.q", "n.distance", "$2")}"""
#: 交差点の手前の点は、区間を規制地点に近い方の端へ向かって通る向きに当て、物理で片向きの道では走れる向きの当たりだけを残す。
_POINT_WRITE = f"""{_INSERT_HITS}
SELECT DISTINCT x.osm_way_id, x.segment_index, x.regulation_id, x.kind, x.place, x.forward
FROM (SELECT n.*, CASE WHEN n.directed THEN ST_Distance(ST_EndPoint(n.geom)::geography, n.p::geography)
                                            < ST_Distance(ST_StartPoint(n.geom)::geography, n.p::geography) END AS forward
      FROM _point_near n) x
JOIN way_directions d USING (osm_way_id)
WHERE NOT (x.directed AND {one_way_sql("d.direction")} AND (d.direction = '{DIRECTION_BACKWARD}') = x.forward)
"""


async def _hit_points(conn: asyncpg.Connection, radius_m: float, box: float) -> None:
    """点の規制の当たりを一時表`_point_near`に作る（書き込みは呼び手）。"""
    await _step(conn, "点", (_POINTS,), ("ANALYZE _points",))
    await _step(conn, "交差点中央部", (_POINT_CENTERS,))
    await _step(conn, "引く点", (_POINT_QUERIES,), ("ANALYZE _point_queries",))
    await _step(conn, "一番近い区間", (_POINT_NEAR, box))
    await _step(conn, "道路網の外", (_POINT_OFF_NETWORK, radius_m, box))


#: 当たりの無い JARTIC の規制の数。
_UNMATCHED_SQL = f"""SELECT count(*) FROM traffic_regulations t WHERE t.source = '{RegulationSource.JARTIC.value}'
  AND NOT EXISTS (SELECT FROM edge_traffic_regulations h WHERE h.regulation_id = t.regulation_id)"""


def _keys_sql(keys: tuple[str, ...]) -> str:
    return f"ARRAY[{sql_literals(keys)}]"


def _read_tags_sql(tags: str, keys: tuple[str, ...]) -> str:
    """タグの JSON`tags`のうち鍵`keys`の値だけを、前後の空白を落とした小文字にした JSON の文字（タグの通行方向の引き当てと同じ正規化）。"""
    return (f"(SELECT jsonb_object_agg(key, lower(btrim(value))) FROM jsonb_each_text({tags})"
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


async def _copy_regulations(conn: asyncpg.Connection, regulations: list[tuple[str, str, str, str]],
                            slots: list[tuple[object, ...]]) -> None:
    """規制（ID・種類・形・出どころ）と時間帯の組（ID・組の番号・`SLOT_FIELDS`）を書く。"""
    await conn.copy_records_to_table("traffic_regulations", records=regulations, columns=["regulation_id", "kind", "shape", "source"])
    await conn.copy_records_to_table("traffic_regulation_slots", records=slots, columns=["regulation_id", "slot", *SLOT_FIELDS])


async def _write_osm(conn: asyncpg.Connection) -> tuple[Counter[str], int]:
    """OSM のタグから規制を作って書く。種類ごとの規制の数と、読めなかった時間帯つきの値の数。"""
    regulations: list[tuple[str, str, str, str]] = []
    slots: list[tuple[object, ...]] = []
    way_hits: list[tuple[str, int, str, bool | None]] = []
    unreadable = 0
    for row in await conn.fetch(_OSM_WAYS_SQL):
        built, failed = way_regulations(json.loads(row["tags"]), row["physical"], row["decided_by"])
        unreadable += failed
        for regulation in built:
            regulation_id = f"osm-way-{row['osm_way_id']}-{regulation.kind.value}"
            regulations.append((regulation_id, regulation.kind.value, RegulationShape.LINE.value, RegulationSource.OSM.value))
            slots.extend((regulation_id, number, *astuple(slot)) for number, slot in enumerate(regulation.slots, start=1))
            way_hits.append((regulation_id, row["osm_way_id"], regulation.kind.value, regulation.forward))
    await _copy_regulations(conn, regulations, slots)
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
        built, failed = turn_restriction(json.loads(row["tags"] or "{}"))
        unreadable += failed
        if built is None:
            continue
        members = json.loads(row["members"])
        (via,) = (ref for _, role, ref in members if role == "via")
        regulation_id = f"osm-restriction-{row['relation_id']}"
        regulations.append((regulation_id, OSM_TURN_REGULATION_KIND.value, RegulationShape.POINT.value, RegulationSource.OSM.value))
        slots.extend((regulation_id, number, *astuple(slot)) for number, slot in enumerate(built.slots, start=1))
        members_at_via.update((regulation_id, via, built.mandatory, role == "from", ref)
                              for kind, role, ref in members if kind == "w" and role in ("from", "to"))
    await _copy_regulations(conn, regulations, slots)
    await conn.execute("CREATE TEMP TABLE _osm_restrictions (regulation_id text, via bigint, mandatory boolean, is_from boolean,"
                       " way bigint) ON COMMIT DROP")
    await conn.copy_records_to_table("_osm_restrictions", records=members_at_via,
                                     columns=["regulation_id", "via", "mandatory", "is_from", "way"])
    await conn.execute(_OSM_RESTRICTION_HITS_SQL)
    return len(regulations), await conn.fetchval(_OSM_UNHIT_RESTRICTIONS_SQL), unreadable


async def derive(conn: asyncpg.Connection, *, edge_share: float, match_radius_m: float, bearing_tolerance_deg: float) -> None:
    """JARTIC の規制を、探す半径`match_radius_m`・長さの割合`edge_share`・向きの差`bearing_tolerance_deg`で区間へ当てる
    （当て方はモジュールの説明）。"""
    require_tuning({REGULATION_BEARING_TOLERANCE_ID: bearing_tolerance_deg}, 0 < bearing_tolerance_deg < 90,
                   "0より大きく90より小さい（90以上では線を横切る区間にも当たり、向きが決まらない）")
    started = time.perf_counter()
    read = await conn.fetch(_READ_SQL, list(REGULATION_KIND_CODES))
    # 宣言の形に無い規制（宣言を変える前の取込が採った形）は当てない。当てると、種類の表に無い場所・向きの当たりができる。
    regulations = [row for row in read if row["shape"] in REGULATION_SPECS[REGULATION_KIND_CODES[row["code"]]].shapes]
    if len(regulations) < len(read):
        logger.warning("種類の宣言の形に無い交通規制 %d件は当てていません（取り直すと取込が採らない）", len(read) - len(regulations))
    kinds = [REGULATION_KIND_CODES[row["code"]] for row in regulations]
    slots = [(row["regulation_id"], number, *astuple(slot))
             for row in regulations for number, slot in enumerate(regulation_slots(row["slots"]), start=1)]
    box = degrees_covering_m(match_radius_m)
    async with conn.transaction():
        await conn.execute("TRUNCATE edge_traffic_regulations, traffic_regulation_slots, traffic_regulations, traffic_regulation_kinds")
        # 種類の表は宣言の全部の種類を書く（規制と当たりの表がこの行を外部キーで指す）。
        await conn.copy_records_to_table(
            "traffic_regulation_kinds", records=[(kind.value, spec.place.value, spec.directed) for kind, spec in REGULATION_SPECS.items()],
            columns=["kind", "place", "directed"])
        osm_counts, unreadable = await _write_osm(conn)
        logger.info("OSM の交通規制: 種類ごと %s。読めなかった時間帯つきの値 %d", osm_counts, unreadable)
        restrictions, unhit, unreadable = await _write_osm_restrictions(conn)
        logger.info("OSM の曲がりの禁止: %d件（曲がる所に当たらなかった %d件）。読めなかった値 %d", restrictions, unhit, unreadable)
        if not regulations:
            logger.warning("JARTIC の交通規制が1件も取り込まれていません")
            return
        await _copy_regulations(
            conn, [(row["regulation_id"], kind.value, row["shape"], RegulationSource.JARTIC.value)
                   for row, kind in zip(regulations, kinds, strict=True)], slots)
        await _step(conn, "道路網の外の道", (_OFF_NETWORK,), ("CREATE INDEX ON _off_network USING gist (geom)",), ("ANALYZE _off_network",))
        await _hit_lines(conn, match_radius_m, edge_share, bearing_tolerance_deg, box)
        await _hit_points(conn, match_radius_m, box)
        hit_rows = {
            "線": affected_rows(await conn.execute(_LINE_WRITE)),
            "面": affected_rows(await conn.execute(_AREA_HITS_SQL, edge_share)),
            "点": affected_rows(await conn.execute(_POINT_WRITE)),
        }
        unmatched = await conn.fetchval(_UNMATCHED_SQL)
    logger.info("JARTIC の交通規制: %d件（種類ごと %s。条件の組 %d・うち自転車も対象 %d）。当たらなかった %d件。"
                "区間へ当てた行: 形ごと %s / %.1f秒",
                len(regulations), dict(Counter(kind.value for kind in kinds)), len(slots), sum(slot[2] for slot in slots),
                unmatched, hit_rows, time.perf_counter() - started)

"""標高のタイルを区間に沿った断面の点で引いて、区間の標高の断面（`edge_elevation`）にする。

**標高を拾う点は、区間を等しい道のりに分けた点**で、間隔は較正値（引数`profile_step_m`）以下にする。形状点で引くと、
点の間隔が描き手ごとにばらつき、細かく描いた道ほど標高データの揺らぎを登りとして積む。拾った点の標高は、次の順に直してから表に残す:

1. 橋・高架・トンネルとそのすぐ外の標高は使わず、両側を直線で結ぶ（`structure_gaps.py`）。橋かトンネルの区間は刻まずに両端だけを点にする。
2. 道に沿った平均に置き換える（`road_average.py`）。平均は続く先の道まで含めて取る——区間は交差点ごとに切れて短いので、区間の中だけで
   取ると、短い区間の勾配が標高データの誤差のまま残る。続く先は、頂点で一番まっすぐ続く道（`road_graph.py`）で、階段は道と勾配が
   続かないので選ばない。
3. 揺れの閾値（引数`profile_tolerance_m`）で間引く（`elevation_profile_sql`）。

標高の生データは DB に入れず、取得が置いた標高タイルの PNG を点ごとに引く（`infrastructure/dem_elevation.py`）。
**面のまま持つ派生は作らない**——面を読む出口は「そのまま見せる」か「線へ落とす」のどちらかで、面のままの中間結果を要る相手がいない。

このバッチは勾配の上限を持たない。
"""

import logging
import time

import asyncpg
import numpy as np
from numpy.typing import NDArray

from app.batch.common import affected_rows
from app.batch.road_average import GRADE_LENGTH_M, averaged_elevations
from app.batch.road_graph import RoadGraph
from app.batch.structure_gaps import BRIDGE, GROUND, TUNNEL, Gaps, Lines, structure_gaps
from app.domain.footpaths import STEPS_HIGHWAY
from app.domain.gsi_tiles import PRODUCT_PRIORITY
from app.domain.material_sql import IS_BRIDGE_SQL, IS_TUNNEL_SQL
from app.domain.tuning import (
    ELEVATION_PROFILE_STEP_ID,
    ELEVATION_PROFILE_TOLERANCE_ID,
    require_tuning,
)
from app.infrastructure import road_centerline
from app.infrastructure.binary_copy import read_columns, write_columns
from app.infrastructure.dem_elevation import elevations_at
from app.infrastructure.source_models import WAYS_SOURCE_SQL

logger = logging.getLogger("ridecompass.derive_elevation")

#: 1つの塊に入れる点の数の目安（点の表・番地の表・値の表がメモリに収まる大きさ）。全部の点を一度に一時の表へ載せると、
#: 本番（約5,500万点）では3つの表が約14GBになってVM のメモリ（12GB）に収まらず、ディスクを読み書きして点の数の比より
#: 2〜5倍遅くなった。本番の範囲で340万点までは、点の数に比例する速さで流れることを確かめた。
CHUNK_POINTS = 3_000_000

#: 区間の形と、種類（`structure_gaps.py`の番号）、断面の刻みの数・区間の番号・塊の番号。`$1`は刻みの上限（m）、`$2`は塊の点の数の目安。
#:
#: 刻みの数は「区間の長さ÷`$1`」の切り上げで、橋かトンネルの区間は1（両端だけ）。塊は、区間を始まりの点の geohash の順に
#: 並べ、点の数（刻み＋1）を積んで`$2`ごとに切る——geohash の順は近い区間を続けて並べるので、塊が狭い範囲にまとまり、
#: 塊の境をまたぐ標高のタイルが少ない。区間の番号は同じ順の0からの通しの番号。
_SHAPES = f"""CREATE TEMP TABLE _shape ON COMMIT DROP AS
SELECT c.*, row_number() OVER w - 1 AS road, ((sum(c.steps + 1) OVER w - 1) / $2::bigint)::int AS chunk
FROM (SELECT b.*, CASE WHEN b.kind <> {GROUND} THEN 1 ELSE greatest(1, ceil(b.distance_m / $1::float8))::int END AS steps
      FROM (SELECT e.osm_way_id, e.segment_index, e.geom, e.distance_m, e.from_node_id, e.to_node_id,
                   CASE WHEN {IS_TUNNEL_SQL} THEN {TUNNEL} WHEN {IS_BRIDGE_SQL} THEN {BRIDGE} ELSE {GROUND} END AS kind,
                   w.highway = '{STEPS_HIGHWAY}' AS stairs
            FROM road_edges e JOIN {WAYS_SOURCE_SQL} w ON w.osm_way_id = e.osm_way_id) b) c
WINDOW w AS (ORDER BY ST_GeoHash(ST_StartPoint(c.geom)), c.osm_way_id, c.segment_index)
"""
#: 区間の番号の順の、両端の頂点・長さ・種類・塊と、両端を出る向き（階段と、向きの決まらない端は NaN で、どこへも続かない）。
_ROADS = """
SELECT from_node_id, to_node_id, distance_m::float8, kind, chunk,
       coalesce(CASE WHEN NOT stairs THEN ST_Azimuth(ST_StartPoint(geom)::geography, ST_PointN(geom, 2)::geography) END, 'NaN'),
       coalesce(CASE WHEN NOT stairs THEN ST_Azimuth(ST_EndPoint(geom)::geography, ST_PointN(geom, -2)::geography) END, 'NaN')
FROM _shape ORDER BY road
"""
#: 区間`$1`の形の点。
_LINES = """
SELECT s.road, ST_X(d.geom), ST_Y(d.geom) FROM _shape s CROSS JOIN LATERAL ST_DumpPoints(s.geom) d
WHERE s.road = ANY($1::bigint[]) ORDER BY s.road, d.path
"""
#: 塊`$1`の区間と、塊の外の続く先の区間`$2`の、断面の点。点は地表の道のりで等しく置く（`geography`の内挿）。
#: 経緯度のまま内挿すると、東西と南北で1度の長さが違うぶん、曲がった区間で点の間隔がずれる。両端は内挿せずに形の端を使い、
#: 内挿の副問い合わせは`OFFSET 0`で外へ展開させない（展開されると経度と緯度の取り出しごとに内挿が走る）。
_POINTS = """
SELECT s.road, i, s.distance_m::float8 * i / s.steps, ST_X(p.geom), ST_Y(p.geom)
FROM _shape s
CROSS JOIN LATERAL generate_series(0, s.steps) AS i
CROSS JOIN LATERAL (
    SELECT CASE WHEN i = 0 THEN ST_StartPoint(s.geom)
                WHEN i = s.steps THEN ST_EndPoint(s.geom)
                ELSE ST_LineInterpolatePoint(s.geom::geography, i::float8 / s.steps)::geometry END AS geom
    OFFSET 0) p
WHERE s.chunk = $1 OR s.road = ANY($2::bigint[])
"""
#: 塊の区間の断面の点（値の無い点の標高は NaN）。塊ごとに`TRUNCATE`で空けて使い回す——取引の中で消した表のファイルは、取引の終わりまで
#: ディスクに残る。
_PROFILE_POINT = """CREATE TEMP TABLE IF NOT EXISTS _profile_point (
    road bigint, ord int, along_m float8, elev float8) ON COMMIT DROP
"""
_PROFILE_POINTS = """
SELECT s.osm_way_id, s.segment_index, p.ord, p.along_m, nullif(p.elev, 'NaN') AS elev FROM _profile_point p JOIN _shape s USING (road)
"""


def elevation_profile_sql(vertices: str, tolerance_m: str) -> str:
    """区間に沿って拾った点（標高の断面）を揺れの閾値で間引き、残した点の標高と位置を順に並べるSQL。

    `vertices`は`(osm_way_id, segment_index, ord, along_m, elev)`を返す関係。`along_m`は区間の始まりから
    道に沿って測った点の位置（m）。

    **間引きは、断面（横が道のり、縦が標高）に Douglas-Peucker をかける**（PostGIS の`ST_Simplify`。閾値`tolerance_m`はSQLの式で
    渡す）。閾値以下の揺れを消す。残る点の間の勾配は元の点の間の一番急な勾配を越えない（GraphHopper の ramer のならしと、そのあとの
    間引きと同じ）が、高さが閾値の数倍に満たない短い段は、前後の点と一緒になだらかに残ることがある。値の無い点をまたいで間引かない
    ——値のある点の続きごとに間引き、値の無い点は残す。残す点は、点の順（`ord`）を M の値に載せて取り戻す。

    値のある点が2つ未満の区間は返らない。返すのは残した点の標高`elevation_profile_m`（値の無い点はNULL）と位置
    `elevation_profile_along_m`。標高と勾配の要約は、道路網の配列を作るときにこの点から出す
    （`domain/elevation_profile.py: profile_summaries`）。
    """
    return f"""
-- 標高と位置は残す断面の点と同じ精度（real）に落としてから間引く。
WITH v AS (
    SELECT osm_way_id, segment_index, ord, along_m::real::float8 AS along_m, elev::real::float8 AS elev FROM ({vertices}) s),
-- 値の無い点で区切った、値のある点の続きの番号（値の無い点は次の続きの頭に入る）と、続きの中の値のある点の数。
runs AS (
    SELECT *, count(elev) OVER (PARTITION BY osm_way_id, segment_index, run) AS run_known
    FROM (SELECT *, count(*) FILTER (WHERE elev IS NULL) OVER (PARTITION BY osm_way_id, segment_index ORDER BY ord) AS run
          FROM v) n),
simplified AS (
    SELECT osm_way_id, segment_index, ST_M(d.geom)::int AS ord
    FROM (SELECT osm_way_id, segment_index,
                 ST_Simplify(ST_MakeLine(ST_MakePointM(along_m, elev, ord) ORDER BY ord), {tolerance_m}) AS line
          FROM runs WHERE elev IS NOT NULL AND run_known >= 3 GROUP BY osm_way_id, segment_index, run) l
    CROSS JOIN LATERAL ST_DumpPoints(l.line) d),
kept AS (
    SELECT r.osm_way_id, r.segment_index, r.ord, r.along_m, r.elev
    FROM runs r LEFT JOIN simplified k
      ON k.osm_way_id = r.osm_way_id AND k.segment_index = r.segment_index AND k.ord = r.ord
    WHERE r.elev IS NULL OR r.run_known < 3 OR k.ord IS NOT NULL)
SELECT osm_way_id, segment_index,
       array_agg(elev::real ORDER BY ord) AS elevation_profile_m,
       array_agg(along_m::real ORDER BY ord) AS elevation_profile_along_m
FROM kept GROUP BY osm_way_id, segment_index HAVING count(elev) >= 2
"""


_ELEVATION_COLUMNS = ("elevation_profile_m", "elevation_profile_along_m")

#: 値の出た区間だけを入れる。`$1`は揺れを消す閾値（m）。
_INSERT_ELEVATION = f"""
INSERT INTO edge_elevation (osm_way_id, segment_index, {", ".join(_ELEVATION_COLUMNS)})
SELECT osm_way_id, segment_index, {", ".join(_ELEVATION_COLUMNS)}
FROM ({elevation_profile_sql(_PROFILE_POINTS, "$1::float8")}) v
"""


async def _read_lines(conn: asyncpg.Connection, graph: RoadGraph, roads: NDArray[np.int64]) -> Lines:
    points = await read_columns(conn, _LINES, roads, road=np.int64, lon=np.float64, lat=np.float64)
    return Lines.of(roads, graph.length_m[roads], np.searchsorted(roads, points["road"]), np.c_[points["lon"], points["lat"]])


async def _derive_chunk(conn: asyncpg.Connection, graph: RoadGraph, gaps: Gaps, chunk: int, own: NDArray[np.int64],
                        profile_tolerance_m: float) -> tuple[NDArray[np.int64], int]:
    """1つの塊`chunk`の区間`own`（続いた番号）の標高を出して書き、製品ごとの値の付いた点の数（最後に値の無い点の数）と、書いた区間の数を返す。"""
    begins, beyond = graph.beyond(np.arange(2 * own[0], 2 * own[-1] + 2), GRADE_LENGTH_M)
    outside = np.setdiff1d(beyond >> 1, own)
    points = await read_columns(conn, _POINTS, chunk, outside, road=np.int64, ord=np.int32, along_m=np.float64, lon=np.float64, lat=np.float64)
    # 塊の区間を先に、外の区間を後ろに、それぞれ番号と点の順に並べる。
    order = np.lexsort((points["ord"], points["road"], ~np.isin(points["road"], own)))
    points = {name: values[order] for name, values in points.items()}
    first = np.flatnonzero(points["ord"] == 0)
    mine = first[len(own)] if len(outside) else len(order)
    measured, product = elevations_at(points["lon"], points["lat"])
    joined = gaps.joined(graph, points["road"], points["along_m"], measured)
    places = np.zeros(len(graph.length_m), dtype=np.int64)
    places[points["road"][first]] = np.arange(len(first))
    begins = np.r_[begins, np.full(2 * len(outside), begins[-1])]
    elevation = averaged_elevations(np.r_[first, len(order)], points["along_m"], joined, begins, places[beyond >> 1], beyond & 1 == 0)
    await conn.execute(_PROFILE_POINT)
    await conn.execute("TRUNCATE _profile_point")
    await write_columns(conn, "_profile_point", road=points["road"][:mine], ord=points["ord"][:mine], along_m=points["along_m"][:mine],
                        elev=elevation[:mine])
    await conn.execute("ANALYZE _profile_point")
    counts = np.bincount(product[:mine] % (len(PRODUCT_PRIORITY) + 1), minlength=len(PRODUCT_PRIORITY) + 1)
    return counts, affected_rows(await conn.execute(_INSERT_ELEVATION, profile_tolerance_m))


async def _derive_elevation(conn: asyncpg.Connection, profile_step_m: float, profile_tolerance_m: float, chunk_points: int) -> None:
    started = time.perf_counter()
    await conn.execute("TRUNCATE edge_elevation")
    await conn.execute(_SHAPES, profile_step_m, chunk_points)
    for sql in ("CREATE INDEX ON _shape (chunk)", "CREATE INDEX ON _shape (road)", "ANALYZE _shape"):
        await conn.execute(sql)
    roads = await read_columns(conn, _ROADS, begin=np.int64, finish=np.int64, length_m=np.float64, kind=np.int32, chunk=np.int32,
                               leaving_begin=np.float64, leaving_finish=np.float64)
    graph = RoadGraph.of(np.c_[roads["begin"], roads["finish"]].ravel(), np.c_[roads["leaving_begin"], roads["leaving_finish"]].ravel(),
                         roads["length_m"])
    if not any(road_centerline.TILE_ROOT.glob("*/*")):
        logger.warning("標高: 道路中心線の置き場にタイルが無いので、橋・トンネルの範囲を OSM だけで決める")
    gaps = await structure_gaps(graph, roads["kind"], lambda near: _read_lines(conn, graph, near))
    logger.info("標高: 橋・トンネルの区間 %d本のまわりで、区間 %d本の全体と %d本の端の標高を使わず、両側を直線で結ぶ（標高に届かない頂点 %d点）"
                " / %.0f秒", np.count_nonzero(roads["kind"] != GROUND), np.count_nonzero(gaps.whole), np.count_nonzero(gaps.reach_m),
                np.count_nonzero(np.isnan(gaps.height_m[graph.node[np.repeat(gaps.whole, 2)]])), time.perf_counter() - started)
    chunks = np.unique(roads["chunk"])
    logger.info("標高: 区間 %d本を%d個の塊に分けた", len(roads["kind"]), len(chunks))
    filled, updated = np.zeros(len(PRODUCT_PRIORITY) + 1, dtype=np.int64), 0
    for done, chunk in enumerate(chunks.tolist(), 1):
        counts, written = await _derive_chunk(conn, graph, gaps, chunk, np.flatnonzero(roads["chunk"] == chunk), profile_tolerance_m)
        filled, updated = filled + counts, updated + written
        logger.info("標高: 塊 %d/%d・点 %d（値の無い点 %d）・区間 %d本を書いた / %.0f秒",
                    done, len(chunks), counts.sum(), counts[-1], written, time.perf_counter() - started)
    logger.info("標高: 製品ごとに値が付いた点 %s / 値の無い点 %d/%d点",
                "・".join(f"{product} {count}" for product, count in zip(PRODUCT_PRIORITY, filled)), filled[-1], filled.sum())
    logger.info("標高: 計算した区間 %d/%d本に値が付いた / %.1f秒", updated, len(roads["kind"]), time.perf_counter() - started)


async def derive(conn: asyncpg.Connection, *, profile_step_m: float, profile_tolerance_m: float, chunk_points: int = CHUNK_POINTS) -> None:
    """`profile_step_m`は標高を拾う間隔の上限（m）、`profile_tolerance_m`は揺れを消す閾値（m）、`chunk_points`は1つの塊に入れる点の数の
    目安。塊の分け方は値を変えない。"""
    require_tuning({ELEVATION_PROFILE_STEP_ID: profile_step_m}, profile_step_m > 0, "0より大きい")
    require_tuning({ELEVATION_PROFILE_TOLERANCE_ID: profile_tolerance_m}, profile_tolerance_m >= 0, "0以上")
    async with conn.transaction():
        await _derive_elevation(conn, profile_step_m, profile_tolerance_m, chunk_points)

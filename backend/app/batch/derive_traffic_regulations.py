"""交通規制（歩行者用道路・通行止め）を、規制と条件の組（`traffic_regulations`・`traffic_regulation_slots`）にし、区間へ当てる
（`edge_traffic_regulations`）。当て方の質は、作り直しのたびに履歴（`regulation_matching_runs`）へ足す。

規制がいつ・誰に効くかは畳まずに組のまま持ち、通る時刻に効くかは読む側が`domain/traffic_regulation.py: active_between`で
決める。

**線の規制は、道路網の区間の並びへ写す**（`domain/map_matching.py`。区間は両向きに辿る）。線が掛かる長さが、区間の長さと
線の長さの短い方の一定の割合以上の区間へ当てる——長い区間の途中だけの規制も、区間を通り抜けられなくするので当て、長い線の端が
交差点の先の区間へ少しはみ出しただけの区間には当てない。**線の点と写した区間の距離の中央値が上限を超える線は、どの区間にも
当てない**——沿う道が道路網に無い線（地図に無い細い道・構内の道の上の線）も、探す半径の中の別の道へ回り込んで写されるので、
その別の道を塞がないよう写せなかった線にする。中央値で見るのは、線の一部だけが道から離れる所を持つ線を外さないため。写した区間が上下線の片側の道（`way_directions.divided`）なら、反対側の上下線の区間にも当てる——規制の線は
上下線の片側だけに沿って描かれていても、規制は道路の両側に効く（片側だけに当てると、反対側を通れるままにする）。
**面の規制は、区間の長さのうち一定の割合以上が面の中にある区間へ当てる。** 当たった規制は全部持つ。

線は、外接矩形の中心で升目に分け、升目ごとに周りの区間を1回読んでまとめて写す。

**履歴は、前の作り直しまでの行を`public`の表から写してから今回の行を足す**——段は自分の表を空にしてから埋め、表は作り直しが
最後まで済んだときだけ`public`へ入れ替わる（`derive_cli.py`）ので、写さないと前の行が消え、落ちた作り直しの行は残らない。
"""

import logging
import math
import statistics
import time
from collections import defaultdict
from collections.abc import Sequence
from dataclasses import astuple
from typing import cast

import asyncpg
import numpy as np
import shapely

from app.batch.common import affected_rows
from app.batch.derive_way_directions import DIVIDED_WAYS_SQL, EDGES_HIT_SQL, place_regulations
from app.domain import divided_carriageway as dc
from app.domain.geo import KM_PER_DEGREE_LATITUDE, degrees_covering_m
from app.domain.map_matching import LocalNetwork, Match, MatchParams, Segment
from app.domain.traffic_regulation import SLOT_FIELDS
from app.infrastructure.source_models import JARTIC_REGULATIONS_SOURCE_SQL, REGULATION_KIND_CODES, regulation_slots

logger = logging.getLogger("ridecompass.derive_traffic_regulations")

#: 共通規制種別コードが`$1`のどれかの規制。
_READ_SQL = (f"SELECT regulation_id, kind AS code, slots::text AS slots, is_area, prefecture, ST_AsBinary(geom) AS wkb"
             f" FROM {JARTIC_REGULATIONS_SOURCE_SQL} r WHERE kind = ANY($1::text[])")

#: 升目の大きさ（度）。升目ごとに周りの区間を1回読むので、大きいほど読む回数が減り、1回に読む区間が増える。
_CELL_DEG = 0.02
#: 線の周りの区間を読む範囲の、探す半径への足し分（m）。照合が隣の候補へ辿る道筋の遠回りを読む範囲に入れる。
_READ_PAD_M = 100.0
_M_PER_DEG_LAT = KM_PER_DEGREE_LATITUDE * 1000

_EDGES_IN_BOX_SQL = """
SELECT osm_way_id, segment_index, from_node_id, to_node_id, distance_m, ST_AsBinary(geom) AS wkb
FROM road_edges WHERE geom && ST_MakeEnvelope($1, $2, $3, $4, 4326)
"""

#: 線の規制が当たる区間（照合で写した区間）。上下線の反対側の区間もここへ足してから、当たりの表へ写す。
_LINE_HITS_TABLE = """
CREATE TEMP TABLE _line_hits (osm_way_id bigint, segment_index smallint, regulation_id text,
                              PRIMARY KEY (osm_way_id, segment_index, regulation_id)) ON COMMIT DROP
"""


def _opposite_sql(named_gap_m: float, geometric_gap_m: float, bearing_tolerance_deg: float) -> str:
    """`_line_hits`の区間のうち上下線の片側の道の区間について、上下線の判定と同じ相方の条件に当たる道の区間で、中点が
    相方を探す距離の中にあるものへ、同じ規制を足す。"""
    named_gap, geometric_gap = float(named_gap_m), float(geometric_gap_m)
    box = degrees_covering_m(max(named_gap, geometric_gap))
    return f"""
INSERT INTO _line_hits
SELECT DISTINCT o.osm_way_id, o.segment_index, h.regulation_id
FROM _line_hits h
JOIN _divided_ways a ON a.osm_way_id = h.osm_way_id
JOIN road_edges e ON e.osm_way_id = h.osm_way_id AND e.segment_index = h.segment_index
JOIN _divided_ways b ON b.geom && ST_Expand(e.geom, {box})
JOIN road_edges o ON o.osm_way_id = b.osm_way_id AND o.geom && ST_Expand(e.geom, {box})
WHERE (a.ident IS NOT NULL AND {dc.named_partner_sql("a", "b", bearing_tolerance_deg)}
       AND ST_DWithin(ST_LineInterpolatePoint(o.geom, 0.5)::geography, e.geom::geography, {named_gap!r}))
   OR ({dc.geometric_partner_sql("a", "b", bearing_tolerance_deg)}
       AND ST_DWithin(ST_LineInterpolatePoint(o.geom, 0.5)::geography, e.geom::geography, {geometric_gap!r}))
ON CONFLICT DO NOTHING
"""


def _cells(lines: dict[int, shapely.Geometry]) -> dict[tuple[int, int], list[int]]:
    """線（番号 → 形）を、外接矩形の中心が入る升目ごとに分ける。"""
    cells: dict[tuple[int, int], list[int]] = defaultdict(list)
    for number, geom in lines.items():
        x0, y0, x1, y1 = shapely.bounds(geom).tolist()
        cells[(math.floor((x0 + x1) / 2 / _CELL_DEG), math.floor((y0 + y1) / 2 / _CELL_DEG))].append(number)
    return cells


async def _match_cell(conn: asyncpg.Connection, geoms: Sequence[shapely.Geometry], params: MatchParams
                      ) -> tuple[list[tuple[Match, float]], dict[tuple[int, int], float]]:
    """升目の線`geoms`を写した結果と線の長さ（m）の組と、読んだ区間の長さ（地上の m）。"""
    x0, y0, x1, y1 = shapely.total_bounds(geoms)
    pad = degrees_covering_m(params.radius_m + _READ_PAD_M)
    rows = await conn.fetch(_EDGES_IN_BOX_SQL, x0 - pad, y0 - pad, x1 + pad, y1 + pad)
    origin = np.array([(x0 + x1) / 2, (y0 + y1) / 2])
    scale = np.array([_M_PER_DEG_LAT * math.cos(math.radians(origin[1])), _M_PER_DEG_LAT])

    def local(geom: shapely.Geometry) -> list[tuple[float, float]]:
        return [(x, y) for x, y in ((shapely.get_coordinates(geom) - origin) * scale).tolist()]

    network = LocalNetwork([
        Segment((row["osm_way_id"], row["segment_index"]), local(shapely.from_wkb(row["wkb"])),
                row["from_node_id"], row["to_node_id"]) for row in rows])
    lengths = {(row["osm_way_id"], row["segment_index"]): row["distance_m"] for row in rows}
    return [(network.match(xy, params), shapely.length(shapely.LineString(xy))) for xy in map(local, geoms)], lengths


def _quantiles(values: Sequence[float]) -> tuple[float | None, float | None]:
    """中央値と90%点。"""
    if len(values) < 2:
        return (values[0], values[0]) if values else (None, None)
    deciles = statistics.quantiles(values, n=10, method="inclusive")
    return deciles[4], deciles[8]


def _history_rows(revision: int, groups: dict[tuple[str, str], list[Match | None]]) -> list[tuple]:
    """都道府県・種類ごとの、線の数・写せなかった線の数・形のずれ（線ごとの、点と選んだ区間の距離の最大）の中央値と
    90%点（m）。写せなかった線は None。"""
    return [(revision, prefecture, kind, len(found), sum(m is None for m in found),
             *_quantiles([max(m.deviations_m) for m in found if m is not None]))
            for (prefecture, kind), found in sorted(groups.items())]


async def derive(conn: asyncpg.Connection, *, edge_share: float, match_radius_m: float, match_step_m: float,
                 match_sigma_m: float, match_beta_m: float, match_max_deviation_m: float, named_gap_m: float,
                 geometric_gap_m: float, bearing_tolerance_deg: float) -> None:
    """線の規制は、探す半径`match_radius_m`・点の間隔`match_step_m`・放射の`match_sigma_m`・遷移の`match_beta_m`で写し、
    点と写した区間の距離の中央値が`match_max_deviation_m`以下の線だけを、
    掛かる長さが区間の長さと線の長さの短い方の`edge_share`以上の区間へ当てる。面の規制は、長さの`edge_share`以上が面の中にある区間へ当てる。
    上下線の反対側は、上下線の判定と同じ相方の条件（距離と向きの差は較正値`divided.*`）で引く。"""
    started = time.perf_counter()
    regulations = await conn.fetch(_READ_SQL, list(REGULATION_KIND_CODES))
    slots = [(row["regulation_id"], number, *astuple(slot))
             for row in regulations for number, slot in enumerate(regulation_slots(row["slots"]), start=1)]
    params = MatchParams(match_radius_m, match_step_m, match_sigma_m, match_beta_m)
    lines = {number: shapely.from_wkb(row["wkb"]) for number, row in enumerate(regulations) if not row["is_area"]}
    hits: set[tuple[int, int, str]] = set()
    groups: dict[tuple[str, str], list[Match | None]] = defaultdict(list)
    deviated = 0
    for numbers in _cells(lines).values():
        found, lengths = await _match_cell(conn, [lines[n] for n in numbers], params)
        for number, (match, line_m) in zip(numbers, found, strict=True):
            row = regulations[number]
            along_network = bool(match.deviations_m) and statistics.median(match.deviations_m) <= match_max_deviation_m
            deviated += bool(match.deviations_m) and not along_network
            hit = [key for key, covered in match.covered_m.items()
                   if along_network and covered >= edge_share * min(lengths[cast(tuple[int, int], key)], line_m)]
            hits.update((*cast(tuple[int, int], key), row["regulation_id"]) for key in hit)
            groups[(row["prefecture"], REGULATION_KIND_CODES[row["code"]].value)].append(match if hit else None)
    matched_at = time.perf_counter()
    revision = await conn.fetchval("SELECT revision FROM derived_data_meta") + 1
    async with conn.transaction():
        # 作業用のスキーマで流さないときは、自分の表が`public`の表そのものなので、空にする前に写しを取る。
        await conn.execute("CREATE TEMP TABLE _previous_runs ON COMMIT DROP AS SELECT * FROM public.regulation_matching_runs")
        await conn.execute(
            "TRUNCATE edge_traffic_regulations, traffic_regulation_slots, traffic_regulations, regulation_matching_runs")
        await conn.execute("INSERT INTO regulation_matching_runs SELECT * FROM _previous_runs")
        if not regulations:
            logger.warning("交通規制（歩行者用道路・通行止め）が1件も取り込まれていません")
            return
        await conn.copy_records_to_table(
            "traffic_regulations", records=[(row["regulation_id"], REGULATION_KIND_CODES[row["code"]].value) for row in regulations],
            columns=["regulation_id", "kind"])
        await conn.copy_records_to_table("traffic_regulation_slots", records=slots,
                                         columns=["regulation_id", "slot", *SLOT_FIELDS])
        await conn.execute(_LINE_HITS_TABLE)
        await conn.copy_records_to_table("_line_hits", records=sorted(hits),
                                         columns=["osm_way_id", "segment_index", "regulation_id"])
        await conn.execute(f"CREATE TEMP TABLE _divided_ways ON COMMIT DROP AS {DIVIDED_WAYS_SQL}")
        await conn.execute("CREATE INDEX ON _divided_ways USING GIST (geom)")
        await conn.execute("ANALYZE _divided_ways")
        opposite = affected_rows(await conn.execute(_opposite_sql(named_gap_m, geometric_gap_m, bearing_tolerance_deg)))
        await conn.execute("INSERT INTO edge_traffic_regulations (osm_way_id, segment_index, regulation_id)"
                           " SELECT osm_way_id, segment_index, regulation_id FROM _line_hits")
        await conn.execute("CREATE TEMP TABLE _area_regulations ON COMMIT DROP AS"
                           " SELECT regulation_id FROM unnest($1::text[]) AS regulation_id",
                           [row["regulation_id"] for row in regulations if row["is_area"]])
        # 面の規制の場所は面そのもので、線を持たないので、帯の半幅と向きの差の上限は効かない。
        await place_regulations(conn, "_area_regulations", 0.0)
        areas = affected_rows(await conn.execute(
            f"INSERT INTO edge_traffic_regulations (osm_way_id, segment_index, regulation_id) {EDGES_HIT_SQL}",
            edge_share, 90.0))
        await conn.copy_records_to_table("regulation_matching_runs", records=_history_rows(revision, groups), columns=[
            "revision", "prefecture", "kind", "lines", "unmatched_lines", "deviation_p50_m", "deviation_p90_m"])
    by_kind = {kind.value: sum(REGULATION_KIND_CODES[row["code"]] == kind for row in regulations)
               for kind in dict.fromkeys(REGULATION_KIND_CODES.values())}
    logger.info("交通規制: %d件（種類ごと %s。条件の組 %d・うち自転車も対象 %d）。線 %d本のうち写せなかった %d本（うち道とのずれの上限で外した %d本）。"
                "区間へ当てた行: 線 %d（うち上下線の反対側 %d）・面 %d / 照合 %.1f秒・計 %.1f秒",
                len(regulations), by_kind, len(slots), sum(slot[2] for slot in slots), len(lines),
                sum(m is None for found in groups.values() for m in found), deviated, len(hits) + opposite, opposite, areas,
                matched_at - started, time.perf_counter() - started)

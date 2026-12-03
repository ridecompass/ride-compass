"""交通規制を、規制と条件の組（`traffic_regulations`・`traffic_regulation_slots`）にし、区間へ当てる
（`edge_traffic_regulations`）。当て方の質は、作り直しのたびに履歴（`regulation_matching_runs`・`regulation_matching_counts`）へ足す。

規制がいつ・誰に効くかは畳まずに組のまま持ち、通る時刻に効くかは読む側が`domain/traffic_regulation.py: active_between`で
決める。

**線の規制は、道路網の区間の並びへ写す**（`domain/map_matching.py`）。線が掛かる長さが、区間の長さと
線の長さの短い方の一定の割合以上の区間へ当てる——長い区間の途中だけの規制も、区間を通り抜けられなくするので当て、長い線の端が
交差点の先の区間へ少しはみ出しただけの区間には当てない。

- **向きを持たない規制**（`domain/traffic_regulation.py: DIRECTED_REGULATION_KINDS`の外）は、区間を両向きに辿って写し、両向きに
  効く。写した区間が上下線の片側の道（`way_directions.divided`）なら、反対側の上下線の区間にも当てる——規制の線は
  上下線の片側だけに沿って描かれていても、規制は道路の両側に効く（片側だけに当てると、反対側を通れるままにする）。
- **向きを持つ規制**（一方通行）は、線の走れる向き（`source_models.py: JARTIC_REGULATIONS_SOURCE_SQL`の`travel_along`）に沿って、
  区間を物理の通行方向（`way_directions.direction`）に走れる向きにだけ辿って写し、走れる向きの逆の向きに効く。上下線の片側では、
  線の走れる向きに走れる側にだけ写り、反対の車線へは写らない。走れる向きが読めない線は写さない。同じ区間を両向きに辿った線は、
  効く向きを決められないのでその区間へ当てない。

**曲がる所の規制（点）は、規制地点の近くの交差点の、入る区間から禁止の出る区間への曲がりへ写す**
（`domain/turn_regulation_matching.py: match_turn`。写せない形は理由ごとに履歴へ数え、禁止を作らない）。当たりの`forward`は入る区間を
交差点へ向かって通る向きで、出る区間は交差点から出る向きに通る。**区間の終わりの規制（点）は、進入方向の点を手前の点と読んで決めた入る区間の、
交差点へ向かって通る向きへ写す**（`domain/turn_regulation_matching.py: find_approach`）。向きを表す進入方向の点が無ければ、一番近い区間の
近い方の端へ向かう向きと推して写し、進入方向で写せた点では推した向きが進入方向から決めた入る区間・向きと合うかを履歴へ数える（推し方の
当たりを測る）。一番近い区間は点の規制と同じ確かめで引き、引けなければ写さない（下の道路網の外の道の段落）。
規制地点は線と同じ升目に分け、升目ごとに周りの区間を1回読む。自転車を除く規制も写し、効くかは読む側が時刻ごとに決める。

**面の規制は、区間の長さのうち一定の割合以上が面の中にある区間へ当てる**。当たった規制は全部持つ。

**点の規制は、規制地点から探す半径の中で一番近い区間へ当てる**（踏切の点は踏切を渡る区間に当たる）。区間に当たる点は向きを持たず（種類の宣言が
区間に当たる向きを持つ点を断る）、線と同じく上下線の反対側にも当てる。

**一方通行の向きを、作り直しのたびに OSM と比べて履歴に残す**（数える物`osm_same_ways`・`osm_opposite_ways`）——物理で両方向の
道のうち OSM が一方通行と書く道に写った線について、走れる向きが OSM と同じか逆かを規制と道の組ごとに数える（区間の長さで重みを付けた多数で道の向きを決める）。逆が同じより多い
都道府県は警告のログで知らせる。照合の結果は書き換えない（配布の向きの読み違いは、配布の読み方の側で直す）。

**同じ区間の逆の向きに当たった向きを持つ規制の組が、同じ時刻にどちらも自転車に効く区間を、警告のログで知らせる**——その時刻には
区間を両向きとも辿れない。当たりは消さない（時間帯の違う規制の組は、それぞれの時間帯に片向きだけを塞ぐ）。

**線の点・点の規制（区間の終わりの規制も）に一番近い道が道路網の外の道（駐車場の通路・構内の道・歩道・歩行者用の通り等。`OFF_NETWORK_WAYS_SQL`）なら、
その点は写さない**——規制はそうした道の上にも掛かり、照合がその道を知らないと、近くの道路網の道を塞ぐ。

線は、外接矩形の中心で升目に分け、升目ごとに周りの区間と道路網の外の道を1回ずつ読んでまとめて写す。

**履歴（2つの表）は、前の作り直しまでの行を`public`の表から写してから今回の行を足す**——段は自分の表を空にしてから埋め、表は作り直しが
最後まで済んだときだけ`public`へ入れ替わる（`derive_cli.py`）ので、写さないと前の行が消え、落ちた作り直しの行は残らない。
"""

import logging
import math
import statistics
import time
from collections import defaultdict
from collections.abc import Callable, Sequence
from dataclasses import astuple
from typing import cast

import asyncpg
import numpy as np
import shapely

from app.batch.common import affected_rows
from app.batch.derive_way_directions import DIVIDED_WAYS_SQL, direction_sql
from app.domain import divided_carriageway as dc
from app.domain.geo import KM_PER_DEGREE_LATITUDE, degrees_covering_m
from app.domain.map_matching import LocalNetwork, Match, MatchParams, Segment
from app.domain.turn_regulation_matching import (
    JUNCTION_SEARCH_M,
    Approach,
    Junctions,
    end_ahead,
    find_approach,
    guess_ahead,
    match_turn,
)
from app.domain.traffic import DIRECTION_BACKWARD, VEHICLE_DIRECTION_RULES, one_way_sql, travel_allowed
from app.domain.traffic_regulation import (
    DIRECTED_REGULATION_KINDS,
    REGULATION_SPECS,
    SLOT_FIELDS,
    MatchingMeasure,
    RegulationKind,
    RegulationPlace,
    RegulationShape,
    RegulationSlot,
    bicycles_together,
)
from app.infrastructure.source_models import (
    JARTIC_REGULATIONS_SOURCE_SQL,
    JARTIC_TURN_COORDINATES,
    OFF_NETWORK_WAYS_SQL,
    REGULATION_KIND_CODES,
    WAYS_SOURCE_SQL,
    jartic_points,
    regulation_slots,
)

logger = logging.getLogger("ridecompass.derive_traffic_regulations")

#: 共通規制種別コードが`$1`のどれかの規制。
_READ_SQL = (f"SELECT regulation_id, kind AS code, slots::text AS slots, shape, prefecture, travel_along,"
             f" {', '.join(JARTIC_TURN_COORDINATES)}, ST_AsBinary(geom) AS wkb"
             f" FROM {JARTIC_REGULATIONS_SOURCE_SQL} r WHERE kind = ANY($1::text[])")

#: 向きを持つ規制の走れる向きを OSM と比べた数の並び（`_OSM_COMPARE_SQL`の`same`が真なら0番、偽なら1番）。
_OSM_DIRECTION_MEASURES = (MatchingMeasure.OSM_SAME_WAYS, MatchingMeasure.OSM_OPPOSITE_WAYS)
#: 規制1件を写した結果（どこかへ写せたか, 形のずれ（m。線は写した線の形のずれ、点は区間までの距離。面には無い））。
type _Found = tuple[bool, float | None]
_APPROACH_MEASURES = (MatchingMeasure.NO_HEADING, MatchingMeasure.NO_JUNCTION, MatchingMeasure.NO_APPROACH)
#: 交差点の手前の点の規制の、当たる場所ごとの履歴の数える物（写せない理由と、区間の終わりの推した向きの数）。
_JUNCTION_MEASURES: dict[RegulationPlace, tuple[MatchingMeasure, ...]] = {
    RegulationPlace.TURN: (*_APPROACH_MEASURES, MatchingMeasure.NO_ALLOWED_EXIT, MatchingMeasure.NO_PROHIBITED_EXIT,
                           MatchingMeasure.EXITS_OFF_ARMS, MatchingMeasure.CONFLICTING_READINGS),
    RegulationPlace.EDGE_END: (MatchingMeasure.NO_EDGE, *_APPROACH_MEASURES, MatchingMeasure.GUESSED_HEADING,
                               MatchingMeasure.GUESS_AGREES, MatchingMeasure.GUESS_DISAGREES),
}
#: 交差点の手前の点の規制の当たり（入る区間の道・区間の番号, 規制, 入る区間を交差点へ向かって通る向きが形の向きか, 出る区間の
#: 道・区間の番号（曲がる所だけ））。
type _JunctionHit = tuple[int, int, str, bool, int | None, int | None]
#: 交差点の手前の点の規制1件を写した結果（当たり（写せなければ空）, 履歴の数える物）。
type _JunctionFound = tuple[list[_JunctionHit], list[MatchingMeasure]]

#: 前の作り直しまでの行を残す履歴の表。
_HISTORY_TABLES = ("regulation_matching_runs", "regulation_matching_counts")

#: 升目の大きさ（度）。升目ごとに周りの区間を1回読むので、大きいほど読む回数が減り、1回に読む区間が増える。
_CELL_DEG = 0.02
#: 線の周りの区間を読む範囲の、探す半径への足し分（m）。照合が隣の候補へ辿る道筋の遠回りを読む範囲に入れる。
_READ_PAD_M = 100.0
_M_PER_DEG_LAT = KM_PER_DEGREE_LATITUDE * 1000

_EDGES_IN_BOX_SQL = """
SELECT e.osm_way_id, e.segment_index, e.from_node_id, e.to_node_id, e.distance_m, d.direction, ST_AsBinary(e.geom) AS wkb
FROM road_edges e JOIN way_directions d USING (osm_way_id) WHERE e.geom && ST_MakeEnvelope($1, $2, $3, $4, 4326)
"""
_OFF_NETWORK_IN_BOX_SQL = f"""
SELECT ST_AsBinary(w.geom) AS wkb
FROM {OFF_NETWORK_WAYS_SQL} w WHERE w.geom && ST_MakeEnvelope($1, $2, $3, $4, 4326)
"""

#: 点の規制（`$1`）に一番近い区間とその形。区間は、規制地点から`$2`（m）の中で一番近い区間で、道路網の外の道の方が近ければ引かない。
#: `$3`は`$2`を覆う度の幅（前置フィルタ）。
_POINT_HITS_SQL = f"""
SELECT p.regulation_id, e.osm_way_id, e.segment_index, ST_AsBinary(e.geom) AS wkb
FROM {JARTIC_REGULATIONS_SOURCE_SQL} p
CROSS JOIN LATERAL (
  SELECT e.osm_way_id, e.segment_index, e.geom, ST_Distance(e.geom::geography, p.geom::geography) AS distance
  FROM road_edges e WHERE e.geom && ST_Expand(p.geom, $3)
  ORDER BY distance, e.osm_way_id, e.segment_index LIMIT 1) e
WHERE p.regulation_id = ANY($1::text[]) AND e.distance <= $2
  AND NOT EXISTS (SELECT FROM {OFF_NETWORK_WAYS_SQL} w
                  WHERE w.geom && ST_Expand(p.geom, $3) AND ST_Distance(w.geom::geography, p.geom::geography) < e.distance)
"""

#: 線・点の規制が当たる区間と効く向き（`edge_traffic_regulations.forward`）。上下線の反対側の区間もここへ足してから、当たりの表へ写す。
_LINE_HITS_TABLE = """
CREATE TEMP TABLE _line_hits (osm_way_id bigint, segment_index smallint, regulation_id text, forward boolean,
                              PRIMARY KEY (osm_way_id, segment_index, regulation_id)) ON COMMIT DROP
"""

#: 面の規制（`_area_regulations`）が当たる区間。`$1`は長さの割合。面と区間の長さは地上の m で比べる。
_AREA_HITS_SQL = f"""
INSERT INTO edge_traffic_regulations (osm_way_id, segment_index, regulation_id, kind, place)
SELECT DISTINCT e.osm_way_id, e.segment_index, a.regulation_id, t.kind, '{RegulationPlace.EDGE.value}'
FROM _area_regulations a
JOIN traffic_regulations t USING (regulation_id)
JOIN road_edges e ON e.geom && a.geom
WHERE ST_Length(ST_Intersection(e.geom, a.geom)::geography) >= $1 * e.distance_m
"""

#: 向きを持つ線（点の規制は推した向きなので比べない）が写った、物理で両方向の道のうち OSM の車の通行方向が一方向の道について、規制と道の組ごとに、線の走れる向きが
#: OSM と同じか。道の向きは、区間の長さで重みを付けた多数で決め、同じ重みなら比べない。
_OSM_COMPARE_SQL = f"""
WITH pair AS (
  SELECT h.regulation_id, h.osm_way_id, sum(e.distance_m * CASE WHEN h.forward THEN -1 ELSE 1 END) AS along
  FROM _line_hits h
  JOIN traffic_regulations t USING (regulation_id)
  JOIN road_edges e USING (osm_way_id, segment_index)
  JOIN way_directions d USING (osm_way_id)
  WHERE h.forward IS NOT NULL AND t.shape = '{RegulationShape.LINE.value}' AND NOT {one_way_sql("d.direction")}
  GROUP BY h.regulation_id, h.osm_way_id)
SELECT p.regulation_id, (p.along > 0) = (v.direction <> '{DIRECTION_BACKWARD}') AS same
FROM pair p
JOIN ({direction_sql(f"SELECT osm_way_id AS id, tags FROM {WAYS_SOURCE_SQL} w"
                     " WHERE w.osm_way_id IN (SELECT osm_way_id FROM pair)", VEHICLE_DIRECTION_RULES)}) v ON v.id = p.osm_way_id
WHERE {one_way_sql("v.direction")} AND p.along <> 0
"""


def _opposite_sql(named_gap_m: float, geometric_gap_m: float, bearing_tolerance_deg: float) -> str:
    """`_line_hits`の向きを持たない当たりのうち上下線の片側の道の区間について、上下線の判定と同じ相方の条件に当たる道の区間で、
    中点が相方を探す距離の中にあるものへ、同じ規制を足す。"""
    named_gap, geometric_gap = float(named_gap_m), float(geometric_gap_m)
    box = degrees_covering_m(max(named_gap, geometric_gap))
    return f"""
INSERT INTO _line_hits (osm_way_id, segment_index, regulation_id)
SELECT DISTINCT o.osm_way_id, o.segment_index, h.regulation_id
FROM _line_hits h
JOIN _divided_ways a ON a.osm_way_id = h.osm_way_id
JOIN road_edges e ON e.osm_way_id = h.osm_way_id AND e.segment_index = h.segment_index
JOIN _divided_ways b ON b.geom && ST_Expand(e.geom, {box})
JOIN road_edges o ON o.osm_way_id = b.osm_way_id AND o.geom && ST_Expand(e.geom, {box})
WHERE h.forward IS NULL AND (
      (a.ident IS NOT NULL AND {dc.named_partner_sql("a", "b", bearing_tolerance_deg)}
       AND ST_DWithin(ST_LineInterpolatePoint(o.geom, 0.5)::geography, e.geom::geography, {named_gap!r}))
   OR ({dc.geometric_partner_sql("a", "b", bearing_tolerance_deg)}
       AND ST_DWithin(ST_LineInterpolatePoint(o.geom, 0.5)::geography, e.geom::geography, {geometric_gap!r})))
ON CONFLICT DO NOTHING
"""


def _cells(lines: dict[int, shapely.Geometry]) -> dict[tuple[int, int], list[int]]:
    """線（番号 → 形）を、外接矩形の中心が入る升目ごとに分ける。"""
    cells: dict[tuple[int, int], list[int]] = defaultdict(list)
    for number, geom in lines.items():
        x0, y0, x1, y1 = shapely.bounds(geom).tolist()
        cells[(math.floor((x0 + x1) / 2 / _CELL_DEG), math.floor((y0 + y1) / 2 / _CELL_DEG))].append(number)
    return cells


type _Local = Callable[[shapely.Geometry], list[tuple[float, float]]]


async def _local_edges(conn: asyncpg.Connection, geoms: Sequence[shapely.Geometry], pad_m: float
                       ) -> tuple[list[Segment], dict[tuple[int, int], float], tuple[float, ...], _Local]:
    """形`geoms`の外接矩形を`pad_m`広げた中の区間（局所の平面の m）と、区間の長さ（地上の m）と、読んだ枠と、形を局所の平面へ
    直す関数。"""
    x0, y0, x1, y1 = shapely.total_bounds(geoms)
    pad = degrees_covering_m(pad_m)
    box = (x0 - pad, y0 - pad, x1 + pad, y1 + pad)
    rows = await conn.fetch(_EDGES_IN_BOX_SQL, *box)
    origin = np.array([(x0 + x1) / 2, (y0 + y1) / 2])
    scale = np.array([_M_PER_DEG_LAT * math.cos(math.radians(origin[1])), _M_PER_DEG_LAT])

    def local(geom: shapely.Geometry) -> list[tuple[float, float]]:
        return [(x, y) for x, y in ((shapely.get_coordinates(geom) - origin) * scale).tolist()]

    segments = [Segment((row["osm_way_id"], row["segment_index"]), local(shapely.from_wkb(row["wkb"])),
                        row["from_node_id"], row["to_node_id"], *travel_allowed(row["direction"])) for row in rows]
    return segments, {(row["osm_way_id"], row["segment_index"]): row["distance_m"] for row in rows}, box, local


async def _match_cell(conn: asyncpg.Connection, lines: Sequence[tuple[shapely.Geometry, bool]], params: MatchParams
                      ) -> tuple[list[tuple[Match, float]], dict[tuple[int, int], float]]:
    """升目の線（形と、向きを持つ線として写すか）を写した結果と線の長さ（m）の組と、読んだ区間の長さ（地上の m）。"""
    segments, lengths, box, local = await _local_edges(conn, [geom for geom, _ in lines], params.radius_m + _READ_PAD_M)
    off_network = await conn.fetch(_OFF_NETWORK_IN_BOX_SQL, *box)
    network = LocalNetwork(segments, [local(shapely.from_wkb(row["wkb"])) for row in off_network])
    return [(network.match(xy, params, directed=directed), shapely.length(shapely.LineString(xy)))
            for xy, directed in ((local(geom), directed) for geom, directed in lines)], lengths


def _line_hits(match: Match, line_m: float, lengths: dict[tuple[int, int], float], edge_share: float
               ) -> dict[tuple[int, int], bool | None]:
    """写した線が当たる区間 → 効く向き（`edge_traffic_regulations.forward`。辿った向きの逆）。向きを持つ線が両向きに辿った区間は
    当てない。"""
    hit: dict[tuple[int, int], bool | None] = {}
    both: set[tuple[int, int]] = set()
    for (key, way), covered in match.covered_m.items():
        edge = cast(tuple[int, int], key)
        if covered < edge_share * min(lengths[edge], line_m):
            continue
        if edge in hit:
            both.add(edge)
        hit[edge] = None if way is None else not way
    return {edge: forward for edge, forward in hit.items() if edge not in both}


def _entry_hits(regulation_id: str, approach: Approach) -> list[_JunctionHit]:
    entry = approach.entry
    return [(*cast(tuple[int, int], entry.segment.key), regulation_id, not entry.leaves_along, None, None)]


def _end_found(regulation_id: str, location: tuple[float, float], behinds: list[tuple[float, float]],
               nearest: list[tuple[float, float]], junctions: Junctions) -> _JunctionFound:
    """区間の終わりの規制1件を、手前の進入方向の点`behinds`（向きを表す点が無ければ、一番近い区間の形`nearest`から推した向き）で写す。
    進入方向から入る区間が決まれば、推した向きでも同じ入る区間・向きになるかを数える。"""
    guess = guess_ahead(location, nearest)
    guessed = find_approach(location, [] if guess is None else [guess], junctions)
    ahead = end_ahead(location, behinds)
    if ahead is None:
        if guess is None:
            return [], [MatchingMeasure.NO_HEADING]
        if isinstance(guessed, MatchingMeasure):
            return [], [MatchingMeasure.GUESSED_HEADING, guessed]
        return _entry_hits(regulation_id, guessed), [MatchingMeasure.GUESSED_HEADING]
    approach = find_approach(location, [ahead], junctions)
    if isinstance(approach, MatchingMeasure):
        return [], [approach]
    agrees = not isinstance(guessed, MatchingMeasure) and guessed.entry is approach.entry
    return _entry_hits(regulation_id, approach), [MatchingMeasure.GUESS_AGREES if agrees else MatchingMeasure.GUESS_DISAGREES]


async def _match_junction_cell(conn: asyncpg.Connection, signs: Sequence[tuple[asyncpg.Record, RegulationPlace]],
                               nearest: dict[str, bytes]) -> list[_JunctionFound]:
    """升目の交差点の手前の点の規制（行と当たる場所）ごとの、写した結果。`nearest`は区間の終わりの規制 → 一番近い区間の形（WKB。
    引けなかった規制は持たない）。"""
    points = [shapely.from_wkb(row["wkb"]) for row, _ in signs]
    segments, _, _, local = await _local_edges(conn, points, JUNCTION_SEARCH_M + _READ_PAD_M)
    junctions = Junctions.of(segments)
    found: list[_JunctionFound] = []
    for (row, place), point in zip(signs, points, strict=True):
        [location] = local(point)
        aheads, exits = (local(shapely.MultiPoint(jartic_points(row[column]))) for column in ("approach", "exits"))
        if place is RegulationPlace.EDGE_END:
            edge = nearest.get(row["regulation_id"])
            found.append(([], [MatchingMeasure.NO_EDGE]) if edge is None else
                         _end_found(row["regulation_id"], location, aheads, local(shapely.from_wkb(edge)), junctions))
            continue
        turn = match_turn(location, aheads, exits, junctions)
        if isinstance(turn, MatchingMeasure):
            found.append(([], [turn]))
            continue
        entry = turn.approach.entry
        hits = {(*cast(tuple[int, int], entry.segment.key), row["regulation_id"], not entry.leaves_along,
                 *cast(tuple[int, int], arm.segment.key)) for arm in turn.prohibited}
        found.append((sorted(hits), []))
    return found


def _both_ways_closed(hits: Sequence[tuple[int, int, str, bool | None]],
                      slots: dict[str, list[RegulationSlot]]) -> tuple[int, int]:
    """当たり`hits`（区間・規制・効く向き）のうち、同じ区間の逆の向きに当たった規制の組で、条件の組`slots`（規制→組）が
    どこかの同じ時刻にどちらも自転車に効くもの（`domain/traffic_regulation.py: bicycles_together`）の、区間の数と規制の組の数。"""
    by_edge: dict[tuple[int, int], tuple[set[str], set[str]]] = defaultdict(lambda: (set(), set()))
    for way, segment, regulation_id, forward in hits:
        if forward is not None:
            by_edge[(way, segment)][0 if forward else 1].add(regulation_id)
    together: dict[tuple[str, str], bool] = {}
    edges = 0
    for along, against in by_edge.values():
        closed = False
        # 組の鍵は向きによらない並びにする（形の向きが逆の道を2本またぐ規制の組を、1組として数える）。
        for pair in {(a, b) if a < b else (b, a) for a in along for b in against}:
            if pair not in together:
                together[pair] = bicycles_together(tuple(slots[pair[0]]), tuple(slots[pair[1]]))
            closed |= together[pair]
        edges += closed
    return edges, sum(together.values())


def _quantiles(values: Sequence[float]) -> tuple[float | None, float | None]:
    """中央値と90%点。"""
    if len(values) < 2:
        return (values[0], values[0]) if values else (None, None)
    deciles = statistics.quantiles(values, n=10, method="inclusive")
    return deciles[4], deciles[8]


def _history_rows(revision: int, groups: dict[tuple[str, str], list[_Found]]) -> list[tuple]:
    """都道府県・種類ごとの、写そうとした規制の数・写せなかった規制の数・線の形のずれの中央値と90%点（m）。"""
    return [(revision, prefecture, kind, len(found), sum(not hit for hit, _ in found),
             *_quantiles([deviation for hit, deviation in found if hit and deviation is not None]))
            for (prefecture, kind), found in sorted(groups.items())]


def _count_rows(revision: int, groups: dict[tuple[str, str], list[_Found]],
                compared: dict[tuple[str, str], list[int]], measured: dict[tuple[str, str], list[MatchingMeasure]]
                ) -> list[tuple]:
    """都道府県ごとの、区間の向きを持つ種類の走れる向きが OSM と同じ・逆の規制と道の組の数と、交差点の手前の点の種類の数える物
    （`_JUNCTION_MEASURES`）ごとの規制の数（無ければ0）。"""
    return [*((revision, prefecture, kind, measure.value, compared.get((prefecture, kind), [0, 0])[i])
              for prefecture, kind in sorted(groups) if kind in DIRECTED_REGULATION_KINDS
              for i, measure in enumerate(_OSM_DIRECTION_MEASURES)),
            *((revision, prefecture, kind, measure.value, measured.get((prefecture, kind), []).count(measure))
              for prefecture, kind in sorted(groups)
              for measure in _JUNCTION_MEASURES.get(REGULATION_SPECS[RegulationKind(kind)].place, ()))]


async def derive(conn: asyncpg.Connection, *, edge_share: float, match_radius_m: float, match_step_m: float,
                 match_sigma_m: float, match_beta_m: float, named_gap_m: float, geometric_gap_m: float,
                 bearing_tolerance_deg: float) -> None:
    """線の規制は、探す半径`match_radius_m`・点の間隔`match_step_m`・放射の`match_sigma_m`・遷移の`match_beta_m`で写し、
    掛かる長さが区間の長さと線の長さの短い方の`edge_share`以上の区間へ当てる。面の規制は、長さの`edge_share`以上が面の中にある区間へ当てる。
    区間に当たる点の規制は、探す半径`match_radius_m`の中の区間へ当てる。曲がる所・区間の終わりの規制は、規制地点の近くの交差点へ写す
    （区間の終わりの規制は、探す半径`match_radius_m`の中に区間があるときだけ）。
    上下線の反対側は、上下線の判定と同じ相方の条件（距離と向きの差は較正値`divided.*`）で引く。"""
    started = time.perf_counter()
    read = await conn.fetch(_READ_SQL, list(REGULATION_KIND_CODES))
    # 宣言の形に無い規制（宣言を変える前の取込が採った形）は写さない。写すと、種類の表に無い場所・向きの当たりができる。
    regulations = [row for row in read if row["shape"] in REGULATION_SPECS[REGULATION_KIND_CODES[row["code"]]].shapes]
    if len(regulations) < len(read):
        logger.warning("種類の宣言の形に無い交通規制 %d件は写していません（取り直すと取込が採らない）", len(read) - len(regulations))
    kinds = [REGULATION_KIND_CODES[row["code"]] for row in regulations]
    regulation_slot_values = {row["regulation_id"]: regulation_slots(row["slots"]) for row in regulations}
    slots = [(regulation_id, number, *astuple(slot))
             for regulation_id, values in regulation_slot_values.items() for number, slot in enumerate(values, start=1)]
    params = MatchParams(match_radius_m, match_step_m, match_sigma_m, match_beta_m)
    groups: dict[tuple[str, str], list[_Found]] = defaultdict(list)
    lines: dict[int, tuple[shapely.Geometry, bool]] = {}
    signs: dict[int, shapely.Geometry] = {}
    for number, (row, kind) in enumerate(zip(regulations, kinds, strict=True)):
        if REGULATION_SPECS[kind].place in _JUNCTION_MEASURES:
            signs[number] = shapely.from_wkb(row["wkb"])
            continue
        if row["shape"] != RegulationShape.LINE:
            continue
        directed = kind in DIRECTED_REGULATION_KINDS
        if directed and row["travel_along"] is None:
            groups[(row["prefecture"], kind.value)].append((False, None))
            continue
        geom = shapely.from_wkb(row["wkb"])
        lines[number] = (shapely.reverse(geom) if directed and not row["travel_along"] else geom, directed)
    hits: list[tuple[int, int, str, bool | None]] = []
    for numbers in _cells({n: geom for n, (geom, _) in lines.items()}).values():
        found, lengths = await _match_cell(conn, [lines[n] for n in numbers], params)
        for number, (match, line_m) in zip(numbers, found, strict=True):
            row = regulations[number]
            hit = _line_hits(match, line_m, lengths, edge_share)
            hits.extend((*edge, row["regulation_id"], forward) for edge, forward in hit.items())
            groups[(row["prefecture"], kinds[number].value)].append((bool(hit), match.deviation_m if hit else None))
    points = [(row, kind) for row, kind in zip(regulations, kinds, strict=True)
              if row["shape"] == RegulationShape.POINT and REGULATION_SPECS[kind].place is RegulationPlace.EDGE]
    ends = [row["regulation_id"] for row, kind in zip(regulations, kinds, strict=True)
            if REGULATION_SPECS[kind].place is RegulationPlace.EDGE_END]
    nearest = {hit["regulation_id"]: hit for hit in await conn.fetch(
        _POINT_HITS_SQL, [*(row["regulation_id"] for row, _ in points), *ends], match_radius_m,
        degrees_covering_m(match_radius_m))}
    point_hits = {regulation_id: nearest[regulation_id] for regulation_id in (row["regulation_id"] for row, _ in points)
                  if regulation_id in nearest}
    end_edges = {regulation_id: nearest[regulation_id]["wkb"] for regulation_id in ends if regulation_id in nearest}
    for row, kind in points:
        groups[(row["prefecture"], kind.value)].append((row["regulation_id"] in point_hits, None))
    hits.extend((hit["osm_way_id"], hit["segment_index"], hit["regulation_id"], None) for hit in point_hits.values())
    junction_hits: list[_JunctionHit] = []
    measured: dict[tuple[str, str], list[MatchingMeasure]] = defaultdict(list)
    for numbers in _cells(signs).values():
        cell = [(regulations[n], REGULATION_SPECS[kinds[n]].place) for n in numbers]
        for number, (entries, measures) in zip(numbers, await _match_junction_cell(conn, cell, end_edges), strict=True):
            key = (regulations[number]["prefecture"], kinds[number].value)
            groups[key].append((bool(entries), None))
            measured[key].extend(measures)
            junction_hits.extend(entries)
    matched_at = time.perf_counter()
    revision = await conn.fetchval("SELECT revision FROM derived_data_meta") + 1
    async with conn.transaction():
        # 作業用のスキーマで流さないときは、自分の表が`public`の表そのものなので、空にする前に写しを取る。
        for history in _HISTORY_TABLES:
            await conn.execute(f"CREATE TEMP TABLE _previous_{history} ON COMMIT DROP AS SELECT * FROM public.{history}")
        await conn.execute(
            "TRUNCATE edge_traffic_regulations, traffic_regulation_slots, traffic_regulations, traffic_regulation_kinds,"
            f" {', '.join(_HISTORY_TABLES)}")
        for history in _HISTORY_TABLES:
            await conn.execute(f"INSERT INTO {history} SELECT * FROM _previous_{history}")
        # 種類の表は宣言の全部の種類を書く（規制と当たりの表がこの行を外部キーで指す）。
        await conn.copy_records_to_table(
            "traffic_regulation_kinds", records=[(kind.value, spec.place.value, spec.directed) for kind, spec in REGULATION_SPECS.items()],
            columns=["kind", "place", "directed"])
        if not regulations:
            logger.warning("交通規制が1件も取り込まれていません")
            return
        await conn.copy_records_to_table(
            "traffic_regulations",
            records=[(row["regulation_id"], kind.value, row["shape"]) for row, kind in zip(regulations, kinds)],
            columns=["regulation_id", "kind", "shape"])
        await conn.copy_records_to_table("traffic_regulation_slots", records=slots,
                                         columns=["regulation_id", "slot", *SLOT_FIELDS])
        await conn.execute(_LINE_HITS_TABLE)
        await conn.copy_records_to_table("_line_hits", records=sorted(hits, key=lambda hit: (hit[0], hit[1], hit[2])),
                                         columns=["osm_way_id", "segment_index", "regulation_id", "forward"])
        prefecture_kind = {row["regulation_id"]: (row["prefecture"], kind.value) for row, kind in zip(regulations, kinds)}
        compared: dict[tuple[str, str], list[int]] = defaultdict(lambda: [0, 0])
        for pair in await conn.fetch(_OSM_COMPARE_SQL):
            compared[prefecture_kind[pair["regulation_id"]]][0 if pair["same"] else 1] += 1  # `_OSM_DIRECTION_MEASURES`の並び
        await conn.execute(f"CREATE TEMP TABLE _divided_ways ON COMMIT DROP AS {DIVIDED_WAYS_SQL}")
        await conn.execute("CREATE INDEX ON _divided_ways USING GIST (geom)")
        await conn.execute("ANALYZE _divided_ways")
        opposite = affected_rows(await conn.execute(_opposite_sql(named_gap_m, geometric_gap_m, bearing_tolerance_deg)))
        await conn.execute(
            "INSERT INTO edge_traffic_regulations (osm_way_id, segment_index, regulation_id, kind, place, forward)"
            f" SELECT h.osm_way_id, h.segment_index, h.regulation_id, t.kind, '{RegulationPlace.EDGE.value}', h.forward"
            " FROM _line_hits h JOIN traffic_regulations t USING (regulation_id)")
        await conn.copy_records_to_table(
            "edge_traffic_regulations",
            records=[(way, segment, regulation_id, kind, REGULATION_SPECS[RegulationKind(kind)].place.value, forward,
                      exit_way, exit_segment)
                     for way, segment, regulation_id, forward, exit_way, exit_segment in junction_hits
                     for kind in (prefecture_kind[regulation_id][1],)],
            columns=["osm_way_id", "segment_index", "regulation_id", "kind", "place", "forward", "exit_osm_way_id",
                     "exit_segment_index"])
        await conn.execute(
            f"CREATE TEMP TABLE _area_regulations ON COMMIT DROP AS SELECT r.regulation_id, r.geom"
            f" FROM {JARTIC_REGULATIONS_SOURCE_SQL} r WHERE r.regulation_id = ANY($1::text[])",
            [row["regulation_id"] for row in regulations if row["shape"] == RegulationShape.AREA])
        await conn.execute("CREATE INDEX ON _area_regulations USING GIST (geom)")
        await conn.execute("ANALYZE _area_regulations")
        areas = affected_rows(await conn.execute(_AREA_HITS_SQL, edge_share))
        area_hit = {row["regulation_id"] for row in await conn.fetch(
            "SELECT DISTINCT regulation_id FROM edge_traffic_regulations WHERE regulation_id IN (SELECT regulation_id FROM _area_regulations)")}
        for row, kind in zip(regulations, kinds):
            if row["shape"] == RegulationShape.AREA:
                groups[(row["prefecture"], kind.value)].append((row["regulation_id"] in area_hit, None))
        await conn.copy_records_to_table("regulation_matching_runs", records=_history_rows(revision, groups), columns=[
            "revision", "prefecture", "kind", "regulations", "unmatched", "deviation_p50_m", "deviation_p90_m"])
        await conn.copy_records_to_table("regulation_matching_counts", records=_count_rows(revision, groups, compared, measured),
                                         columns=["revision", "prefecture", "kind", "measure", "count"])
    reversed_prefectures = {key: counts for key, counts in sorted(compared.items()) if counts[1] > counts[0]}
    if reversed_prefectures:
        logger.warning("向きを持つ規制の走れる向きが、OSM の一方通行の向きと逆の道の方が多い都道府県・種類 %s"
                       "（[同じ, 逆]の規制と道の組の数）", reversed_prefectures)
    closed_edges, closed_pairs = _both_ways_closed(hits, regulation_slot_values)
    if closed_edges:
        logger.warning("同じ時刻に両向きとも自転車が通れなくなる区間 %d（逆の向きに当たった規制の組 %d）", closed_edges, closed_pairs)
    by_kind = {kind.value: kinds.count(kind) for kind in dict.fromkeys(REGULATION_KIND_CODES.values())}
    logger.info("交通規制: %d件（種類ごと %s。条件の組 %d・うち自転車も対象 %d）。写そうとした %d件のうち写せなかった %d件。"
                "区間へ当てた行: 線・点 %d（うち向きを持つ %d・上下線の反対側 %d）・面 %d・交差点の手前 %d / 照合 %.1f秒・計 %.1f秒",
                len(regulations), by_kind, len(slots), sum(slot[2] for slot in slots),
                sum(len(found) for found in groups.values()),
                sum(not hit for found in groups.values() for hit, _ in found), len(hits) + opposite,
                sum(hit[3] is not None for hit in hits), opposite, areas, len(junction_hits), matched_at - started, time.perf_counter() - started)

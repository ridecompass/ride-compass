"""交通規制を、規制と条件の組（`traffic_regulations`・`traffic_regulation_slots`）にし、区間へ当てる
（`edge_traffic_regulations`）。規制は2つの出どころ（`domain/traffic_regulation.py: RegulationSource`）から作る——JARTIC の配布の規制は
表に残すだけで、OSM のタグから作る規制（`domain/osm_regulations.py`）をルートと所要時間が読む。JARTIC の規制の当て方の質は、作り直しの
たびに履歴（`regulation_matching_runs`・`regulation_matching_counts`）へ足す。

**OSM の規制は、道のタグから作る規制を道の全区間へ当て、一時停止の点（`node_kinds`の`stop`）は点が乗る区間の、点の`direction`の向き
（無ければ近い方の端へ向かう向き）に通って着く区間の終わりへ当てる**。点が区間の端（交差点・道のつなぎ目）にあれば、どの道のどの向きか
決まらないので当てない。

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

**曲がる所の規制（点）は、規制地点の守る交差点の、入る区間から禁止の出る区間への曲がりへ写す**
（`domain/turn_regulation_matching.py: match_turn`。写せない形は理由ごとに履歴へ数え、禁止を作らない）。当たりの`forward`は入る区間を
交差点へ向かって通る向きで、出る区間は交差点から出る向きに通る。**区間の終わりの規制（点）は、守る交差点（進入方向の点を来る側の点と読み、
進む向きの先から選ぶ）へ入る区間（交差点中央部の規制地点なら進入方向ごと）の、交差点へ向かって通る向きへ写す**
（`domain/turn_regulation_matching.py: guarded_junction`）。どちらも、規制地点に一番近い道を点の規制と同じ確かめで引き、
引けなければ写さない（下の道路網の外の道の段落）。
規制地点は線と同じ升目に分け、升目ごとに周りの区間を1回読む。自転車を除く規制も写し、効くかは読む側が時刻ごとに決める。

**写した区間が段の違う別の道へ重なって分かれた線は写さない**——配布の線は段（高架・地上・地下）を持たず、首都高の高架とその下の
一般道のように真上・真下に重なる道の両方へ写りうる。橋かトンネルの区間と、区間どうしでつながらない別の道の地面の区間が並走していれば
（`domain/map_matching.py: stacked_apart`）、どちらの段の規制か決められないので、どちらへも当てず、理由を履歴に数える。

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

import json
import logging
import math
import statistics
import time
from collections import Counter, defaultdict
from collections.abc import Awaitable, Callable, Hashable, Sequence
from dataclasses import astuple, dataclass
from typing import cast

import asyncpg
import numpy as np
import shapely

from app.batch.common import affected_rows
from app.batch.derive_way_directions import DIVIDED_WAYS_SQL, direction_sql
from app.domain import divided_carriageway as dc
from app.domain.geo import KM_PER_DEGREE_LATITUDE, degrees_covering_m
from app.domain.map_matching import Level, LocalNetwork, Match, MatchParams, Segment, stacked_apart
from app.domain.material_sql import IS_BRIDGE_SQL, IS_TUNNEL_SQL
from app.domain.turn_regulation_matching import JUNCTION_SEARCH_M, Approach, Junctions, guarded_junction, match_turn
from app.domain.traffic import DIRECTION_BACKWARD, VEHICLE_DIRECTION_RULES, highway_rank_sql, one_way_sql, travel_allowed
from app.domain.osm_regulations import READ_KEYS, way_regulations
from app.domain.traffic_regulation import (
    DIRECTED_REGULATION_KINDS,
    REGULATION_SPECS,
    SLOT_FIELDS,
    MatchingMeasure,
    RegulationKind,
    RegulationPlace,
    RegulationShape,
    RegulationSlot,
    RegulationSource,
    bicycles_together,
)
from app.infrastructure.source_models import (
    JARTIC_REGULATIONS_SOURCE_SQL,
    JARTIC_TURN_COORDINATES,
    OFF_NETWORK_WAYS_SQL,
    REGULATION_KIND_CODES,
    WAYS_SOURCE_SQL,
    jartic_points,
    nodes_lookup_sql,
    ways_lookup_sql,
    regulation_slots,
)

logger = logging.getLogger("ridecompass.derive_traffic_regulations")

#: 共通規制種別コードが`$1`のどれかの規制。
_READ_SQL = (f"SELECT regulation_id, kind AS code, slots::text AS slots, shape, prefecture, travel_along,"
             f" {', '.join(JARTIC_TURN_COORDINATES)}, ST_AsBinary(geom) AS wkb"
             f" FROM {JARTIC_REGULATIONS_SOURCE_SQL} r WHERE kind = ANY($1::text[])")

#: 向きを持つ規制の走れる向きを OSM と比べた数の並び（`_OSM_COMPARE_SQL`の`same`が真なら0番、偽なら1番）。
_OSM_DIRECTION_MEASURES = (MatchingMeasure.OSM_SAME_WAYS, MatchingMeasure.OSM_OPPOSITE_WAYS)
_APPROACH_MEASURES = (MatchingMeasure.NO_EDGE, MatchingMeasure.NO_JUNCTION, MatchingMeasure.NO_APPROACH)
#: 交差点の手前の点の規制の、当たる場所ごとの履歴の数える物（写せない理由）。
_JUNCTION_MEASURES: dict[RegulationPlace, tuple[MatchingMeasure, ...]] = {
    RegulationPlace.TURN: (*_APPROACH_MEASURES, MatchingMeasure.EXITS_OFF_ARMS, MatchingMeasure.NO_ALLOWED_EXIT,
                           MatchingMeasure.NO_PROHIBITED_EXIT),
    RegulationPlace.EDGE_END: _APPROACH_MEASURES,
}
#: 規制の当たりの行（`edge_traffic_regulations`の区間の道・区間の番号, 規制, 効く向き, 出る区間の道・区間の番号）。種類と当たる場所は
#: 規制の種類の宣言から決まる。
type _Hit = tuple[int, int, str, bool | None, int | None, int | None]
type _Rows = Sequence[tuple[asyncpg.Record, RegulationKind]]


@dataclass(frozen=True)
class _Outcome:
    """規制1件を写した結果。当たりが空なら、どこへも写せなかった。"""

    hits: list[_Hit]
    #: 写した線の形のずれ（m）。線のほかには無い。
    deviation_m: float | None = None
    #: 写せなかった理由（履歴の数える物）。
    measures: tuple[MatchingMeasure, ...] = ()


@dataclass(frozen=True)
class _Context:
    """写し方が共通に読むもの。"""

    conn: asyncpg.Connection
    params: MatchParams
    edge_share: float
    #: 規制地点に一番近い区間を引く写し方の規制 → 引けた区間（`_POINT_HITS_SQL`の行。引けなければ無い）。
    nearest: dict[str, asyncpg.Record]


@dataclass(frozen=True)
class _Mapping:
    """写し方（当たる場所と配布の形の組）。"""

    #: 写し方の規制（行と種類）を、同じ並びの結果へ写す。
    match: Callable[[_Context, _Rows], Awaitable[list[_Outcome]]]
    #: 規制地点に一番近い区間を引いてから写すか。
    nearest: bool
    #: 両向きに効く当たりを、上下線の反対側の区間へも足すか。
    opposite: bool
    #: ログで当たりの行を数える名前。
    name: str

#: 前の作り直しまでの行を残す履歴の表。
_HISTORY_TABLES = ("regulation_matching_runs", "regulation_matching_counts")

#: 升目の大きさ（度）。升目ごとに周りの区間を1回読むので、大きいほど読む回数が減り、1回に読む区間が増える。
_CELL_DEG = 0.02
#: 線の周りの区間を読む範囲の、探す半径への足し分（m）。照合が隣の候補へ辿る道筋の遠回りを読む範囲に入れる。
_READ_PAD_M = 100.0
_M_PER_DEG_LAT = KM_PER_DEGREE_LATITUDE * 1000

#: 枠の中の区間と、区間の道が橋かトンネルの上か（道の生データが無ければ NULL）・名前・路線番号。
_EDGES_IN_BOX_SQL = f"""
SELECT e.osm_way_id, e.segment_index, e.from_node_id, e.to_node_id, e.distance_m, d.direction, ST_AsBinary(e.geom) AS wkb,
       ({IS_BRIDGE_SQL} OR {IS_TUNNEL_SQL}) AS on_structure, w.tags->>'name' AS name, w.tags->>'ref' AS ref
FROM road_edges e JOIN way_directions d USING (osm_way_id) LEFT JOIN LATERAL {ways_lookup_sql("e.osm_way_id")} w ON true
WHERE e.geom && ST_MakeEnvelope($1, $2, $3, $4, 4326)
"""
_OFF_NETWORK_IN_BOX_SQL = f"""
SELECT ST_AsBinary(w.geom) AS wkb
FROM {OFF_NETWORK_WAYS_SQL} w WHERE w.geom && ST_MakeEnvelope($1, $2, $3, $4, 4326)
"""

#: 点の規制（`$1`）に一番近い区間。区間は、規制地点から`$2`（m）の中で一番近い区間で、道路網の外の道の方が近ければ引かない。
#: `$3`は`$2`を覆う度の幅（前置フィルタ）。
_POINT_HITS_SQL = f"""
SELECT p.regulation_id, e.osm_way_id, e.segment_index
FROM {JARTIC_REGULATIONS_SOURCE_SQL} p
CROSS JOIN LATERAL (
  SELECT e.osm_way_id, e.segment_index, e.geom, ST_Distance(e.geom::geography, p.geom::geography) AS distance
  FROM road_edges e WHERE e.geom && ST_Expand(p.geom, $3)
  ORDER BY distance, e.osm_way_id, e.segment_index LIMIT 1) e
WHERE p.regulation_id = ANY($1::text[]) AND e.distance <= $2
  AND NOT EXISTS (SELECT FROM {OFF_NETWORK_WAYS_SQL} w
                  WHERE w.geom && ST_Expand(p.geom, $3) AND ST_Distance(w.geom::geography, p.geom::geography) < e.distance)
"""

#: 上下線の反対側へも足す写し方の当たる区間と効く向き（`edge_traffic_regulations.forward`）。反対側の区間もここへ足してから、
#: 当たりの表へ写す。
_LINE_HITS_TABLE = """
CREATE TEMP TABLE _line_hits (osm_way_id bigint, segment_index smallint, regulation_id text, forward boolean,
                              PRIMARY KEY (osm_way_id, segment_index, regulation_id)) ON COMMIT DROP
"""

#: 面の規制（`_area_regulations`）が当たる区間。`$1`は長さの割合。面と区間の長さは地上の m で比べる。
_AREA_HITS_SQL = """
SELECT DISTINCT e.osm_way_id, e.segment_index, a.regulation_id
FROM _area_regulations a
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
                       ) -> tuple[list[Segment], dict[tuple[int, int], float], dict[Hashable, Level], tuple[float, ...], _Local]:
    """形`geoms`の外接矩形を`pad_m`広げた中の区間（局所の平面の m）と、区間の長さ（地上の m）と、区間の段と名前（道の生データの
    無い区間は無い）と、読んだ枠と、形を局所の平面へ直す関数。"""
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
    levels: dict[Hashable, Level] = {(row["osm_way_id"], row["segment_index"]): Level(row["on_structure"], row["name"], row["ref"])
                                    for row in rows if row["on_structure"] is not None}
    return segments, {(row["osm_way_id"], row["segment_index"]): row["distance_m"] for row in rows}, levels, box, local


async def _match_cell(conn: asyncpg.Connection, lines: Sequence[tuple[shapely.Geometry, bool]], params: MatchParams
                      ) -> tuple[list[tuple[Match, float]], dict[tuple[int, int], float], dict[tuple[int, int], Segment],
                                 dict[Hashable, Level]]:
    """升目の線（形と、向きを持つ線として写すか）を写した結果と線の長さ（m）の組と、読んだ区間の長さ（地上の m）・区間・段と名前。"""
    segments, lengths, levels, box, local = await _local_edges(conn, [geom for geom, _ in lines], params.radius_m + _READ_PAD_M)
    off_network = await conn.fetch(_OFF_NETWORK_IN_BOX_SQL, *box)
    network = LocalNetwork(segments, [local(shapely.from_wkb(row["wkb"])) for row in off_network])
    return [(network.match(xy, params, directed=directed), shapely.length(shapely.LineString(xy)))
            for xy, directed in ((local(geom), directed) for geom, directed in lines)], lengths, \
        {cast(tuple[int, int], segment.key): segment for segment in segments}, levels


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


def _entry_hits(regulation_id: str, approach: Approach) -> list[_Hit]:
    return [(*cast(tuple[int, int], entry.segment.key), regulation_id, not entry.leaves_along, None, None) for entry in approach.entries]


async def _by_cell(rows: _Rows, geoms: dict[int, shapely.Geometry],
                   match_cell: Callable[[list[int]], Awaitable[list[_Outcome]]]) -> list[_Outcome]:
    """規制（`rows`の番号 → 形`geoms`）を升目ごとに`match_cell`で写した結果を、`rows`の並びにする。形の無い規制は写せない。"""
    outcomes = [_Outcome([])] * len(rows)
    for numbers in _cells(geoms).values():
        for number, outcome in zip(numbers, await match_cell(numbers), strict=True):
            outcomes[number] = outcome
    return outcomes


async def _match_lines(context: _Context, rows: _Rows) -> list[_Outcome]:
    """線の規制を区間の並びへ写す。走れる向きの読めない向きを持つ線と、写した区間が段の違う別の道へ重なって分かれた線
    （`domain/map_matching.py: stacked_apart`）は写さない。"""
    lines: dict[int, tuple[shapely.Geometry, bool]] = {}
    for number, (row, kind) in enumerate(rows):
        directed = kind in DIRECTED_REGULATION_KINDS
        if directed and row["travel_along"] is None:
            continue
        geom = shapely.from_wkb(row["wkb"])
        lines[number] = (shapely.reverse(geom) if directed and not row["travel_along"] else geom, directed)

    async def match_cell(numbers: list[int]) -> list[_Outcome]:
        found, lengths, segments, levels = await _match_cell(context.conn, [lines[n] for n in numbers], context.params)
        outcomes = []
        for number, (match, line_m) in zip(numbers, found, strict=True):
            hit = _line_hits(match, line_m, lengths, context.edge_share)
            if stacked_apart([segments[edge] for edge in hit], levels, context.params.radius_m, context.edge_share):
                outcomes.append(_Outcome([], match.deviation_m, (MatchingMeasure.STACKED_APART,)))
                continue
            outcomes.append(_Outcome([(*edge, rows[number][0]["regulation_id"], forward, None, None) for edge, forward in hit.items()],
                                     match.deviation_m))
        return outcomes

    return await _by_cell(rows, {n: geom for n, (geom, _) in lines.items()}, match_cell)


async def _match_points(context: _Context, rows: _Rows) -> list[_Outcome]:
    """区間に当たる点の規制を、一番近い区間へ当てる。"""
    return [_Outcome([(hit["osm_way_id"], hit["segment_index"], hit["regulation_id"], None, None, None)]
                     if (hit := context.nearest.get(row["regulation_id"])) else [])
            for row, _ in rows]


async def _match_areas(context: _Context, rows: _Rows) -> list[_Outcome]:
    """面の規制を、長さの割合以上が面の中にある区間へ当てる。"""
    async with context.conn.transaction():
        await context.conn.execute(
            f"CREATE TEMP TABLE _area_regulations ON COMMIT DROP AS SELECT r.regulation_id, r.geom"
            f" FROM {JARTIC_REGULATIONS_SOURCE_SQL} r WHERE r.regulation_id = ANY($1::text[])",
            [row["regulation_id"] for row, _ in rows])
        await context.conn.execute("CREATE INDEX ON _area_regulations USING GIST (geom)")
        await context.conn.execute("ANALYZE _area_regulations")
        hits: dict[str, list[_Hit]] = defaultdict(list)
        for hit in await context.conn.fetch(_AREA_HITS_SQL, context.edge_share):
            hits[hit["regulation_id"]].append((hit["osm_way_id"], hit["segment_index"], hit["regulation_id"], None, None, None))
    return [_Outcome(hits[row["regulation_id"]]) for row, _ in rows]


async def _match_junction_signs(context: _Context, rows: _Rows) -> list[_Outcome]:
    """交差点の手前の点の規制を、規制地点の守る交差点へ写す。一番近い区間を引けなかった規制は写さない。"""
    points = [shapely.from_wkb(row["wkb"]) for row, _ in rows]

    async def match_cell(numbers: list[int]) -> list[_Outcome]:
        segments, _, _, _, local = await _local_edges(context.conn, [points[n] for n in numbers], JUNCTION_SEARCH_M + _READ_PAD_M)
        junctions = Junctions.of(segments)
        return [_match_junction_sign(rows[n][0], rows[n][1], points[n], junctions, local, context.nearest) for n in numbers]

    return await _by_cell(rows, dict(enumerate(points)), match_cell)


def _match_junction_sign(row: asyncpg.Record, kind: RegulationKind, point: shapely.Geometry, junctions: Junctions,
                         local: _Local, nearest: dict[str, asyncpg.Record]) -> _Outcome:
    if row["regulation_id"] not in nearest:
        return _Outcome([], measures=(MatchingMeasure.NO_EDGE,))
    [location] = local(point)
    aheads, exits = (local(shapely.MultiPoint(jartic_points(row[column]))) for column in ("approach", "exits"))
    if REGULATION_SPECS[kind].place is RegulationPlace.EDGE_END:
        approach = guarded_junction(location, aheads, junctions, behind=True)
        return (_Outcome([], measures=(approach,)) if isinstance(approach, MatchingMeasure)
                else _Outcome(_entry_hits(row["regulation_id"], approach)))
    turn = match_turn(location, aheads, exits, junctions)
    if isinstance(turn, MatchingMeasure):
        return _Outcome([], measures=(turn,))
    [entry] = turn.approach.entries
    return _Outcome(sorted({(*cast(tuple[int, int], entry.segment.key), row["regulation_id"], not entry.leaves_along,
                             *cast(tuple[int, int], arm.segment.key)) for arm in turn.prohibited}))


_JUNCTION_SIGNS = _Mapping(_match_junction_signs, nearest=True, opposite=False, name="交差点の手前")
#: 区間に当たる規制の、配布の形ごとの写し方。
_EDGE_MAPPINGS = {RegulationShape.LINE: _Mapping(_match_lines, nearest=False, opposite=True, name="線"),
                  RegulationShape.POINT: _Mapping(_match_points, nearest=True, opposite=True, name="点"),
                  RegulationShape.AREA: _Mapping(_match_areas, nearest=False, opposite=False, name="面")}


def _both_ways_closed(hits: Sequence[_Hit], slots: dict[str, list[RegulationSlot]]) -> tuple[int, int]:
    """区間に当たる当たり`hits`のうち、同じ区間の逆の向きに当たった規制の組で、条件の組`slots`（規制→組）が
    どこかの同じ時刻にどちらも自転車に効くもの（`domain/traffic_regulation.py: bicycles_together`）の、区間の数と規制の組の数。"""
    by_edge: dict[tuple[int, int], tuple[set[str], set[str]]] = defaultdict(lambda: (set(), set()))
    for way, segment, regulation_id, forward, *_ in hits:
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


_READ_KEYS_SQL = f"ARRAY[{', '.join(f"'{key}'" for key in READ_KEYS)}]"

#: OSM の規制を作るかもしれない道（規制を作るタグのどれかを持つ道路網の道）と、物理の通行方向・タグの通行方向。タグは`READ_KEYS`の
#: 値だけを、前後の空白を落とした小文字で渡す（タグの通行方向の引き当てと同じ正規化）。
_OSM_WAYS_SQL = f"""
WITH o AS MATERIALIZED (
  SELECT w.osm_way_id AS id, w.tags, d.direction AS physical
  FROM {WAYS_SOURCE_SQL} w JOIN way_directions d USING (osm_way_id)
  WHERE w.tags ?| {_READ_KEYS_SQL}
)
SELECT o.id AS osm_way_id, o.physical, t.direction AS tagged,
       (SELECT jsonb_object_agg(key, lower(btrim(value))) FROM jsonb_each_text(o.tags)
        WHERE key = ANY({_READ_KEYS_SQL}))::text AS tags
FROM o JOIN ({direction_sql("SELECT id, tags FROM o")}) t USING (id)
"""

#: OSM の道の規制を、道の全区間へ当てる。
_OSM_WAY_HITS_SQL = """
INSERT INTO edge_traffic_regulations (osm_way_id, segment_index, regulation_id, kind, place, forward)
SELECT e.osm_way_id, e.segment_index, r.regulation_id, r.kind, k.place, r.forward
FROM _osm_way_regulations r JOIN road_edges e USING (osm_way_id) JOIN traffic_regulation_kinds k USING (kind)
"""

#: 一時停止の点が乗る区間ごとに、その区間を点へ向かって通る向き（`forward`。区間の形の向きに通って点に着くなら真）と、止まる
#: 入り口か（`kept`）。止まる入り口の決め方は OSM の定め（https://wiki.openstreetmap.org/wiki/Tag:highway%3Dstop・
#: https://wiki.openstreetmap.org/wiki/Key:stop）に従う:
#: - 区間の途中の点: その区間。向きは`direction`の向き（無ければ近い方の端へ向かう向き）。
#: - 区間の端の点で、端が2つ以下（道のつなぎ目・行き止まり）: `direction`の向きに点へ着く区間がちょうど1つならそれ（2本の道の
#:   描いた向きが逆なら、どちらの道の向きかが決まらない）。
#: - 区間の端の点の`stop=all`: 点へ入る全部の区間。交差点の点の`stop=minor`: 点へ入る区間のうち、階級（`domain/traffic.py:
#:   HIGHWAY_RANK`）が一番高い道より低い道の区間。
#: - ほかの区間の端の点（交差点の点に入り口を書かない点等）: 止まる入り口が決まらないので当てない。
#: 一時停止の点は先に作り置き、点から区間を空間の索引で引く（作り置かないと、道の全区間に乗る点を先に拾う計画になる）。
#: 点ごとの数え上げは窓関数で出し、途中の結果どうしを結合しない（結合すると行数の見積もりが外れ、計画が崩れる）。
_OSM_STOP_TOUCHES_SQL = f"""
CREATE TEMP TABLE _osm_stops ON COMMIT DROP AS
WITH s AS MATERIALIZED (
    SELECT nk.osm_node_id, n.geom, lower(btrim(n.tags->>'direction')) AS direction, lower(btrim(n.tags->>'stop')) AS stop
    FROM node_kinds nk JOIN LATERAL {nodes_lookup_sql("nk.osm_node_id")} n ON true
    WHERE nk.kind = 'stop'
),
touch AS (
    SELECT s.osm_node_id, s.direction, s.stop, e.osm_way_id, e.segment_index,
           CASE s.osm_node_id WHEN e.to_node_id THEN true WHEN e.from_node_id THEN false END AS arrives_forward,
           CASE s.direction WHEN 'forward' THEN true WHEN 'backward' THEN false
                ELSE ST_LineLocatePoint(e.geom, s.geom) >= 0.5 END AS along
    FROM s JOIN road_edges e ON e.geom && s.geom AND ST_Intersects(e.geom, s.geom)
),
ranked AS (
    SELECT t.*, w.highway IS NOT NULL AS at_end, {highway_rank_sql("w.highway")} AS rank
    FROM touch t LEFT JOIN LATERAL {ways_lookup_sql("t.osm_way_id")} w ON t.arrives_forward IS NOT NULL
),
node AS (
    SELECT r.*, count(*) FILTER (WHERE at_end) OVER n AS ends, max(rank) FILTER (WHERE at_end) OVER n AS top_rank
    FROM ranked r WINDOW n AS (PARTITION BY osm_node_id)
),
chosen AS (
    SELECT osm_node_id, osm_way_id, segment_index, coalesce(arrives_forward, along) AS forward,
           ends <= 2 AND direction IN ('forward', 'backward') AS by_direction,
           CASE
             WHEN ends = 0 THEN true
             WHEN arrives_forward IS NULL THEN false
             WHEN ends <= 2 AND direction IN ('forward', 'backward') THEN arrives_forward = (direction = 'forward')
             WHEN stop = 'all' THEN true
             WHEN stop = 'minor' AND ends > 2 THEN at_end AND rank < top_rank
             ELSE false
           END AS approach
    FROM node
)
SELECT 'osm-node-' || osm_node_id || '-{RegulationKind.STOP.value}' AS regulation_id, osm_way_id, segment_index, forward,
       approach AND (NOT by_direction OR count(*) FILTER (WHERE approach) OVER (PARTITION BY osm_node_id) = 1) AS kept
FROM chosen
"""

#: 止まる入り口が決まった一時停止の点の規制と、入り口の区間の終わりへの当たり（区間の終わりに当たる種類）。
_OSM_STOP_REGULATIONS_SQL = f"""
INSERT INTO traffic_regulations (regulation_id, kind, shape, source)
SELECT DISTINCT regulation_id, '{RegulationKind.STOP.value}', '{RegulationShape.POINT.value}', '{RegulationSource.OSM.value}'
FROM _osm_stops WHERE kept
"""

_OSM_STOP_HITS_SQL = """
INSERT INTO edge_traffic_regulations (osm_way_id, segment_index, regulation_id, kind, place, forward)
SELECT s.osm_way_id, s.segment_index, s.regulation_id, r.kind, k.place, s.forward
FROM _osm_stops s JOIN traffic_regulations r USING (regulation_id) JOIN traffic_regulation_kinds k USING (kind)
WHERE s.kept
"""


async def _copy_regulations(conn: asyncpg.Connection, regulations: list[tuple[str, str, str, str]],
                            slots: list[tuple[object, ...]]) -> None:
    """規制（ID・種類・形・出どころ）と時間帯の組（ID・組の番号・`SLOT_FIELDS`）を書く。"""
    await conn.copy_records_to_table("traffic_regulations", records=regulations, columns=["regulation_id", "kind", "shape", "source"])
    await conn.copy_records_to_table("traffic_regulation_slots", records=slots, columns=["regulation_id", "slot", *SLOT_FIELDS])


async def _write_osm(conn: asyncpg.Connection) -> tuple[Counter[str], int, int]:
    """OSM のタグから規制を作って書く。種類ごとの規制の数・読めなかった時間帯つきの値の数・当てなかった一時停止の点の数。"""
    regulations: list[tuple[str, str, str, str]] = []
    slots: list[tuple[object, ...]] = []
    way_hits: list[tuple[str, int, str, bool | None]] = []
    unreadable = 0
    for row in await conn.fetch(_OSM_WAYS_SQL):
        built, failed = way_regulations(json.loads(row["tags"]), row["physical"], row["tagged"])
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
    await conn.execute(_OSM_STOP_TOUCHES_SQL)
    stops = affected_rows(await conn.execute(_OSM_STOP_REGULATIONS_SQL))
    await conn.execute(_OSM_STOP_HITS_SQL)
    skipped = await conn.fetchval("SELECT count(*) FROM (SELECT FROM _osm_stops GROUP BY regulation_id HAVING NOT bool_or(kept)) x")
    by_kind = Counter(kind for _, kind, _, _ in regulations)
    by_kind[RegulationKind.STOP.value] = stops
    return by_kind, unreadable, skipped


def _quantiles(values: Sequence[float]) -> tuple[float | None, float | None]:
    """中央値と90%点。"""
    if len(values) < 2:
        return (values[0], values[0]) if values else (None, None)
    deciles = statistics.quantiles(values, n=10, method="inclusive")
    return deciles[4], deciles[8]


def _history_rows(revision: int, groups: dict[tuple[str, str], list[_Outcome]]) -> list[tuple]:
    """都道府県・種類ごとの、写そうとした規制の数・写せなかった規制の数・写せた線の形のずれの中央値と90%点（m）。"""
    return [(revision, prefecture, kind, len(found), sum(not outcome.hits for outcome in found),
             *_quantiles([outcome.deviation_m for outcome in found if outcome.hits and outcome.deviation_m is not None]))
            for (prefecture, kind), found in sorted(groups.items())]


def _count_rows(revision: int, groups: dict[tuple[str, str], list[_Outcome]], compared: dict[tuple[str, str], list[int]]
                ) -> list[tuple]:
    """都道府県ごとの、区間の向きを持つ種類の走れる向きが OSM と同じ・逆の規制と道の組の数と、種類ごとの写せなかった理由
    （`_measures`）ごとの規制の数（無ければ0）。"""
    return [*((revision, prefecture, kind, measure.value, compared.get((prefecture, kind), [0, 0])[i])
              for prefecture, kind in sorted(groups) if kind in DIRECTED_REGULATION_KINDS
              for i, measure in enumerate(_OSM_DIRECTION_MEASURES)),
            *((revision, prefecture, kind, measure.value, sum(outcome.measures.count(measure) for outcome in found))
              for (prefecture, kind), found in sorted(groups.items()) for measure in _measures(RegulationKind(kind)))]


def _measures(kind: RegulationKind) -> tuple[MatchingMeasure, ...]:
    """種類ごとに履歴へ数える、写せなかった理由。交差点の手前の点の種類は`_JUNCTION_MEASURES`、線で配る区間の種類は段の重なり。"""
    spec = REGULATION_SPECS[kind]
    if spec.place in _JUNCTION_MEASURES:
        return _JUNCTION_MEASURES[spec.place]
    return (MatchingMeasure.STACKED_APART,) if RegulationShape.LINE in spec.shapes else ()


async def derive(conn: asyncpg.Connection, *, edge_share: float, match_radius_m: float, match_step_m: float,
                 match_sigma_m: float, match_beta_m: float, named_gap_m: float, geometric_gap_m: float,
                 bearing_tolerance_deg: float) -> None:
    """線の規制は、探す半径`match_radius_m`・点の間隔`match_step_m`・放射の`match_sigma_m`・遷移の`match_beta_m`で写し、
    掛かる長さが区間の長さと線の長さの短い方の`edge_share`以上の区間へ当てる。当てる区間に、橋かトンネルの区間と、つながらない
    別の道の地面の区間があり、地面の区間の長さの`edge_share`以上が橋かトンネルの区間から`match_radius_m`の中にあれば、その線は
    当てない。面の規制は、長さの`edge_share`以上が面の中にある区間へ当てる。
    区間に当たる点の規制は、探す半径`match_radius_m`の中の区間へ当てる。曲がる所・区間の終わりの規制は、探す半径`match_radius_m`の中に
    区間があるときだけ、規制地点の守る交差点へ写す。
    上下線の反対側は、上下線の判定と同じ相方の条件（距離と向きの差は較正値`divided.*`）で引く。"""
    started = time.perf_counter()
    read = await conn.fetch(_READ_SQL, list(REGULATION_KIND_CODES))
    # 宣言の形に無い規制（宣言を変える前の取込が採った形）は写さない。写すと、種類の表に無い場所・向きの当たりができる。
    regulations = [row for row in read if row["shape"] in REGULATION_SPECS[REGULATION_KIND_CODES[row["code"]]].shapes]
    if len(regulations) < len(read):
        logger.warning("種類の宣言の形に無い交通規制 %d件は写していません（取り直すと取込が採らない）", len(read) - len(regulations))
    rows = [(row, REGULATION_KIND_CODES[row["code"]]) for row in regulations]
    kinds = [kind for _, kind in rows]
    kind_of = {row["regulation_id"]: kind for row, kind in rows}
    regulation_slot_values = {row["regulation_id"]: regulation_slots(row["slots"]) for row in regulations}
    slots = [(regulation_id, number, *astuple(slot))
             for regulation_id, values in regulation_slot_values.items() for number, slot in enumerate(values, start=1)]
    # 交差点の手前に当たる種類は形によらず規制地点から写し、区間に当たる種類は配布の形で写し方を分ける。
    mappings = [_JUNCTION_SIGNS if REGULATION_SPECS[kind].place in _JUNCTION_MEASURES else _EDGE_MAPPINGS[RegulationShape(row["shape"])]
                for row, kind in rows]
    nearest = {hit["regulation_id"]: hit for hit in await conn.fetch(
        _POINT_HITS_SQL, [row["regulation_id"] for (row, _), mapping in zip(rows, mappings, strict=True) if mapping.nearest],
        match_radius_m, degrees_covering_m(match_radius_m))}
    context = _Context(conn, MatchParams(match_radius_m, match_step_m, match_sigma_m, match_beta_m), edge_share, nearest)
    outcomes = [_Outcome([])] * len(rows)
    hit_rows: dict[str, int] = {}
    for mapping in dict.fromkeys(mappings):
        numbers = [number for number, of in enumerate(mappings) if of is mapping]
        for number, outcome in zip(numbers, await mapping.match(context, [rows[n] for n in numbers]), strict=True):
            outcomes[number] = outcome
        hit_rows[mapping.name] = sum(len(outcomes[n].hits) for n in numbers)
    opposable = [hit for mapping, outcome in zip(mappings, outcomes, strict=True) if mapping.opposite for hit in outcome.hits]
    others = [hit for mapping, outcome in zip(mappings, outcomes, strict=True) if not mapping.opposite for hit in outcome.hits]
    groups: dict[tuple[str, str], list[_Outcome]] = defaultdict(list)
    for (row, kind), outcome in zip(rows, outcomes, strict=True):
        groups[(row["prefecture"], kind.value)].append(outcome)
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
        osm_counts, unreadable, skipped_stops = await _write_osm(conn)
        logger.info("OSM の交通規制: 種類ごと %s。読めなかった時間帯つきの値 %d。止まる入り口が決まらず当てなかった一時停止の点 %d",
                    osm_counts, unreadable, skipped_stops)
        if not regulations:
            logger.warning("JARTIC の交通規制が1件も取り込まれていません")
            return
        await _copy_regulations(
            conn, [(row["regulation_id"], kind.value, row["shape"], RegulationSource.JARTIC.value) for row, kind in rows], slots)
        await conn.execute(_LINE_HITS_TABLE)
        await conn.copy_records_to_table("_line_hits", records=[hit[:4] for hit in sorted(opposable, key=lambda hit: (hit[0], hit[1], hit[2]))],
                                         columns=["osm_way_id", "segment_index", "regulation_id", "forward"])
        prefecture_kind = {row["regulation_id"]: (row["prefecture"], kind.value) for row, kind in rows}
        compared: dict[tuple[str, str], list[int]] = defaultdict(lambda: [0, 0])
        for pair in await conn.fetch(_OSM_COMPARE_SQL):
            compared[prefecture_kind[pair["regulation_id"]]][0 if pair["same"] else 1] += 1  # `_OSM_DIRECTION_MEASURES`の並び
        await conn.execute(f"CREATE TEMP TABLE _divided_ways ON COMMIT DROP AS {DIVIDED_WAYS_SQL}")
        await conn.execute("CREATE INDEX ON _divided_ways USING GIST (geom)")
        await conn.execute("ANALYZE _divided_ways")
        opposite = affected_rows(await conn.execute(_opposite_sql(named_gap_m, geometric_gap_m, bearing_tolerance_deg)))
        await conn.execute(
            "INSERT INTO edge_traffic_regulations (osm_way_id, segment_index, regulation_id, kind, place, forward)"
            " SELECT h.osm_way_id, h.segment_index, h.regulation_id, t.kind, k.place, h.forward"
            " FROM _line_hits h JOIN traffic_regulations t USING (regulation_id) JOIN traffic_regulation_kinds k USING (kind)")
        await conn.copy_records_to_table(
            "edge_traffic_regulations",
            records=[(way, segment, regulation_id, kind_of[regulation_id].value, REGULATION_SPECS[kind_of[regulation_id]].place.value,
                      forward, exit_way, exit_segment)
                     for way, segment, regulation_id, forward, exit_way, exit_segment in others],
            columns=["osm_way_id", "segment_index", "regulation_id", "kind", "place", "forward", "exit_osm_way_id",
                     "exit_segment_index"])
        await conn.copy_records_to_table("regulation_matching_runs", records=_history_rows(revision, groups), columns=[
            "revision", "prefecture", "kind", "regulations", "unmatched", "deviation_p50_m", "deviation_p90_m"])
        await conn.copy_records_to_table("regulation_matching_counts", records=_count_rows(revision, groups, compared),
                                         columns=["revision", "prefecture", "kind", "measure", "count"])
    reversed_prefectures = {key: counts for key, counts in sorted(compared.items()) if counts[1] > counts[0]}
    if reversed_prefectures:
        logger.warning("向きを持つ規制の走れる向きが、OSM の一方通行の向きと逆の道の方が多い都道府県・種類 %s"
                       "（[同じ, 逆]の規制と道の組の数）", reversed_prefectures)
    closed_edges, closed_pairs = _both_ways_closed(
        [hit for hit, kind in ((hit, kind_of[hit[2]]) for outcome in outcomes for hit in outcome.hits)
         if REGULATION_SPECS[kind].place is RegulationPlace.EDGE], regulation_slot_values)
    if closed_edges:
        logger.warning("同じ時刻に両向きとも自転車が通れなくなる区間 %d（逆の向きに当たった規制の組 %d）", closed_edges, closed_pairs)
    by_kind = {kind.value: kinds.count(kind) for kind in dict.fromkeys(REGULATION_KIND_CODES.values())}
    logger.info("JARTIC の交通規制: %d件（種類ごと %s。条件の組 %d・うち自転車も対象 %d）。写せなかった %d件。"
                "区間へ当てた行: 写し方ごと %s（ほかに上下線の反対側 %d。線・点のうち向きを持つ %d） / 照合 %.1f秒・計 %.1f秒",
                len(regulations), by_kind, len(slots), sum(slot[2] for slot in slots),
                sum(not outcome.hits for outcome in outcomes), hit_rows, opposite,
                sum(hit[3] is not None for hit in opposable), matched_at - started, time.perf_counter() - started)

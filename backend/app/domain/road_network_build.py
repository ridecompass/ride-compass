"""道の事実から、取込範囲全体の道路網の配列（`domain/road_network.py: RoadNetwork`）を組む。

道の事実から安く導ける値は、ここで取込範囲全体について1回だけ求める: 区間と頂点の階級、端のそばの向きの欠け、
形の外接矩形、道の向き、断面から決まる値（要約・点の間・標高の無い長さ・気圧を出す標高。勾配の規則は
`domain/elevation_profile.py: interval_grade`の1つ）、断面から決まる材料（出どころが`profile`の勾配と登りの量。読み出した
行列の列は値を持たず、ここで埋める）、数値の材料の平均、道1本の材料。ルート生成と地図（レンズ・区分の層・押した道の小窓）と派生データベースの書き出しは、
ここで出した値を読み、要求の中で求め直さない。

**道1本の材料は、区間の値を1つの集め方で道ごとに1回集める**（区間ごとに一番若い行の値を、道の向きに走った値
（`along_way`）にして、区間の長さで重みを付けて集める）: 数値は値のある区間の平均、真偽と分類は区間の長さの和が一番長い値
（同じ長さなら小さい値。真偽は1.0か0.0）。値の無い区間は数えず、どの区間にも値が無ければ値を持たない。

組む途中の列は書き先（`NetworkColumns`）が持ち、ここは区間を道の境目に揃えた束ごとに読んで書く——道路網の全区間の値を一度に
メモリへ置かない。組み終えた列は、道を地図の場所の順に並べ替えて別の書き先へ写す（`domain/road_network.py`「行の並び」）。
"""

import itertools
from dataclasses import dataclass, fields
from typing import Any, Protocol

import numpy as np

from app.domain.elevation_profile import (
    GRADE_CLASSES,
    SUMMARY_COLUMNS,
    ElevationProfiles,
    distribution_of,
    grade_weights,
    profile_spans,
    profile_summaries,
)
from app.domain.geo import bearings_between, to_degrees
from app.domain.material_catalog import ELEVATION_GAIN_PER_KM, GRADIENT_PERCENT, MATERIAL_CATALOG
from app.domain.place_cells import cells_of
from app.domain.road_network import EDGE_POINT_RUNS, RoadNetwork, edge_key, is_edge_row_field
from app.domain.search_graph import EDGE_VALUE_DTYPE, range_positions, run_starts
from app.domain.traffic_regulation import SLOT_FIELDS, RegulationKind, invariant_slots, regulation_codes


@dataclass(frozen=True)
class NetworkRegulations:
    """区間に当たった交通規制（`infrastructure/road_graph_repository.py: get_network_regulations`）。規制は0始まりの番号で、
    当たりは区間の番号順、組は規制の番号順。"""

    regulation_count: int
    #: 規制ごとの種類（`domain/traffic_regulation.py: REGULATION_KINDS`の番号）。
    regulation_kind: np.ndarray
    hit_way: np.ndarray
    hit_segment: np.ndarray
    hit_regulation: np.ndarray
    #: 当たりの効く向き（`HIT_BOTH_WAYS`なら両向き、1なら道の形の向き、0ならその逆）。
    hit_forward: np.ndarray
    slot_regulation: np.ndarray
    slot_values: np.ndarray  # (組, `domain/traffic_regulation.py: SLOT_FIELDS`)

    @classmethod
    def none(cls) -> "NetworkRegulations":
        empty = np.zeros(0, dtype=np.int64)
        return cls(0, empty, empty, empty, empty, empty, empty, np.zeros((0, len(SLOT_FIELDS)), dtype=np.int16))


#: 両向きに効く当たり（`NetworkRegulations.hit_forward`）。
HIT_BOTH_WAYS = -1


def one_way_rows(edge_way_id: np.ndarray, edge_segment: np.ndarray, blocked: np.ndarray) -> np.ndarray:
    """区間の行ごとに、区間の両向きの行のうち片向きの行だけが`blocked`の区間の行か。区間の行は道・区間の番号順。"""
    _, owner, rows = np.unique(edge_key(edge_way_id, edge_segment), return_inverse=True, return_counts=True)
    return ((np.bincount(owner, weights=blocked) == 1) & (rows == 2))[owner]


def regulation_arrays(edge_way_id: np.ndarray, edge_segment: np.ndarray, edge_forward: np.ndarray,
                      regulations: NetworkRegulations) -> tuple[dict[str, Any], dict[RegulationKind, np.ndarray]]:
    """`RoadNetwork`の規制の欄と、規制の種類ごとの材料の列の番号（`domain/traffic_regulation.py: REGULATION_VOCABS`。時刻で
    変わらない組だけで決める）。区間の行は道・区間の番号順で、当たりは区間の行のうち効く向きの行に付く。"""
    row_key = edge_key(edge_way_id, edge_segment)
    hit_key = edge_key(regulations.hit_way, regulations.hit_segment)
    low, high = np.searchsorted(row_key, hit_key, "left"), np.searchsorted(row_key, hit_key, "right")
    per_hit = high - low
    row = range_positions(low, per_hit)
    hit = np.repeat(np.arange(len(hit_key)), per_hit)
    wanted = np.asarray(regulations.hit_forward)[hit]
    keep = (wanted == HIT_BOTH_WAYS) | (np.asarray(edge_forward)[row] == (wanted == 1))
    row, hit = row[keep], hit[keep]
    order = np.argsort(row, kind="stable")
    regulation = np.asarray(regulations.hit_regulation)[hit][order]
    count = np.bincount(row[order], minlength=len(row_key)).astype(np.int16)
    slot_count = np.bincount(regulations.slot_regulation, minlength=regulations.regulation_count).astype(np.int16)
    fields = {
        "edge_regulation_start": np.cumsum(count, dtype=np.int64) - count, "edge_regulation_count": count,
        "regulation_index": regulation.astype(np.int32),
        "regulation_kind": np.asarray(regulations.regulation_kind, dtype=np.int8),
        "regulation_slot_start": np.cumsum(slot_count, dtype=np.int64) - slot_count, "regulation_slot_count": slot_count,
        "regulation_slot_values": regulations.slot_values,
    }
    return fields, regulation_codes(np.arange(len(row_key)), fields["edge_regulation_start"], count, regulation,
                                    fields["regulation_kind"], slot_count, regulations.slot_values,
                                    invariant_slots(regulations.slot_values), slotless_active=True)


class GrowingColumn(Protocol):
    """行数を組み終えるまで知らない列。束ごとに書き足し、閉じると`NetworkColumns`から引ける。"""

    def append(self, values: np.ndarray) -> None: ...

    def close(self) -> None: ...


class NetworkColumns(Protocol):
    """組む道路網の列の書き先。列の名前は`RoadNetwork`の欄の名前。"""

    def fixed(self, name: str, shape: tuple[int, ...], dtype: Any) -> np.ndarray:
        """行数の決まった列を0で埋めて作り、書ける配列として返す。"""
        ...

    def growing(self, name: str, dtype: Any, trailing: tuple[int, ...] = ()) -> GrowingColumn:
        """書き足していく列を作る（`trailing`は2次元目以降の形）。"""
        ...

    def __getitem__(self, name: str) -> np.ndarray:
        """書き終えた列（書き足す列は閉じたもの）。大きさの決まった列は、書ける配列のまま返す。"""
        ...

    def settle(self) -> None:
        """ここまでに書いた分を書き先へ落とし、手元のメモリから手放す。"""
        ...


def put(columns: NetworkColumns, name: str, values: np.ndarray) -> None:
    """求め終えた配列`values`を、列`name`として丸ごと書く。"""
    columns.fixed(name, values.shape, values.dtype)[...] = values


#: 道の境目に揃えて束にする、区間の行の目安の数。束ごとの一時的なメモリがこの数に比例する。
_BATCH_ROWS = 200_000


def build_road_network(
    columns: NetworkColumns, ordered: NetworkColumns, *, revision: int, numeric_ids: tuple[str, ...], categorical_ids: tuple[str, ...],
    categorical_vocab: tuple[tuple[str | None, ...], ...], max_grade: float, steepest_min_interval_m: float,
) -> RoadNetwork:
    """`columns`に書いた道の事実から、導く列を同じ`columns`へ書き、道を地図の場所の順に並べ替えて`ordered`へ写した
    `RoadNetwork`を組む。

    書いてある列: 頂点（`node_osm_id`・座標・`node_signal_place`・`node_branch_count`）、区間（`edge_way_id`から
    `edge_shape_points`までの道の事実と、端のそばの向き。形から決まらない向きはNaN）、形の点、材料（`numeric_values`・
    `categorical_codes`・`distance_m`・`bearing_deg`・中点）、断面の点と、規制の欄。区間の行は道・区間の番号順で、形と断面の
    点は区間ごとに道の順方向に1回だけ、区間の行の順に隙間なく並べ、両向きの行が同じ点を指す。`numeric_values`の断面から
    決まる列と、端のそばの向きの欠けは、書いてある列の中で埋める。

    区間は道の境目に揃えた束ごとに読んで書く——道1本の値と道の向きは束の中で決まる。勾配の分布だけは全区間から決まるので、
    先に束ごとの重みを集めてから書く。"""
    way = columns["edge_way_id"]
    edge_count = len(way)
    batches = _way_batches(way)
    distance = columns["distance_m"]
    shape_start, profile_start = columns["edge_shape_start"], columns["edge_profile_start"]
    profile_points = columns["edge_profile_points"]
    elevation, position = columns["profile_elevation_m"], columns["profile_position"]
    profile_ends = _point_ends(profile_start, batches, len(elevation))

    weights = np.zeros(len(GRADE_CLASSES))
    for (a, b), p1 in zip(itertools.pairwise(batches), profile_ends, strict=True):
        p0, first = int(profile_start[a]), np.flatnonzero(_first_of_edge(way[a:b], columns["edge_segment"][a:b])) + a
        weights += grade_weights(profile_start[first] - p0, profile_points[first], elevation[p0:p1],
                                          position[p0:p1], distance[first], max_grade)
    distribution = distribution_of(weights)

    node_rank = columns.fixed("node_max_rank", (len(columns["node_osm_id"]),), np.int8)
    derived = {name: columns.fixed(name, (edge_count,), dtype) for name, dtype in (
        *((name, np.int32) for name in ("edge_min_lon_e7", "edge_min_lat_e7", "edge_max_lon_e7", "edge_max_lat_e7")),
        *((name, np.float32) for name in (*SUMMARY_COLUMNS, "edge_way_bearing_deg", "unknown_elevation_m",
                                          "mean_elevation_m") if name != "average_grade"),
        ("edge_span_start", np.int64), ("edge_span_count", np.int32))}
    spans_out = {name: columns.growing(name, dtype) for name, dtype in (
        ("span_length_m", np.float32), ("span_grade", np.float32), ("span_carries", np.bool_))}
    values = columns["numeric_values"]
    codes = columns["categorical_codes"]
    ways_out = {"way_osm_id": columns.growing("way_osm_id", np.int64),
                "way_numeric_values": columns.growing("way_numeric_values", EDGE_VALUE_DTYPE, (len(numeric_ids),)),
                "way_categorical_codes": columns.growing("way_categorical_codes", np.int16, (codes.shape[1],))}
    weighted, known_length = np.zeros(len(numeric_ids)), np.zeros(len(numeric_ids))
    span_count = 0
    shape_ends = _point_ends(shape_start, batches, len(columns["shape_lon_e7"]))

    for (a, b), p1, s1 in zip(itertools.pairwise(batches), profile_ends, shape_ends, strict=True):
        rows = slice(a, b)
        batch_way, forward = np.asarray(way[rows]), np.asarray(columns["edge_forward"][rows], dtype=bool)
        first_of_edge = _first_of_edge(batch_way, columns["edge_segment"][rows])
        edge_of_row = np.cumsum(first_of_edge) - 1
        length = np.asarray(distance[rows], dtype=np.float64)
        tail, head = np.asarray(columns["edge_from"][rows]), np.asarray(columns["edge_to"][rows])
        rank = np.asarray(columns["edge_rank"][rows])
        np.maximum(node_rank, node_max_ranks(len(node_rank), tail, head, rank), out=node_rank)

        # 束の区間の端の頂点だけを度へ直し、束の中の番号で引く。
        ends, local = np.unique(np.r_[tail, head], return_inverse=True)
        lat, lon = to_degrees(columns["node_lat_e7"][ends]), to_degrees(columns["node_lon_e7"][ends])
        local_tail, local_head = local[:b - a], local[b - a:]
        for name in ("edge_start_bearing_deg", "edge_end_bearing_deg"):
            columns[name][rows] = filled_bearings(columns[name][rows], lat, lon, local_tail, local_head)
        derived["edge_way_bearing_deg"][rows] = _way_bearings(lat, lon, batch_way, forward, local_tail, local_head)

        s0 = int(shape_start[a])
        shape_starts = np.asarray(shape_start[rows][first_of_edge], dtype=np.int64) - s0
        for name, reduce, shape in (("edge_min_lon_e7", np.minimum, "shape_lon_e7"),
                                     ("edge_min_lat_e7", np.minimum, "shape_lat_e7"),
                                     ("edge_max_lon_e7", np.maximum, "shape_lon_e7"),
                                     ("edge_max_lat_e7", np.maximum, "shape_lat_e7")):
            derived[name][rows] = reduce.reduceat(np.asarray(columns[shape][s0:s1]), shape_starts)[edge_of_row]

        p0 = int(profile_start[a])
        start = np.asarray(profile_start[rows], dtype=np.int64) - p0
        points = np.asarray(profile_points[rows], dtype=np.int32)
        batch_elevation = np.asarray(elevation[p0:p1], dtype=np.float32)
        batch_position = np.asarray(position[p0:p1], dtype=np.float32)
        spans = profile_spans(ElevationProfiles(start, points, forward, batch_elevation, batch_position, distribution,
                                                max_grade), length)
        derived["edge_span_start"][rows] = spans.start + span_count
        derived["edge_span_count"][rows] = spans.count
        span_count += len(spans.length_m)
        for name, column in (("span_length_m", spans.length_m), ("span_grade", spans.grade),
                             ("span_carries", spans.carries)):
            spans_out[name].append(column)
        derived["unknown_elevation_m"][rows] = spans.unknown_m
        derived["mean_elevation_m"][rows] = spans.mean_elevation_m
        summaries = dict(zip(SUMMARY_COLUMNS, profile_summaries(
            start, points.astype(np.int64), forward, batch_elevation, batch_position, length, steepest_min_interval_m,
            max_grade).T, strict=True))
        for name, column in summaries.items():
            if name != "average_grade":
                derived[name][rows] = column

        batch_values = values[rows]
        for material_id, column in ((GRADIENT_PERCENT, summaries["average_grade"]),
                                    (ELEVATION_GAIN_PER_KM, per_km(summaries["elevation_gain_m"], length))):
            if material_id in numeric_ids:
                batch_values[:, numeric_ids.index(material_id)] = column
        known = ~np.isnan(batch_values)
        weighted += np.where(known, batch_values * length[:, None], 0.0).sum(axis=0)
        known_length += (known * length[:, None]).sum(axis=0)
        for name, column in _way_values(batch_way, first_of_edge, forward, length, numeric_ids, batch_values,
                                        summaries["elevation_loss_m"], codes[rows]).items():
            ways_out[name].append(column)
        columns.settle()

    for growing in (*spans_out.values(), *ways_out.values()):
        growing.close()
    means = np.divide(weighted, known_length, out=np.full(len(numeric_ids), np.nan), where=known_length > 0)
    _order_by_place(columns, ordered)
    arrays = {f.name: ordered[f.name] for f in fields(RoadNetwork) if f.name not in _NOT_ARRAYS}
    return RoadNetwork(revision=revision, numeric_ids=numeric_ids, categorical_ids=categorical_ids,
                       categorical_vocab=categorical_vocab,
                       numeric_means={material_id: float(mean) for material_id, mean in zip(numeric_ids, means, strict=True)},
                       **arrays)


#: `RoadNetwork`の欄のうち、配列でないもの。
_NOT_ARRAYS = frozenset({"revision", "numeric_ids", "categorical_ids", "categorical_vocab", "numeric_means"})


def _order_by_place(columns: NetworkColumns, ordered: NetworkColumns) -> None:
    """`columns`の区間の行（道・区間の番号順）を、道ごとにまとめたまま道の外接矩形の入る場所の升目（`domain/place_cells.py`）の
    順に並べ替えて`ordered`へ写し、升目ごとの行の範囲と区間の鍵の昇順の索引を書く。区間の行ごとの点（`EDGE_POINT_RUNS`）は
    道ごとのかたまりのまま並べ直す。ほかの列（頂点・道1本の値・規制）は行の意味が変わらないので、そのまま写す。"""
    way = columns["edge_way_id"]
    way_first = np.flatnonzero(run_starts(np.asarray(way)))
    old_batches = _way_batches(way)
    # 道ごとの外接矩形と、点の並びごとの道の点のかたまり（点を持つ行の点の最小の始まりから最大の終わりまで）。
    per_way: dict[str, list[np.ndarray]] = {}
    for a, b in itertools.pairwise(old_batches):
        firsts = way_first[(way_first >= a) & (way_first < b)] - a
        for name, reduce in (("edge_min_lon_e7", np.minimum), ("edge_min_lat_e7", np.minimum),
                             ("edge_max_lon_e7", np.maximum), ("edge_max_lat_e7", np.maximum)):
            per_way.setdefault(name, []).append(reduce.reduceat(np.asarray(columns[name][a:b]), firsts))
        for start_name, count_name, _ in EDGE_POINT_RUNS:
            start = np.asarray(columns[start_name][a:b], dtype=np.int64)
            has = np.asarray(columns[count_name][a:b]) > 0
            per_way.setdefault(start_name, []).append(
                np.minimum.reduceat(np.where(has, start, np.iinfo(np.int64).max), firsts))
            per_way.setdefault(count_name, []).append(
                np.maximum.reduceat(np.where(has, start + columns[count_name][a:b], 0), firsts))
    whole = {name: np.concatenate(parts) if parts else np.zeros(0, dtype=np.int64) for name, parts in per_way.items()}
    cell, rank = (cells_of(*(whole[name] for name in ("edge_min_lon_e7", "edge_min_lat_e7", "edge_max_lon_e7",
                                                      "edge_max_lat_e7")))
                  if len(way_first) else (np.zeros(0, dtype=np.int64),) * 2)
    order = np.argsort(rank, kind="stable")
    cell, old_start = cell[order], way_first[order]
    rows = np.diff(np.r_[way_first, len(way)]).astype(np.int64)[order]
    ends = np.cumsum(rows)
    new_start = ends - rows

    cell_first = np.flatnonzero(run_starts(cell))
    by_key = np.argsort(cell[cell_first], kind="stable")
    indexes = {name: np.asarray(values, dtype=np.int64)[by_key] for name, values in (
        ("place_cell_key", cell[cell_first]), ("place_cell_start", new_start[cell_first]),
        ("place_cell_count", np.add.reduceat(rows, cell_first) if len(rows) else rows))}

    runs = []
    for start_name, count_name, point_names in EDGE_POINT_RUNS:
        low = whole.get(start_name, np.zeros(0, dtype=np.int64))[order]
        length = np.maximum(whole.get(count_name, np.zeros(0, dtype=np.int64))[order] - low, 0)
        out = {name: ordered.fixed(name, (int(length.sum()), *columns[name].shape[1:]), columns[name].dtype)
               for name in point_names}
        runs.append((start_name, count_name, low, length, np.cumsum(length) - length, out))
    edge_fields = [f.name for f in fields(RoadNetwork) if f.name not in _NOT_ARRAYS and is_edge_row_field(f.name)]
    targets = {name: ordered.fixed(name, columns[name].shape, columns[name].dtype) for name in edge_fields}

    for a, b in itertools.pairwise(_way_batches_of(ends)):
        taken = range_positions(old_start[a:b], rows[a:b])
        target = slice(int(new_start[a]), int(ends[b - 1]))
        owner = np.repeat(np.arange(a, b), rows[a:b])
        for name in edge_fields:
            targets[name][target] = columns[name][taken]
        for start_name, count_name, low, length, placed, out in runs:
            # 点を持たない行の始まりは、どの点も指さないので道のかたまりの始まりに置く。
            targets[start_name][target] = np.where(
                np.asarray(columns[count_name][taken]) > 0,
                np.asarray(columns[start_name][taken], dtype=np.int64) - low[owner] + placed[owner], placed[owner])
            points = range_positions(np.where(length[a:b] > 0, low[a:b], 0), length[a:b])
            for name, array in out.items():
                array[int(placed[a]):int(placed[a]) + len(points)] = columns[name][points]
        ordered.settle()

    first = np.flatnonzero(_first_of_edge(ordered["edge_way_id"], ordered["edge_segment"]))
    keys = edge_key(ordered["edge_way_id"][first], ordered["edge_segment"][first])
    by_edge = np.argsort(keys, kind="stable")
    indexes |= {"sorted_edge_key": keys[by_edge], "sorted_edge_row": first[by_edge].astype(np.int64)}
    for name, values in indexes.items():
        put(ordered, name, values)
    ordered.settle()

    written = {*targets, *(name for *_, out in runs for name in out), *indexes}
    for name in (f.name for f in fields(RoadNetwork)):
        if name in _NOT_ARRAYS or name in written:
            continue
        source = columns[name]
        array = ordered.fixed(name, source.shape, source.dtype)
        for begin in range(0, len(source), _BATCH_ROWS):
            array[begin:begin + _BATCH_ROWS] = source[begin:begin + _BATCH_ROWS]
            ordered.settle()


def _way_batches_of(ends: np.ndarray) -> np.ndarray:
    """道ごとの行の終わり`ends`（累積）を、行の数が束の目安ほどになる道の境目で区切った、道の位置（先頭の0と道の数を含む）。"""
    if not len(ends):
        return np.zeros(1, dtype=np.int64)
    marks = np.searchsorted(ends, np.arange(_BATCH_ROWS, int(ends[-1]), _BATCH_ROWS), side="left") + 1
    return np.unique(np.r_[0, marks, len(ends)]).astype(np.int64)


def _way_batches(way: np.ndarray) -> np.ndarray:
    """束の境目の行（先頭の0と終わりの行数を含む）。境目は道の最初の行に揃え、1本の道を2つの束に分けない。"""
    candidates = np.searchsorted(way, np.asarray(way[np.arange(0, len(way), _BATCH_ROWS)]), "left")
    return np.unique(np.r_[candidates, len(way)]).astype(np.int64) if len(way) else np.zeros(1, dtype=np.int64)


def _point_ends(start: np.ndarray, batches: np.ndarray, total: int) -> np.ndarray:
    """束ごとの、点の並び（全長`total`）の中の終わりの位置。点は区間の順に並ぶので、次の束の最初の行の始まりで終わる。"""
    return np.r_[np.asarray(start[batches[1:-1]]), total][:len(batches) - 1]


def _first_of_edge(way: np.ndarray, segment: np.ndarray) -> np.ndarray:
    return run_starts(np.asarray(way)) | run_starts(np.asarray(segment))


def filled_bearings(bearing_deg: np.ndarray, node_lat: np.ndarray, node_lon: np.ndarray, edge_from: np.ndarray,
                    edge_to: np.ndarray) -> np.ndarray:
    """区間の端のそばの向き。形から決まらない（NaNの）区間は、始点の頂点から終点の頂点を見た向きで埋める。倍精度の配列を
    渡すと、写さずにその中で埋める。"""
    bearing = np.asarray(bearing_deg, dtype=np.float64)
    missing = np.flatnonzero(np.isnan(bearing))
    tail, head = edge_from[missing], edge_to[missing]
    bearing[missing] = bearings_between(node_lat[tail], node_lon[tail], node_lat[head], node_lon[head])
    return bearing


def node_max_ranks(node_count: int, edge_from: np.ndarray, edge_to: np.ndarray, edge_rank: np.ndarray) -> np.ndarray:
    """頂点ごとの、そこへ入る区間と出る区間の一番高い階級（区間の無い頂点は0）。一方通行の道が出ていくだけの頂点も、その道の
    階級を持つ。"""
    rank = np.zeros(node_count, dtype=np.asarray(edge_rank).dtype)
    np.maximum.at(rank, edge_from, edge_rank)
    np.maximum.at(rank, edge_to, edge_rank)
    return rank


def per_km(amount: np.ndarray, distance_m: np.ndarray) -> np.ndarray:
    """区間の量`amount`の、区間の長さ1kmあたり。"""
    return amount / (np.asarray(distance_m, dtype=np.float64) / 1000.0)


def along_way(material_id: str, values: np.ndarray, forward: np.ndarray, elevation_loss_m: np.ndarray,
              distance_m: np.ndarray) -> np.ndarray:
    """有向の行ごとの数値の材料`material_id`の値`values`（行の向きに走った値）を、道の向き（形の始点から終点）に走った値にする。
    向きで値の変わる材料は、断面から決まる2つだけ: 逆向きの行は、勾配の符号を返し、登りの量はその行の下りの量
    （`elevation_loss_m`。道の向きに走ったときの登り）を1kmあたりにしたものにする。"""
    if material_id == GRADIENT_PERCENT:
        return np.where(forward, values, -values)
    if material_id == ELEVATION_GAIN_PER_KM:
        return np.where(forward, values, per_km(elevation_loss_m, distance_m))
    return values


def _way_values(edge_way_id: np.ndarray, first_of_edge: np.ndarray, edge_forward: np.ndarray, distance_m: np.ndarray,
                numeric_ids: tuple[str, ...], numeric_values: np.ndarray, elevation_loss_m: np.ndarray,
                categorical_codes: np.ndarray) -> dict[str, Any]:
    """道1本の値の欄（`RoadNetwork`の`way_*`。道の番号の昇順）。区間ごとに一番若い行の、道の向きに走った値を集める。"""
    edges = np.flatnonzero(first_of_edge)
    owner_first = run_starts(edge_way_id[edges])
    owner = np.cumsum(owner_first) - 1
    count = int(owner_first.sum())
    length = distance_m[edges]
    numeric = np.full((count, numeric_values.shape[1]), np.nan, dtype=EDGE_VALUE_DTYPE)
    for column, material_id in enumerate(numeric_ids):
        values = along_way(material_id, numeric_values[edges, column], edge_forward[edges], elevation_loss_m[edges], length)
        known = ~np.isnan(values)
        weight = np.bincount(owner[known], weights=length[known], minlength=count)
        if (spec := MATERIAL_CATALOG.get(material_id)) is not None and spec.dtype == "boolean":
            # 1.0の区間の長さの和が0.0の区間の長さの和より長ければ1.0（同じなら小さい値の0.0）。
            true_length = np.bincount(owner[known], weights=length[known] * (values[known] == 1.0), minlength=count)
            gathered = (2 * true_length > weight).astype(np.float64)
        else:
            # 重みの無い（空の）bincount は整数で返るので、浮動小数にしてから割る。
            gathered = np.bincount(owner[known], weights=values[known] * length[known], minlength=count).astype(np.float64)
            np.divide(gathered, weight, out=gathered, where=weight > 0)
        numeric[:, column] = np.where(weight > 0, gathered, np.nan)
    codes = np.zeros((count, np.shape(categorical_codes)[1]), dtype=np.int16)
    for column in range(codes.shape[1]):
        values = np.asarray(categorical_codes[edges, column], dtype=np.int64)
        known = values != 0
        # 道と値の組ごとの長さの和を、道ごとに長い順に並べ、道ごとの先頭（一番長い値）を採る。
        pairs, inverse = np.unique(owner[known] * 2**16 + values[known], return_inverse=True)
        sums = np.bincount(inverse, weights=length[known])
        longest = np.lexsort((-sums, pairs // 2**16))
        longest = longest[run_starts(pairs[longest] // 2**16)]
        codes[pairs[longest] // 2**16, column] = pairs[longest] % 2**16
    return {"way_osm_id": np.asarray(edge_way_id[edges][owner_first], dtype=np.int64), "way_numeric_values": numeric,
            "way_categorical_codes": codes}

def _way_bearings(node_lat: np.ndarray, node_lon: np.ndarray, way: np.ndarray, forward: np.ndarray,
                  edge_from: np.ndarray, edge_to: np.ndarray) -> np.ndarray:
    """区間の行ごとの、その道の順方向の始点（一番若い区間の始まり）から終点（一番後の区間の終わり）を見た方位。"""
    first_of_way = run_starts(way)
    first = np.flatnonzero(first_of_way)
    last = np.r_[first[1:], len(way)][:len(first)] - 1
    tail = np.where(forward[first], edge_from[first], edge_to[first])
    head = np.where(forward[last], edge_to[last], edge_from[last])
    return bearings_between(node_lat[tail], node_lon[tail], node_lat[head], node_lon[head])[np.cumsum(first_of_way) - 1]

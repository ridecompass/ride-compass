"""取込範囲全体の道路網（`domain/road_network.py: RoadNetwork`）を、DBの事実から組む（組み方は`domain/road_network_build.py`）。

このファイルの全文は配列の形の署名（`infrastructure/road_network_store.py: NETWORK_SHAPE`）に入るので、配列の中身を決めない
コード（置き場の読み書き・掃除）を置かない。
"""

import ctypes
import logging
import sys
import time
from collections.abc import Mapping
from typing import Any

import numpy as np
import shapely

from app.domain.attributes import EDGE_ROW_ARRAY_FIELDS, CategoricalColumn, EdgeMaterialArrays
from app.domain.hard_filters import directed_filtered
from app.domain.material_catalog import MATERIAL_CATALOG, ONEWAY
from app.domain.road_network import RoadNetwork, positions_in
from app.domain.geo import to_coordinate_units
from app.domain.road_network_build import (
    NetworkColumns,
    build_road_network,
    end_stop_counts,
    one_way_rows,
    per_km,
    put,
    regulation_arrays,
)
from app.domain.search_graph import EDGE_VALUE_DTYPE, run_starts
from app.domain.traffic import highway_rank, poi_density_material_id, travel_allowed
from app.domain.traffic_regulation import REGULATION_VOCABS
from app.domain.tuning import MAX_PLAUSIBLE_GRADE_ID, STEEPEST_MIN_INTERVAL_ID
from app.infrastructure.container_memory import memory_note
from app.infrastructure.road_graph_repository import RoadGraphRepository

logger = logging.getLogger("ridecompass.road_network")

# 行を流す単位と、材料を1回で引く区間の数。材料は区間ごとに列の値を作るため、1回ぶんの
# 一時的なメモリがこの数に比例する。
_STREAM_CHUNK = 200_000
_MATERIAL_BATCH = 200_000


async def build(repository: RoadGraphRepository, revision: int, columns: NetworkColumns, ordered: NetworkColumns
                ) -> RoadNetwork:
    """DBから道路網全体の事実を読んで`columns`へ書き、場所の順に並べ替えて`ordered`へ写した`revision`の世代の`RoadNetwork`を
    組む（`domain/road_network_build.py`）。
    較正値は、読む表を作り直したときに使った値で読む。"""
    started = time.monotonic()
    _return_large_buffers_at_once()
    await _read_nodes(repository, columns)
    tuning = await repository.get_network_tuning()
    dropped_without_endpoint = await _read_directed_edges(repository, columns, tuning)
    _release_freed_memory()
    topology_s = time.monotonic() - started
    way, segment, forward = columns["edge_way_id"], columns["edge_segment"], columns["edge_forward"]
    logger.info(
        "道路網のつながりを読みました ノード=%d 有向の区間=%d 端点のノードが無く落とした有向の区間=%d %.0f秒 %s",
        len(columns["node_osm_id"]), len(way), dropped_without_endpoint, topology_s, memory_note(),
    )

    materials = MaterialColumns(columns, len(way))
    for start in range(0, len(way), _MATERIAL_BATCH):
        stop = start + _MATERIAL_BATCH
        materials.add(await repository.get_edge_material_arrays(
            way[start:stop].tolist(), segment[start:stop].tolist(), forward[start:stop].tolist()))
        columns.settle()
        logger.info("材料 %d/%d", materials.filled, len(way))
    await _read_profiles(repository, columns)
    _release_freed_memory()
    read_s = time.monotonic() - started
    logger.info("道路網の材料を読みました 有向の区間=%d %.0f秒 %s", len(way), read_s - topology_s, memory_note())

    regulations = await repository.get_network_regulations()
    regulation_fields, regulation_codes = regulation_arrays(np.asarray(way), np.asarray(segment), np.asarray(forward), regulations)
    for name, values in regulation_fields.items():
        put(columns, name, values)
    ids = materials.result()
    vocab = list(ids["categorical_vocab"])
    for kind, codes in regulation_codes.items():
        column = ids["categorical_ids"].index(kind.value)
        columns["categorical_codes"][:, column] = codes
        vocab[column] = REGULATION_VOCABS[kind]
    # 時刻で変わらない向きの通行禁止が片向きだけを塞ぐ区間は、地図の一方通行の材料でも一方通行にする（物理の向きに法規を重ねる）。
    blocked = directed_filtered({kind.value: CategoricalColumn(codes, REGULATION_VOCABS[kind])
                                 for kind, codes in regulation_codes.items()}, len(way))
    columns["numeric_values"][one_way_rows(np.asarray(way), np.asarray(segment), blocked), ids["numeric_ids"].index(ONEWAY)] = 1
    for stop_kind, count in end_stop_counts(np.asarray(way), np.asarray(segment), np.asarray(forward), regulations).items():
        columns["numeric_values"][:, ids["numeric_ids"].index(poi_density_material_id(stop_kind))] = per_km(count, columns["distance_m"])
    network = build_road_network(columns, ordered, revision=revision, numeric_ids=ids["numeric_ids"],
                                 categorical_ids=ids["categorical_ids"], categorical_vocab=tuple(vocab),
                                 max_grade=tuning[MAX_PLAUSIBLE_GRADE_ID] / 100.0,
                                 steepest_min_interval_m=tuning[STEEPEST_MIN_INTERVAL_ID])
    logger.info("道路網の配列を組みました %.0f秒 %s", time.monotonic() - started - read_s, memory_note())
    return network


def _release_freed_memory() -> None:
    """読み終えたDBの行の分を、OSへ返す。glibcのmallocは、捨てた小さな割り当ての分を返さずに抱え、上限付きのコンテナでは
    それも上限に数えられる。"""
    if sys.platform == "linux":
        ctypes.CDLL("libc.so.6").malloc_trim(0)


def _return_large_buffers_at_once() -> None:
    """このプロセスの以後の、境目より大きい割り当てをヒープの外に置かせ、捨てたらすぐOSへ返させる。glibcは既定では、大きな割り当てを
    捨てるたびに境目を引き上げるので、組む途中の数十MBの一時の配列がヒープに溜まって返されず、上限付きのコンテナではそれも上限に
    数えられる。境目を明示して置くと、引き上げが止まる。"""
    if sys.platform == "linux":
        ctypes.CDLL("libc.so.6").mallopt(-3, 128 * 1024)  # M_MMAP_THRESHOLDを、glibcの既定の初めの値に置く


#: `RoadNetwork`の欄 → (ノードの行の列, 型)。
_NODE_COLUMNS = {
    "node_osm_id": ("osm_node_id", np.int64), "node_lat_e7": ("latitude", np.float64),
    "node_lon_e7": ("longitude", np.float64), "node_signal_place": ("signal_place", np.int32),
    "node_branch_count": ("branch_count", np.int16),
}
_NODE_COORDINATES = ("node_lat_e7", "node_lon_e7")
#: 有向の区間の欄 → 型。
_EDGE_DTYPES = {"edge_way_id": np.int64, "edge_segment": np.int32, "edge_forward": np.bool_, "edge_from": np.int32,
                "edge_to": np.int32, "edge_rank": np.int8, "edge_start_bearing_deg": np.float32,
                "edge_end_bearing_deg": np.float32, "edge_shape_start": np.int64, "edge_shape_points": np.int32,
                "shape_lon_e7": np.int32, "shape_lat_e7": np.int32}
_BEARING_COLUMNS = ("start_bearing_deg", "end_bearing_deg", "reverse_start_bearing_deg", "reverse_end_bearing_deg")


async def _read_nodes(repository: RoadGraphRepository, columns: NetworkColumns) -> None:
    out = {name: columns.growing(name, np.int32 if name in _NODE_COORDINATES else dtype)
           for name, (_, dtype) in _NODE_COLUMNS.items()}
    async for rows in repository.stream_network_nodes(_STREAM_CHUNK):
        for name, (column, dtype) in _NODE_COLUMNS.items():
            values = np.fromiter((getattr(r, column) for r in rows), dtype=dtype, count=len(rows))
            out[name].append(to_coordinate_units(values) if name in _NODE_COORDINATES else values)
    for growing in out.values():
        growing.close()


async def _read_directed_edges(
    repository: RoadGraphRepository, columns: NetworkColumns, tuning: Mapping[str, float]
) -> int:
    """区間を有向の行へ広げ、有向の区間の欄と区間の形（`shape_lon_e7`・`shape_lat_e7`）を`columns`へ書き、端点のノードが無く
    落とした有向の行の数を返す。一方通行は走れる向きだけを持つ（道の値の行は、区間が持つ外部キーが保証する）。形は有向の行が
    残った区間の分だけ、区間の順に隙間なく並べる。"""
    node_osm_id = columns["node_osm_id"]
    dropped_without_endpoint = 0
    shape_count = 0
    out = {name: columns.growing(name, dtype) for name, dtype in _EDGE_DTYPES.items()}
    async for rows in repository.stream_network_edges(_STREAM_CHUNK, tuning):
        n = len(rows)
        way = np.fromiter((r.osm_way_id for r in rows), dtype=np.int64, count=n)
        segment = np.fromiter((r.segment_index for r in rows), dtype=np.int32, count=n)
        from_osm = np.fromiter((r.from_node_id for r in rows), dtype=np.int64, count=n)
        to_osm = np.fromiter((r.to_node_id for r in rows), dtype=np.int64, count=n)
        rank = np.fromiter((highway_rank(r.highway) for r in rows), dtype=np.int8, count=n)
        # 方位は2点が同じならNULLで、NaNとして読む。
        bearings = {name: np.fromiter((np.nan if (v := getattr(r, name)) is None else v for r in rows),
                                      dtype=np.float64, count=n)
                    for name in _BEARING_COLUMNS}

        # 区間ごとに順方向・逆方向の2行を並べ、走れない向きを落とす。
        keep = np.fromiter((ok for r in rows for ok in travel_allowed(r.direction)), dtype=bool, count=2 * n)
        is_forward = np.tile([True, False], n)[keep]
        source = np.repeat(np.arange(n), 2)[keep]
        tail = np.where(is_forward, from_osm[source], to_osm[source])
        head = np.where(is_forward, to_osm[source], from_osm[source])
        tail_row, head_row = positions_in(node_osm_id, tail), positions_in(node_osm_id, head)
        found = (tail_row >= 0) & (head_row >= 0)
        dropped_without_endpoint += int((~found).sum())
        source, is_forward = source[found], is_forward[found]

        coordinates, owner = shapely.get_coordinates(shapely.from_wkb([bytes(r.wkb) for r in rows]), return_index=True)
        used = np.zeros(n, dtype=bool)
        used[source] = True
        kept_points = used[owner]
        points = np.bincount(owner[kept_points], minlength=n).astype(np.int32)
        starts = shape_count + np.cumsum(points, dtype=np.int64) - points
        shape_count += int(points.sum())

        out["edge_way_id"].append(way[source])
        out["edge_segment"].append(segment[source])
        out["edge_forward"].append(is_forward)
        out["edge_from"].append(tail_row[found])
        out["edge_to"].append(head_row[found])
        out["edge_rank"].append(rank[source])
        for end in ("start", "end"):
            out[f"edge_{end}_bearing_deg"].append(np.where(
                is_forward, bearings[f"{end}_bearing_deg"][source], bearings[f"reverse_{end}_bearing_deg"][source]))
        out["edge_shape_start"].append(starts[source])
        out["edge_shape_points"].append(points[source])
        out["shape_lon_e7"].append(to_coordinate_units(coordinates[kept_points, 0]))
        out["shape_lat_e7"].append(to_coordinate_units(coordinates[kept_points, 1]))
    for column in out.values():
        column.close()
    return dropped_without_endpoint


async def _read_profiles(repository: RoadGraphRepository, columns: NetworkColumns) -> None:
    """区間の断面の点（`RoadNetwork`の`edge_profile_*`・`profile_*`の欄）を、区間の束ごとに引いて書く。点は区間ごとに1回だけ
    持ち、同じ区間の両向きの行（有向の行は区間ごとに隣り合って並ぶ）は同じ点を指す。"""
    way, segment = np.asarray(columns["edge_way_id"]), np.asarray(columns["edge_segment"])
    first = run_starts(way) | run_starts(segment)
    unique_rows = np.r_[np.flatnonzero(first), len(way)]
    row_start = columns.fixed("edge_profile_start", (len(way),), np.int64)
    row_points = columns.fixed("edge_profile_points", (len(way),), np.int32)
    elevation_out = columns.growing("profile_elevation_m", np.float32)
    position_out = columns.growing("profile_position", np.float32)
    written = 0
    for begin in range(0, len(unique_rows) - 1, _MATERIAL_BATCH):
        edge_rows = unique_rows[begin:begin + _MATERIAL_BATCH + 1]
        points, elevation, position = await repository.get_edge_elevation_profiles(
            way[edge_rows[:-1]].tolist(), segment[edge_rows[:-1]].tolist())
        rows = slice(edge_rows[0], edge_rows[-1])
        owner = np.cumsum(first[rows]) - 1  # 束の行 → 束の中の区間の番号
        starts = written + np.cumsum(points, dtype=np.int64) - points
        row_start[rows], row_points[rows] = starts[owner], points[owner]
        elevation_out.append(elevation)
        position_out.append(position)
        written += len(elevation)
        columns.settle()
    elevation_out.close()
    position_out.close()


#: 材料の束の欄（`EdgeMaterialArrays`の区間の行の欄）→ 道路網の列の名前と、座標の単位へ直すか。
_MATERIAL_COLUMNS = {"numeric_values": ("numeric_values", False), "distance_m": ("distance_m", False),
                     "bearing_deg": ("bearing_deg", False), "mid_lat": ("mid_lat_e7", True),
                     "mid_lon": ("mid_lon_e7", True)}


class MaterialColumns:
    """区間の束ごとに引いた材料を、道路網の列（`columns`）へ引いた順に書く。

    分類の材料は束ごとに語彙が違うので、道路網全体の語彙の番号へ付け替える。材料の値式は区間の量を返すので、1kmあたりに
    する材料（`MaterialSpec.per_km`）はここで区間の長さで割る（割り算は`domain/road_network_build.py: per_km`の1か所）。
    """

    def __init__(self, columns: NetworkColumns, edge_count: int):
        self._columns = columns
        self._edge_count = edge_count
        self._filled = 0
        self._arrays: dict[str, np.ndarray] = {}
        self._vocab: list[dict[str | None, int]] = []
        self._ids: dict[str, tuple[str, ...]] = {}

    @property
    def filled(self) -> int:
        """書いた行の数。"""
        return self._filled

    def add(self, materials: EdgeMaterialArrays) -> None:
        """次の束を、前の束の続きの行へ書く。"""
        if not self._arrays:
            self._ids = {"numeric_ids": materials.numeric_ids, "categorical_ids": materials.categorical_ids}
            self._vocab = [{None: 0} for _ in materials.categorical_ids]
            self._arrays["categorical_codes"] = self._columns.fixed(
                "categorical_codes", (self._edge_count, len(materials.categorical_ids)), np.int16)
            for field_name in EDGE_ROW_ARRAY_FIELDS:
                name, coordinate = _MATERIAL_COLUMNS[field_name]
                value = getattr(materials, field_name)
                dtype = np.int32 if coordinate else EDGE_VALUE_DTYPE if value.ndim == 2 else np.float32
                self._arrays[name] = self._columns.fixed(name, (self._edge_count, *value.shape[1:]), dtype)
        start, stop = self._filled, self._filled + len(materials.distance_m)
        values = np.array(materials.numeric_values, dtype=np.float64)
        for column, material_id in enumerate(materials.numeric_ids):
            if MATERIAL_CATALOG[material_id].per_km:
                values[:, column] = per_km(values[:, column], materials.distance_m)
        for field_name in EDGE_ROW_ARRAY_FIELDS:
            name, coordinate = _MATERIAL_COLUMNS[field_name]
            value = values if field_name == "numeric_values" else getattr(materials, field_name)
            self._arrays[name][start:stop] = to_coordinate_units(value) if coordinate else value
        for column, categorical in enumerate(materials.categorical_columns):
            codes = self._vocab[column]
            to_network_code = np.array([codes.setdefault(v, len(codes)) for v in categorical.vocab], dtype=np.int16)
            self._arrays["categorical_codes"][start:stop, column] = to_network_code[categorical.codes]
        self._filled = stop

    def result(self) -> dict[str, Any]:
        """材料の列の並びと語彙。"""
        return {
            **self._ids,
            "categorical_vocab": tuple(tuple(sorted(codes, key=codes.__getitem__)) for codes in self._vocab),
        }

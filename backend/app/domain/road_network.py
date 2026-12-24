"""取込範囲全体の道路網を、有向の区間とノードの**番号**で引ける列の配列として持つ。

生成のたびに範囲を切り出して使う（`RoadGraphEngine`）。区間ごとのオブジェクトも、区間の
文字列の鍵を引く辞書も持たない——範囲ごとに作るとメモリが範囲の数だけ積み上がり、1回の
生成でもコンテナの上限に届くため。区間の文字列の鍵は、API・経路の境目で番号から作る。

行の並び:
- ノードは`osm_node_id`の昇順。区間の両端はこの行番号で持つ。
- 有向の区間は道ごとにまとめて、道を地図の場所の順（`domain/place_cells.py`）に並べる。道の中は区間番号の昇順、同じ区間では
  順方向が先。一方通行は走れる向きの行だけを持つ。材料の列もこの行順。区間を`(osm_way_id, segment_index)`で引く所は、鍵の
  昇順の索引（`key_row_ranges`）を通す。

分類の材料は文字列のまま持たず、列ごとの語彙への番号で持つ（番号0は値なし）。
"""

from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
import logging
import threading
from dataclasses import dataclass, fields
from functools import cached_property

import numpy as np
from numba import njit
from numpy.typing import NDArray

from app.domain.attributes import (
    CategoricalColumn,
    EdgeMaterialColumns,
    ElevationAttribute,
    MaterialColumn,
)
from app.domain.elevation_profile import ProfileSpans
from app.domain.graph import LeanEdge, edge_id_of, node_key
from app.domain.geo import (
    COORDINATE_DECIMALS,
    COORDINATE_UNITS_PER_DEGREE,
    KM_PER_DEGREE_LATITUDE,
    LatLon,
    LatLonPoint,
    haversine_distance_km_pairs,
    km_per_degree_longitude,
    to_degrees,
)
from app.domain.material_catalog import GRADIENT_PERCENT
from app.domain.msm import MsmGrid
from app.domain.place_cells import covering_cell_ranges
from app.domain.region import BoundingBox, SearchDisc, bbox_covering_points
from app.domain.route import ROAD_BEARING_DEG_DECIMALS, RegulationNote
from app.domain.road_classes import RoadClassDefinitions, class_columns, layer_columns
from app.domain.search_materials import ColumnsOrEmpty
from app.domain.search_graph import EdgeValues, range_positions, run_starts
from app.domain.stopwatch import elapsed_ms, start_timer
from app.domain.regulation_notes import regulation_note
from app.domain.traffic_regulation import REGULATION_KINDS, REGULATION_SPECS, RegulationKind, RegulationPlace, RegulationSlot
from app.domain.tuning import RIDER_HEIGHT_ID, ROUGHNESS_CAP_ID, Tuning
from app.domain.wind_height import ROUGHNESS_LENGTH_M, WindHeights, height_factors

#: 風の高さの倍率（`RoadNetwork.wind_height_factors`）を求める計算を1本に並べる。全区間の計算は重く、道路網を入れ替えた直後に
#: 同時に来た要求（地図のタイル・生成）が、同じ計算を並べて走らせないようにする。
_WIND_HEIGHTS_LOCK = threading.Lock()

logger = logging.getLogger("ridecompass.graph")

#: 行数が区間でも頂点でもなく、点（形・断面の点・点の間）の数の欄の頭。
_POINT_PREFIXES = ("profile_", "shape_", "span_", "regulation_")
#: 行が有向の区間でない欄の名前の頭（`_POINT_PREFIXES`のほか）と、その行数を決める欄。同じ頭の欄は行数が揃う。
_OTHER_ROWS = (("node_", "node_osm_id"), ("place_", "place_cell_key"), ("sorted_", "sorted_edge_key"),
               ("reference_", "reference_hit_key"))

#: 両向きに効く当たり（規制の当たりの効く向きの欄。1なら道の形の向き、0ならその逆）。
HIT_BOTH_WAYS = -1

#: 区間の行ごとの点の並び: (始まりの位置の欄, 点の数の欄, 点の欄)。点は区間の行の順に並び、両向きの行が同じ点を指すことがある。
EDGE_POINT_RUNS = (("edge_profile_start", "edge_profile_points", ("profile_elevation_m", "profile_position")),
                   ("edge_shape_start", "edge_shape_points", ("shape_lon_e7", "shape_lat_e7")),
                   ("edge_span_start", "edge_span_count", ("span_length_m", "span_grade", "span_carries")),
                   ("edge_regulation_start", "edge_regulation_count", ("regulation_index",)))


def is_edge_row_field(name: str) -> bool:
    """`RoadNetwork`の配列の欄`name`の行が、有向の区間か。"""
    return not name.startswith((*(prefix for prefix, _ in _OTHER_ROWS), *_POINT_PREFIXES))


@dataclass(frozen=True, eq=False)
class RoadNetwork:
    """`revision`は作った時点の派生データの世代（`derived_data_meta.revision`）。

    区間の長さ（`distance_m`）は全行が0より大きく、断面の点の位置（`profile_position`）は標高の点と同じ数だけある（DBの表
    `road_edges`・`edge_elevation`の制約が保証する）。読む側は長さ0・位置の欠けを扱わない。
    """

    revision: int

    node_osm_id: np.ndarray  # int64, 昇順
    # 座標（`_e7`の欄）は座標の単位（`domain/geo.py: COORDINATE_UNITS_PER_DEGREE`）の int32。読む所は、要る行だけを
    # 度へ直す（`domain/geo.py: to_degrees`）。
    node_lat_e7: NDArray[np.int32]
    node_lon_e7: NDArray[np.int32]
    # 頂点が入る信号の交差点の番号（`signal_place_nodes.place_id`。入らなければ-1）。番号が同じ頂点は同じ交差点。
    node_signal_place: np.ndarray  # int32
    # そこに集まる区間の一番高い階級（`edge_rank`の最大。道路網全体で数える）。
    node_max_rank: np.ndarray  # int8
    # そこに集まる道の本数（`road_nodes.branch_count`）。3本以上なら分かれ道。
    node_branch_count: np.ndarray  # int16

    edge_way_id: np.ndarray  # int64
    edge_segment: np.ndarray  # int32
    edge_forward: np.ndarray  # bool
    edge_from: np.ndarray  # int32（ノードの行）
    edge_to: np.ndarray  # int32
    # 道路の種別の階級（`domain/traffic.py: highway_rank`）。
    edge_rank: np.ndarray  # int8
    # 区間の形の外接矩形。範囲の切り出しに使う。
    edge_min_lon_e7: NDArray[np.int32]
    edge_min_lat_e7: NDArray[np.int32]
    edge_max_lon_e7: NDArray[np.int32]
    edge_max_lat_e7: NDArray[np.int32]
    # 点を出てすぐの向きと、点へ入る直前の向き（度）。交差点での曲がりを測る。形から決まらない区間は両端の頂点から求めてある。
    edge_start_bearing_deg: NDArray[np.float32]
    edge_end_bearing_deg: NDArray[np.float32]
    # 区間の形（経度・緯度）。区間の行ごとに、全区間の点を道の順方向に並べてつないだ`shape_lon_e7`・`shape_lat_e7`の中の始まりの
    # 位置と点の数。両向きの行は同じ点を指し、逆向きの行は逆順に読む。
    edge_shape_start: np.ndarray  # int64
    edge_shape_points: np.ndarray  # int32
    shape_lon_e7: NDArray[np.int32]  # 行数は点の数
    shape_lat_e7: NDArray[np.int32]

    # 材料（`EdgeMaterialArrays`と同じ列。区間と同じ行順）。
    numeric_ids: tuple[str, ...]
    numeric_values: EdgeValues  # (区間, 列), NaN=欠損
    categorical_ids: tuple[str, ...]
    categorical_codes: np.ndarray  # (区間, 列) int16。0は値なし
    categorical_vocab: tuple[tuple[str | None, ...], ...]  # 列ごとの語彙。先頭は必ずNone
    # 数値の材料ごとの、取込範囲全体の距離で重みを付けた平均（値の無い区間を除く。値が1つも無ければNaN）。欠けた材料を埋める
    # （`MaterialFills`）。
    numeric_means: dict[str, float]
    # 長さ・向き・標高の値は単精度で持ち、足し合わせる読む所が倍精度へ直す。
    distance_m: NDArray[np.float32]
    bearing_deg: NDArray[np.float32]  # NaN=方位が決まらない
    mid_lat_e7: NDArray[np.int32]
    mid_lon_e7: NDArray[np.int32]
    # 断面から決まる区間の値（走る向きに見た値。`domain/elevation_profile.py: profile_summaries`）。
    start_elevation_m: NDArray[np.float32]  # NaN=標高が無い（獲得・損失も無い）
    end_elevation_m: NDArray[np.float32]  # NaN=標高が無い
    elevation_gain_m: NDArray[np.float32]  # NaN=欠損
    elevation_loss_m: NDArray[np.float32]
    steepest_gain_percent: NDArray[np.float32]  # NaN=欠損
    steepest_loss_percent: NDArray[np.float32]
    # 断面の点（`domain/elevation_profile.py`）。区間の行ごとに、全区間の点を順方向に並べてつないだ`profile_elevation_m`の中の
    # 始まりの位置と点の数（標高の無い区間は0）。両向きの行は同じ点を指し、逆向きの行（`edge_forward`が偽）は逆順に読む。
    edge_profile_start: np.ndarray  # int64
    edge_profile_points: np.ndarray  # int32
    profile_elevation_m: np.ndarray  # float32、行数は区間ではなく点の数
    profile_position: np.ndarray  # float32、点ごとの位置（区間の長さに対する割合）。行数は`profile_elevation_m`と同じ
    # 所要時間と体力を解く点の間（`domain/elevation_profile.py: ProfileSpans`）。区間の行ごとの始まりの位置と数と、標高の無い長さと
    # 気圧を出す標高。
    edge_span_start: np.ndarray  # int64
    edge_span_count: np.ndarray  # int32
    span_length_m: np.ndarray  # float32、行数は点の間の数
    span_grade: np.ndarray  # float32
    span_carries: np.ndarray  # bool、前の点の間から勢いを引き継ぐか
    unknown_elevation_m: NDArray[np.float32]
    mean_elevation_m: NDArray[np.float32]

    # 区間に当たった交通規制（`domain/traffic_regulation.py`）。区間の行ごとに、`regulation_index`の中の始まりの位置と規制の数。
    # 規制ごとに、`regulation_slot_values`（`domain/traffic_regulation.py: SLOT_FIELDS`の列）の中の始まりの位置と組の数。
    # 規制の種類ごとの材料の列（`domain/traffic_regulation.py: RegulationKind`）は時刻で変わらない組だけで決めた値で、時刻を決めて
    # 読む所はこの欄から決め直す。
    edge_regulation_start: np.ndarray  # int64
    edge_regulation_count: np.ndarray  # int16
    regulation_index: np.ndarray  # int32、行数は区間と規制の組の数
    regulation_slot_start: np.ndarray  # int64、行数は規制の数
    regulation_slot_count: np.ndarray  # int16、行数は規制の数
    regulation_slot_values: np.ndarray  # (組, 欄) int16
    regulation_kind: np.ndarray  # int8、行数は規制の数（`domain/traffic_regulation.py: REGULATION_KINDS`の番号）
    # 曲がる所に当たった交通規制。当たりごとに、入る区間の鍵（`edge_key`）と入る向き、出る区間の鍵、規制の番号。区間の行は、入る
    # 行の終わりのノードから出る、出る区間の行（`turn_hit_rows`）。
    regulation_turn_entry_key: NDArray[np.int64]
    regulation_turn_entry_forward: NDArray[np.bool_]
    regulation_turn_exit_key: NDArray[np.int64]
    regulation_turn_index: NDArray[np.int32]
    # 警察の台帳（JARTIC）の写しの規制のうち普通自転車も対象のもの（`domain/regulation_reference.py`）。ルートと所要時間は読まず、
    # 道と区間の事実の「規制」で参考として見せるだけ（`regulation_notes_along`）。当たりごとに、当たった区間の鍵（`edge_key`。曲がる所なら入る
    # 区間）の昇順と、効く向き（`HIT_BOTH_WAYS`か、1なら道の形の向き、0ならその逆）、出る区間の鍵（曲がる所でなければ-1）、
    # `reference_notes`の番号。
    reference_hit_key: NDArray[np.int64]
    reference_hit_forward: NDArray[np.int8]
    reference_hit_exit_key: NDArray[np.int64]
    reference_hit_note: NDArray[np.int32]
    # 規制1件の（種類の名前, 効く時の文, 当たる所）（`domain/regulation_notes.py: regulation_note`）。同じ組は1つにまとめてある。
    reference_notes: tuple[tuple[str, str, str], ...]

    # 場所の升目（`domain/place_cells.py`）ごとの区間の行の範囲。升目の鍵の昇順で、外接矩形の入る升目が同じ道の行は
    # `[place_cell_start, place_cell_start + place_cell_count)`に続いて並ぶ。
    place_cell_key: NDArray[np.int64]
    place_cell_start: NDArray[np.int64]
    place_cell_count: NDArray[np.int64]
    # 区間ごとの鍵（`edge_key`）の昇順と、その区間の一番若い行。
    sorted_edge_key: NDArray[np.int64]
    sorted_edge_row: NDArray[np.int64]

    def __post_init__(self) -> None:
        """行数と列数が揃い、区間の長さが0より大きいことを、組み立てた場所で確かめる。

        揃わないまま使うと、別の区間の材料・別のノードの座標を黙って読む。
        """
        node_count = len(self.node_osm_id)
        edge_count = len(self.edge_way_id)
        rows = {prefix: len(getattr(self, name)) for prefix, name in _OTHER_ROWS}
        wrong = {
            f.name: len(value)
            for f in fields(self)
            if isinstance(value := getattr(self, f.name), np.ndarray) and not f.name.startswith(_POINT_PREFIXES)
            and len(value) != rows.get(f.name[:f.name.find("_") + 1], edge_count)
        }
        for start, count, (points, *_) in (*EDGE_POINT_RUNS,
                                           ("regulation_slot_start", "regulation_slot_count", ("regulation_slot_values",))):
            first, number = getattr(self, start), getattr(self, count)
            if len(first) and int(np.max(first + number)) > len(getattr(self, points)):
                wrong[start] = len(getattr(self, points))
        for name, same_as in (("profile_position", "profile_elevation_m"), ("shape_lat_e7", "shape_lon_e7"),
                              ("span_grade", "span_length_m"), ("regulation_kind", "regulation_slot_count"),
                              *((name, "regulation_turn_index") for name in (
                                  "regulation_turn_entry_key", "regulation_turn_entry_forward", "regulation_turn_exit_key"))):
            if len(getattr(self, name)) != len(getattr(self, same_as)):
                wrong[name] = len(getattr(self, name))
        wrong_columns = {
            name: (matrix.shape[1], len(ids))
            for name, matrix, ids in (
                ("numeric_values", self.numeric_values, self.numeric_ids),
                ("categorical_codes", self.categorical_codes, self.categorical_ids),
            )
            if matrix.shape[1] != len(ids)
        }
        if len(self.categorical_vocab) != len(self.categorical_ids):
            wrong_columns["categorical_vocab"] = (len(self.categorical_vocab), len(self.categorical_ids))
        if wrong or wrong_columns:
            raise ValueError(
                f"道路網の配列の形が揃っていません ノード={node_count} 区間={edge_count} "
                f"行数={wrong} 列数={wrong_columns}"
            )
        if not np.all(self.distance_m > 0):
            raise ValueError(f"道路網の配列に長さが0より大きくない区間があります 行={np.flatnonzero(~(self.distance_m > 0))[:10].tolist()}")

    @property
    def edge_count(self) -> int:
        return len(self.edge_way_id)

    @property
    def elevation_spans(self) -> ProfileSpans:
        """全区間の、所要時間と体力を解く点の間。"""
        return ProfileSpans(self.edge_span_start, self.edge_span_count, self.span_length_m, self.span_grade,
                            self.span_carries, self.unknown_elevation_m, self.mean_elevation_m)

    @cached_property
    def edge_first_rows(self) -> np.ndarray:
        """区間ごとの一番若い行（区間の順）。区間の行は、ここから次の区間の一番若い行の前まで。道路網と同じ寿命で1回だけ求める。"""
        return np.flatnonzero(run_starts(self.edge_way_id) | run_starts(self.edge_segment))

    @cached_property
    def turn_hit_rows(self) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """曲がる所の当たりの（入る区間の行, 出る区間の行, 規制の番号）。入る行の昇順。入る行は入る区間の入る向きの行で、出る行は
        出る区間の行のうち入る行の終わりのノードから出る行（輪の道なら両端の行）。区間が配列に無い当たりは落とす。道路網と同じ寿命で
        1回だけ求める。"""
        if len(self.regulation_turn_index) == 0:
            empty = np.zeros(0, dtype=np.int64)
            return empty, empty, empty
        entry_hit, entry_row = key_rows(self, self.regulation_turn_entry_key)
        keep = np.asarray(self.edge_forward, dtype=bool)[entry_row] == np.asarray(self.regulation_turn_entry_forward)[entry_hit]
        entry_of_hit = np.full(len(self.regulation_turn_index), -1, dtype=np.int64)
        entry_of_hit[entry_hit[keep]] = entry_row[keep]
        exit_hit, exit_row = key_rows(self, self.regulation_turn_exit_key)
        entry_row = entry_of_hit[exit_hit]
        keep = (entry_row >= 0) & (np.asarray(self.edge_from)[exit_row] == np.asarray(self.edge_to)[np.maximum(entry_row, 0)])
        exit_hit, entry_row, exit_row = exit_hit[keep], entry_row[keep], exit_row[keep]
        order = np.argsort(entry_row, kind="stable")
        return entry_row[order], exit_row[order], np.asarray(self.regulation_turn_index, dtype=np.int64)[exit_hit[order]]

    @cached_property
    def landcover_filled(self) -> np.ndarray:
        """区間ごとの、土地被覆の割合のどれかが欠けていて、`wind_height_factors`が埋めた値で倍率を求めるか（区間の順の bool）。"""
        columns = [self.numeric_ids.index(field) for field in ROUGHNESS_LENGTH_M]
        return np.isnan(self.numeric_values[:, columns]).any(axis=1)

    def wind_height_factors(self, grid: MsmGrid, tuning: Tuning) -> np.ndarray:
        """全区間の、予報の10mの風を乗り手の高さへ直す倍率（`domain/wind_height.py: height_factors`）。土地被覆の割合の欠けは、
        ほかの数値の材料と同じく取込範囲全体の平均で埋める（`MaterialFills`）。格子の側の粗度が全区間から決まるので、格子ごとに
        1回だけ求め、最後の格子と較正値の分を道路網と同じ寿命で持つ。"""
        with _WIND_HEIGHTS_LOCK:
            # 凍った型なので、`cached_property`と同じくインスタンスの辞書へ直に持つ。
            cached = self.__dict__.get("_wind_heights")
            key = (grid, tuning.value(RIDER_HEIGHT_ID), tuning.value(ROUGHNESS_CAP_ID))
            if cached is None or cached[0] != key:
                fills = MaterialFills(numeric_means=self.numeric_means)
                percent = {field: fills.fill(field, self.numeric_values[:, self.numeric_ids.index(field)])
                           for field in ROUGHNESS_LENGTH_M}
                started = start_timer()
                cached = (key, height_factors(percent, self.distance_m, to_degrees(self.mid_lat_e7),
                                                to_degrees(self.mid_lon_e7), grid, tuning))
                logger.info("wind_height_factors edges=%d ms=%d", self.edge_count, elapsed_ms(started))
                self.__dict__["_wind_heights"] = cached
            return cached[1]


@dataclass(frozen=True, eq=False)
class RoadSlice:
    """範囲に掛かる区間だけを取り出したもの（1回の生成が使う単位）。

    区間は全体の行番号の昇順で持ち、探索の材料の表の行もこの順に揃える。ノードは使うものだけを
    全体の行番号の昇順に並べ直し、その位置（切り出しの中のノード番号）で区間の両端を持つ。
    """

    network: RoadNetwork
    #: 取込範囲全体の区分の列と地図の線の層ごとの値（`road_class_columns`）。区分の列は、切り出した区間の材料へ`rows`で引いて足す。
    classes: Mapping[str, CategoricalColumn]
    layers: Mapping[str, CategoricalColumn]
    rows: np.ndarray  # int64, 全体の区間の行
    nodes: np.ndarray  # int64, 全体のノードの行
    edge_from: np.ndarray  # int64, 切り出しの中のノード番号
    edge_to: np.ndarray

    @property
    def edge_count(self) -> int:
        return len(self.rows)

    @property
    def node_count(self) -> int:
        return len(self.nodes)

    @property
    def node_lat(self) -> np.ndarray:
        return to_degrees(self.network.node_lat_e7[self.nodes])

    @property
    def node_lon(self) -> np.ndarray:
        return to_degrees(self.network.node_lon_e7[self.nodes])

    def edge_ends(self) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        """区間ごとの始点の緯度・経度と終点の緯度・経度（度。切り出した区間の順。行の向きで走ったときの始点と終点）。"""
        lat, lon = self.node_lat, self.node_lon
        return lat[self.edge_from], lon[self.edge_from], lat[self.edge_to], lon[self.edge_to]


@dataclass(frozen=True)
class MaterialFills:
    """取込範囲全体の材料の分布で、欠けた材料を埋める（探索の範囲で埋めると、同じ道の費用が探索の範囲で変わる）。
    `numeric_means`は数値の材料の距離で重みを付けた平均。"""

    numeric_means: Mapping[str, float]

    def fill(self, material_id: str, values: np.ndarray) -> np.ndarray:
        """数値の材料`material_id`の値の欠けを平均で埋める（平均を持たない材料はNaNのまま）。"""
        values = np.asarray(values, dtype=np.float64)
        return np.where(np.isnan(values), self.numeric_means.get(material_id, np.nan), values)


def network_material_column(network: RoadNetwork, classes: Mapping[str, CategoricalColumn],
                            material_id: str) -> MaterialColumn | None:
    """取込範囲全体の、材料`material_id`の区間ごとの列（数値の材料は道路網の列をそのまま指し、区分の材料は`classes`。
    `road_class_columns`）。道路網に無い材料はNone。"""
    if material_id in network.numeric_ids:
        return network.numeric_values[:, network.numeric_ids.index(material_id)]
    return classes.get(material_id)


def edge_facts(network: RoadNetwork, rows: np.ndarray | slice = slice(None)) -> dict[str, MaterialColumn]:
    """区間の行`rows`（省くと全部）の、道路網が持つ材料の列（材料id→列）。"""
    return {
        **{material_id: network.numeric_values[rows, i] for i, material_id in enumerate(network.numeric_ids)},
        **{
            material_id: CategoricalColumn(network.categorical_codes[rows, i], vocab)
            for i, (material_id, vocab) in enumerate(zip(network.categorical_ids, network.categorical_vocab, strict=True))
        },
    }


def road_class_columns(
    network: RoadNetwork, definitions: RoadClassDefinitions
) -> tuple[dict[str, CategoricalColumn], dict[str, CategoricalColumn]]:
    """取込範囲全体の区間ごとの区分の列と、地図の線の層ごとの値（`domain/road_classes.py: class_columns`・`layer_columns`）。"""
    facts = edge_facts(network)
    # 道路網に無い材料は値の無い列で読む（ほかの呼び手と同じ）。
    known = ColumnsOrEmpty(facts, network.edge_count, definitions)
    classes = class_columns(definitions, known, network.edge_count)
    return classes, layer_columns(definitions, {**facts, **classes})


def rows_in_bbox(network: RoadNetwork, min_lon: float, min_lat: float, max_lon: float, max_lat: float) -> np.ndarray:
    """区間の形の外接矩形が範囲に重なる区間の行（昇順）。範囲に掛かりうる場所の升目の行だけを読む——全区間の列を読まない。
    範囲は座標の単位の整数へ直して比べる（範囲の端は、単位の刻みの間に入る外接矩形を落とさない向きへ丸める）。"""
    low_lon, low_lat = (_units_bound(np.ceil, value) for value in (min_lon, min_lat))
    high_lon, high_lat = (_units_bound(np.floor, value) for value in (max_lon, max_lat))
    cells = covering_cell_ranges(int(low_lon), int(low_lat), int(high_lon), int(high_lat), network.place_cell_key)
    rows = np.sort(range_positions(np.asarray(network.place_cell_start)[cells], np.asarray(network.place_cell_count)[cells]))
    overlaps = np.asarray(network.edge_max_lon_e7[rows]) >= low_lon
    overlaps &= np.asarray(network.edge_min_lon_e7[rows]) <= high_lon
    overlaps &= np.asarray(network.edge_max_lat_e7[rows]) >= low_lat
    overlaps &= np.asarray(network.edge_min_lat_e7[rows]) <= high_lat
    return rows[overlaps]


def rows_in_bounds(network: RoadNetwork, bbox: BoundingBox) -> np.ndarray:
    """区間の形の外接矩形が範囲`bbox`に重なる区間の行（`rows_in_bbox`）。"""
    return rows_in_bbox(network, bbox.min_longitude, bbox.min_latitude, bbox.max_longitude, bbox.max_latitude)


def rows_in_disc(network: RoadNetwork, disc: SearchDisc) -> np.ndarray:
    """区間の形の外接矩形が円`disc`に掛かる区間の行（昇順）。円に外接する矩形に重なる区間（`rows_in_bounds`）のうち、外接矩形の
    中で円の中心に一番近い点が円に入るものに絞る。円の外へはみ出す区間も、端点ごと含む。"""
    rows = rows_in_bounds(network, disc.bbox)
    center = disc.center
    nearest_lat = np.clip(center.latitude, to_degrees(network.edge_min_lat_e7[rows]), to_degrees(network.edge_max_lat_e7[rows]))
    nearest_lon = np.clip(center.longitude, to_degrees(network.edge_min_lon_e7[rows]), to_degrees(network.edge_max_lon_e7[rows]))
    north_km = (nearest_lat - center.latitude) * KM_PER_DEGREE_LATITUDE
    east_km = (nearest_lon - center.longitude) * km_per_degree_longitude(center.latitude)
    return rows[north_km**2 + east_km**2 <= disc.radius_km**2]


def _units_bound(rounding: Callable[[float], float], degrees: float) -> np.int32:
    """範囲の端`degrees`を、座標の単位の int32 に収まる整数へ`rounding`で丸めたもの。"""
    limit = np.iinfo(np.int32)
    return np.int32(np.clip(rounding(degrees * COORDINATE_UNITS_PER_DEGREE), limit.min, limit.max))


def slice_rows(
    network: RoadNetwork,
    classes: tuple[Mapping[str, CategoricalColumn], Mapping[str, CategoricalColumn]],
    rows: np.ndarray,
) -> RoadSlice:
    """区間の行`rows`（全体の行番号の昇順）を、端点ごと取り出す。"""
    tail = np.asarray(network.edge_from[rows], dtype=np.int64)
    head = np.asarray(network.edge_to[rows], dtype=np.int64)
    nodes, inverse = np.unique(np.concatenate([tail, head]), return_inverse=True)
    return RoadSlice(
        network=network, classes=classes[0], layers=classes[1], rows=rows, nodes=nodes,
        edge_from=inverse[: len(rows)].astype(np.int64, copy=False),
        edge_to=inverse[len(rows):].astype(np.int64, copy=False),
    )


def transposed_rows(matrix: np.ndarray, rows: np.ndarray) -> np.ndarray:
    """区間×列の行列`matrix`から行`rows`を取り出して転置した「列×区間」の行列（`_gather_transposed`）。"""
    out = np.empty((matrix.shape[1], len(rows)), dtype=matrix.dtype)
    _gather_transposed(matrix, np.asarray(rows, dtype=np.int64), out)
    return out


@njit(cache=True)
def _gather_transposed(matrix: np.ndarray, rows: np.ndarray, out: np.ndarray) -> None:
    """`out[c, i] = matrix[rows[i], c]`を1回の走査で書く。行を区切りごとに読み、区切りの中で列ごとに書く——取り出してから
    転置すると区間×列の行列をもう1つ作り、行ごとに全部の列へ書くと書く先が列の数だけ飛ぶ。"""
    block = 64
    for start in range(0, len(rows), block):
        stop = min(start + block, len(rows))
        for column in range(matrix.shape[1]):
            for i in range(start, stop):
                out[column, i] = matrix[rows[i], column]


class _SliceMaterials(Mapping[str, MaterialColumn]):
    """切り出した区間の材料id→列。列は読まれたときに1度だけ切り出す——読む材料を先に並べると、並べ忘れた材料が
    黙って値の無い列になる。数値と分類の材料は、それぞれ区間の行を1度だけまとめて引き、列ごとに値が連続するよう転置して
    持ち、読まれた列はその行のビューで返す（道路網の材料は区間×列の行列で、生成が読むのはそのほとんどの列のため）。

    道路網に無い材料はKeyError（値の無い列で埋めるのは読む側、`domain/search_materials.py: build_search_materials`）。
    """

    def __init__(self, road: RoadSlice) -> None:
        network = road.network
        self._road = road
        self._numeric = {material_id: column for column, material_id in enumerate(network.numeric_ids)}
        self._categorical = {material_id: column for column, material_id in enumerate(network.categorical_ids)}
        # 行列の名前→切り出した区間の行を転置した「列×区間」の行列（`_gathered_column`）。
        self._gathered: dict[str, np.ndarray] = {}
        self._loaded: dict[str, MaterialColumn] = {}

    def _keys(self) -> dict[str, None]:
        return dict.fromkeys((*self._numeric, *self._categorical, *self._road.classes))

    def __iter__(self) -> Iterator[str]:
        return iter(self._keys())

    def __len__(self) -> int:
        return len(self._keys())

    def __getitem__(self, material_id: str) -> MaterialColumn:
        if (loaded := self._loaded.get(material_id)) is not None:
            return loaded
        column = self._load(material_id)
        if column is None:
            raise KeyError(material_id)
        self._loaded[material_id] = column
        return column

    def _gathered_column(self, name: str, matrix: np.ndarray, column: int) -> np.ndarray:
        """道路網の区間×列の行列`matrix`（名前`name`）の列`column`を、切り出した区間の順の連続した配列で。"""
        if (gathered := self._gathered.get(name)) is None:
            gathered = self._gathered[name] = transposed_rows(matrix, self._road.rows)
        return gathered[column]

    def _load(self, material_id: str) -> MaterialColumn | None:
        network = self._road.network
        if material_id in self._numeric:
            return self._gathered_column("numeric", network.numeric_values, self._numeric[material_id])
        if material_id in self._categorical:
            column = self._categorical[material_id]
            return CategoricalColumn(
                self._gathered_column("categorical", network.categorical_codes, column), network.categorical_vocab[column]
            )
        if material_id in self._road.classes:
            return self._road.classes[material_id].take(self._road.rows)
        return None


def material_arrays_of(road: RoadSlice, tuning: Tuning) -> EdgeMaterialColumns:
    """切り出した区間（行は`road.rows`の順）の材料。材料の列は読まれたときに切り出す（`_SliceMaterials`）。"""
    network, rows = road.network, road.rows
    return EdgeMaterialColumns(
        columns=_SliceMaterials(road),
        distance_m=np.asarray(network.distance_m[rows], dtype=np.float64),
        bearing_deg=np.asarray(network.bearing_deg[rows], dtype=np.float64),
        mid_lat=to_degrees(network.mid_lat_e7[rows]),
        mid_lon=to_degrees(network.mid_lon_e7[rows]),
        elevation_spans=network.elevation_spans.take(rows),
        wind_heights=WindHeights(lambda grid: network.wind_height_factors(grid, tuning), rows,
                                 lambda: network.landcover_filled),
    )


def elevation_attribute(network: RoadNetwork, row: int, edge_id: str) -> ElevationAttribute | None:
    """全体の行`row`の区間の標高属性。標高が無ければNone。平均勾配は材料`gradient_percent`の値
    （表示用の標高列と重複して持たないため、勾配だけは材料の列から読む）。"""
    if np.isnan(network.start_elevation_m[row]):
        return None
    grade_column = network.numeric_ids.index(GRADIENT_PERCENT)
    return ElevationAttribute(
        edge_id=edge_id,
        start_elevation_m=float(network.start_elevation_m[row]),
        end_elevation_m=float(network.end_elevation_m[row]),
        elevation_gain_m=float(network.elevation_gain_m[row]),
        elevation_loss_m=float(network.elevation_loss_m[row]),
        average_grade=_optional_float(network.numeric_values[row, grade_column]),
        steepest_gain_percent=_optional_float(network.steepest_gain_percent[row]),
        steepest_loss_percent=_optional_float(network.steepest_loss_percent[row]),
    )


def _optional_float(value: float) -> float | None:
    return None if np.isnan(value) else float(value)


def _points_of(start: np.ndarray, count: np.ndarray, forward: np.ndarray, row: int) -> np.ndarray:
    """全体の行`row`の区間の点の位置（区間の点の配列の中の位置を、走る向きに並べたもの）。"""
    first = int(start[row])
    positions = np.arange(first, first + int(count[row]))
    return positions if bool(forward[row]) else positions[::-1]


def edge_shape(network: RoadNetwork, row: int) -> list[list[float]]:
    """全体の行`row`の区間の形を、走る向きに並べた`[緯度, 経度]`の点で。"""
    points = _points_of(network.edge_shape_start, network.edge_shape_points, network.edge_forward, row)
    return [[float(lat), float(lon)] for lat, lon in zip(to_degrees(network.shape_lat_e7[points]),
                                                          to_degrees(network.shape_lon_e7[points]))]


def _points_along(start: np.ndarray, count: np.ndarray, forward: np.ndarray, rows: np.ndarray) -> np.ndarray:
    """全体の行`rows`の区間を順に走るときの、点の位置（`_points_of`を区間の列へ広げたもの）。"""
    first, counts = start[rows], count[rows]
    along = range_positions(first, counts)
    return np.where(np.repeat(forward[rows], counts), along, np.repeat(2 * first + counts - 1, counts) - along)


def shape_along(network: RoadNetwork, rows: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """全体の行`rows`の区間を順に走る道の、形の点と断面の点を並べた緯度・経度・標高（m）。

    点の間は直線で結ぶ。標高の無い所は前後の標高を結び、どこにも無ければNaN。"""
    points = _points_along(network.edge_shape_start, network.edge_shape_points, network.edge_forward, rows)
    latitudes, longitudes = to_degrees(network.shape_lat_e7[points]), to_degrees(network.shape_lon_e7[points])
    profile = _points_along(network.edge_profile_start, network.edge_profile_points, network.edge_forward, rows)
    elevations_m = network.profile_elevation_m[profile]
    known = ~np.isnan(elevations_m)
    # 何番目の区間の、どこまで進んだか（区間の番号＋区間の長さに対する割合）で、形の点と断面の点を並べる。
    order, counts = np.arange(len(rows)), network.edge_shape_points[rows]
    along_km = np.concatenate([[0.0], np.cumsum(haversine_distance_km_pairs(latitudes[:-1], longitudes[:-1], latitudes[1:], longitudes[1:]))])
    last = np.cumsum(counts) - 1
    start_km, end_km = np.repeat(along_km[last - counts + 1], counts), np.repeat(along_km[last], counts)
    shape_at = np.repeat(order, counts) + (along_km - start_km) / np.maximum(end_km - start_km, 1e-9)
    profile_counts = network.edge_profile_points[rows]
    position = network.profile_position[profile].astype(np.float64)
    profile_at = np.repeat(order, profile_counts) + np.where(np.repeat(network.edge_forward[rows], profile_counts), position, 1.0 - position)
    at = np.union1d(shape_at, profile_at)
    return (np.interp(at, shape_at, latitudes), np.interp(at, shape_at, longitudes),
            np.interp(at, profile_at[known], elevations_m[known]) if known.any() else np.full(len(at), np.nan))


def edge_profile(network: RoadNetwork, row: int) -> tuple[tuple[float, float | None], ...]:
    """全体の行`row`の区間の断面の点を、走る向きに並べた`(区間の長さに対する位置, 標高（m。値が無ければNone）)`で。"""
    points = _points_of(network.edge_profile_start, network.edge_profile_points, network.edge_forward, row)
    flip = not bool(network.edge_forward[row])
    return tuple((1.0 - float(at) if flip else float(at), _optional_float(elevation))
                 for at, elevation in zip(network.profile_position[points], network.profile_elevation_m[points]))


def lean_edge_at(network: RoadNetwork, row: int) -> LeanEdge:
    """全体の行`row`の区間の`LeanEdge`（区間の文字列の鍵・両端のノードの鍵・走る向きの形・断面の点付き）。"""
    way, segment, forward = int(network.edge_way_id[row]), int(network.edge_segment[row]), bool(network.edge_forward[row])
    return LeanEdge(
        edge_id=edge_id_of(way, segment, forward),
        from_node_id=node_key(int(network.node_osm_id[network.edge_from[row]])),
        to_node_id=node_key(int(network.node_osm_id[network.edge_to[row]])),
        geometry=edge_shape(network, row),
        profile=edge_profile(network, row),
        distance_m=float(network.distance_m[row]),
        osm_way_id=way,
        segment_index=segment,
        forward=forward,
    )


def edge_row_of(network: RoadNetwork, osm_way_id: int, segment_index: int, forward: bool) -> int | None:
    """`(道, 区間番号, 向き)`の区間の全体の行。無ければNone（一方通行の逆向き・取込範囲の外）。"""
    key = edge_key(np.array([osm_way_id]), np.array([segment_index]))
    start, stop = key_row_ranges(network, key, key + 1)
    for row in range(int(start[0]), int(stop[0])):
        # 送られた区間番号が鍵の桁（smallint）を超えると、鍵が別の道の区間に重なるので、道と区間番号も比べる。
        if (int(network.edge_way_id[row]) == osm_way_id and int(network.edge_segment[row]) == segment_index
                and bool(network.edge_forward[row]) == forward):
            return row
    return None


def bbox_covering_edges(
    network: RoadNetwork, points: Sequence[LatLon], edges: Iterable[tuple[int, int, bool]], margin_km: float,
) -> BoundingBox:
    """`points`と、`(道, 区間番号, 向き)`の区間`edges`の両端を覆う矩形に`margin_km`の余裕を足したもの（`bbox_covering_points`）。
    道路網に無い区間は飛ばす。区間の形は両端を含むので、この矩形で切り出す範囲（`rows_in_bbox`）は、道路網にある`edges`の
    区間を必ず含む。"""
    ends: list[LatLon] = []
    for edge in edges:
        row = edge_row_of(network, *edge)
        if row is None:
            continue
        for node in (int(network.edge_from[row]), int(network.edge_to[row])):
            ends.append(LatLonPoint(float(to_degrees(network.node_lat_e7[node])), float(to_degrees(network.node_lon_e7[node]))))
    return bbox_covering_points([*points, *ends], margin_km)


# --- 区間の鍵と、昇順の鍵の中の位置 --------------------------------------------------------------------------


#: 区間の鍵（`edge_key`）で1本の道が占める幅（区間番号は smallint）。
_SEGMENT_SPAN = 2**16
#: 区間の鍵へ詰められる区間番号（smallint）と道の番号の上限。道は、次の道の始まり（`edge_key(道 + 1, 0)`）まで int64 に収まる番号。
MAX_KEYED_SEGMENT = 2**15 - 1
MAX_KEYED_WAY = int(np.iinfo(np.int64).max) // _SEGMENT_SPAN - 1


def edge_key(way: np.ndarray, segment: np.ndarray) -> np.ndarray:
    """区間の`(道, 区間番号)`を、並びを保つ1つの整数にしたもの（番号の上限は`MAX_KEYED_WAY`・`MAX_KEYED_SEGMENT`）。"""
    return np.asarray(way, dtype=np.int64) * _SEGMENT_SPAN + np.asarray(segment, dtype=np.int64)


def regulation_notes_along(network: RoadNetwork, rows: Sequence[int], *, directed: bool) -> list[tuple[RegulationNote, ...]]:
    """区間の行の並び`rows`の行ごとの、自転車に効く規制（ルートが従う OSM の規制を先に、警察の台帳の写しの参考の規制を後に、同じものは
    1つ）。両方にある規制は両方とも返す（ルートが従う1件にまとめるのは`domain/route.py: merge_section_facts`）。`directed`なら並びを走る
    向きの道筋とみなし、その向きに効く当たりと、次の行へ曲がる所の当たりだけを数える（ルートの区間）。でなければ、区間に当たった
    規制を向きと曲がる先によらず全部数える（地図で押した道）。"""
    keys = edge_key(network.edge_way_id[list(rows)], network.edge_segment[list(rows)]) if len(rows) else np.zeros(0, np.int64)
    hit_keys = network.reference_hit_key
    low, high = np.searchsorted(hit_keys, keys, side="left"), np.searchsorted(hit_keys, keys, side="right")
    turn_entry, turn_exit, turn_regulation = network.turn_hit_rows
    found = []
    for index, (row, start, stop) in enumerate(zip(rows, low.tolist(), high.tolist(), strict=True)):
        next_key = int(keys[index + 1]) if index + 1 < len(rows) else None
        notes: dict[RegulationNote, None] = {}
        for hit_row in ([row] if directed else _segment_rows(network, int(keys[index]))):
            forward = int(network.edge_forward[hit_row])
            for regulation in network.regulation_index[_run(network.edge_regulation_start, network.edge_regulation_count, hit_row)]:
                kind = REGULATION_KINDS[int(network.regulation_kind[regulation])]
                _add_note(notes, network, row, forward if REGULATION_SPECS[kind].directed else HIT_BOTH_WAYS, -1, kind, int(regulation))
            first, last = np.searchsorted(turn_entry, [hit_row, hit_row + 1])
            for exit_row, regulation in zip(turn_exit[first:last].tolist(), turn_regulation[first:last].tolist(), strict=True):
                exit_key = int(edge_key(network.edge_way_id[exit_row], network.edge_segment[exit_row]))
                if not directed or exit_key == next_key:
                    _add_note(notes, network, row, forward, exit_key, REGULATION_KINDS[int(network.regulation_kind[regulation])],
                              regulation)
        for hit in range(start, stop):
            forward = int(network.reference_hit_forward[hit])
            exit_key = int(network.reference_hit_exit_key[hit])
            if directed:
                if forward != HIT_BOTH_WAYS and forward != int(network.edge_forward[row]):
                    continue
                if exit_key >= 0 and exit_key != next_key:
                    continue
            notes[_placed_note(network, row, forward, exit_key,
                               network.reference_notes[int(network.reference_hit_note[hit])], followed=False)] = None
        found.append(tuple(notes))
    return found


def _segment_rows(network: RoadNetwork, key: int) -> range:
    """鍵`key`の区間の、両向きの行。"""
    start, stop = key_row_ranges(network, np.array([key]), np.array([key + 1]))
    return range(int(start[0]), int(stop[0]))


def _run(start: np.ndarray, count: np.ndarray, row: int) -> slice:
    return slice(int(start[row]), int(start[row]) + int(count[row]))


def _add_note(notes: dict[RegulationNote, None], network: RoadNetwork, row: int, forward: int, exit_key: int,
              kind: RegulationKind, regulation: int) -> None:
    """ルートが従う規制の番号`regulation`を、見せる文（`domain/regulation_notes.py: regulation_note`）にして`notes`へ足す。
    普通自転車を対象にしない規制は足さない。"""
    slots = [RegulationSlot.from_values(values) for values in network.regulation_slot_values[
        _run(network.regulation_slot_start, network.regulation_slot_count, regulation)]]
    if (note := regulation_note(kind, slots)) is not None:
        notes[_placed_note(network, row, forward, exit_key, note, followed=True)] = None


def _placed_note(network: RoadNetwork, row: int, forward: int, exit_key: int, note: tuple[str, str, str], *,
                 followed: bool) -> RegulationNote:
    """区間の行`row`の区間に、効く向き`forward`・出る区間の鍵`exit_key`で当たった規制`note`（`regulation_note`の組）の、地図で指す所と向き。"""
    label, when, place_value = note
    place = RegulationPlace(place_value)
    unplaced = RegulationNote(label=label, when=when, place=place, latitude=None, longitude=None, bearing_deg=None,
                              exit_bearing_deg=None, followed=followed)
    if forward == HIT_BOTH_WAYS:
        return unplaced
    # 当たりの向きが行の向きと同じか（違えば、同じ区間の逆向きの行として読む）。
    along = forward == int(network.edge_forward[row])
    if place is RegulationPlace.EDGE:
        # 区間の規制が効く（通れない）のは当たりの向きなので、走れるのはその逆。
        return unplaced.model_copy(update={
            "latitude": _rounded_degrees(network.mid_lat_e7[row]), "longitude": _rounded_degrees(network.mid_lon_e7[row]),
            "bearing_deg": _compass_deg(float(network.bearing_deg[row]) + (180.0 if along else 0.0))})
    node = int(network.edge_to[row] if along else network.edge_from[row])
    arrival = float(network.edge_end_bearing_deg[row]) if along else float(network.edge_start_bearing_deg[row]) + 180.0
    return unplaced.model_copy(update={
        "latitude": _rounded_degrees(network.node_lat_e7[node]), "longitude": _rounded_degrees(network.node_lon_e7[node]),
        "bearing_deg": _compass_deg(arrival), "exit_bearing_deg": None if exit_key < 0 else _leaving_deg(network, exit_key, node)})


def _leaving_deg(network: RoadNetwork, key: int, node: int) -> float | None:
    """鍵`key`の区間を、ノード`node`から出ていく向き（度）。区間がそのノードにつながっていなければNone。"""
    for row in _segment_rows(network, key):
        if int(network.edge_from[row]) == node:
            return _compass_deg(float(network.edge_start_bearing_deg[row]))
        if int(network.edge_to[row]) == node:
            return _compass_deg(float(network.edge_end_bearing_deg[row]) + 180.0)
    return None


def _compass_deg(degrees: float) -> float | None:
    """北から時計回りの`[0, 360)`の度（応答の桁へ丸める）。決まらない向き（NaN）はNone。"""
    return None if np.isnan(degrees) else round(degrees % 360.0, ROAD_BEARING_DEG_DECIMALS) % 360.0


def _rounded_degrees(value_e7: int) -> float:
    return round(float(to_degrees(np.asarray(value_e7))), COORDINATE_DECIMALS)


def key_rows(network: RoadNetwork, keys: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """鍵（`edge_key`）ごとの区間の行を、（鍵の位置, 行）の組で並べたもの。"""
    keys = np.asarray(keys, dtype=np.int64)
    start, end = key_row_ranges(network, keys, keys + 1)
    return np.repeat(np.arange(len(keys)), end - start), range_positions(start, end - start)


def key_row_ranges(network: RoadNetwork, low: np.ndarray, high: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """鍵（`edge_key`）が`[low[i], high[i])`に入る区間の、有向の行の範囲`[始まり, 終わり)`（無ければ空の範囲）。1つの範囲に
    入れる区間は同じ道のもの（道1本の全区間は`[edge_key(道, 0), edge_key(道 + 1, 0))`）——道の行は区間番号の順に続いて並ぶ。"""
    keys, rows = network.sorted_edge_key, network.sorted_edge_row
    lo = np.searchsorted(keys, np.asarray(low, dtype=np.int64), side="left")
    hi = np.searchsorted(keys, np.asarray(high, dtype=np.int64), side="left")
    found = hi > lo
    if not len(keys):
        return np.zeros(len(lo), dtype=np.int64), np.zeros(len(lo), dtype=np.int64)
    start = np.asarray(rows[np.minimum(lo, len(keys) - 1)], dtype=np.int64)
    last = np.asarray(rows[np.maximum(hi - 1, 0)], dtype=np.int64)
    # 区間の行は順方向・逆方向の高々2行で続くので、最後の区間の行の終わりは、その一番若い行の次の行が同じ区間かで決まる
    # （全区間の行の境目を読まない）。
    after = np.minimum(last + 1, network.edge_count - 1)
    way, segment = network.edge_way_id, network.edge_segment
    twin = (after > last) & (np.asarray(way[after]) == np.asarray(way[last])) & (
        np.asarray(segment[after]) == np.asarray(segment[last]))
    return np.where(found, start, 0), np.where(found, last + 1 + twin, 0)


def positions_in(sorted_keys: np.ndarray, keys: np.ndarray) -> np.ndarray:
    """`keys`の各要素が昇順の`sorted_keys`の何番目か（無ければ-1）。"""
    if len(sorted_keys) == 0:
        return np.full(len(keys), -1, dtype=np.int64)
    at = np.minimum(np.searchsorted(sorted_keys, keys), len(sorted_keys) - 1)
    return np.where(sorted_keys[at] == keys, at, -1)


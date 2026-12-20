"""地図のフィーチャー（同じ道の続いた区間をつないだもの）の選び方とつなぎ方と鍵と形と、道路網の配列の行と材料と、地図の線の層の値。
路面タイル・レンズ・押した所の道はどれもここで区間を選んでつなぎ、単位の決め方を別に持たない。派生データベースの書き出しは、ここの
区間ごとのフィーチャー（`edge_features`）を1行ずつ読む（つながない）。

フィーチャーは同じ道の続いた区間（区間番号が1ずつ続く）。値は区間ごとに求め、読み手が載せる値が全部同じ隣り合う区間を1本に
つなぐ（`map_features`）——何の値が同じならつなぐかだけを読み手が渡し、どのズームでも同じ決まりでつなぐ。道1本にまとめた値は
持たない（まとめると、一部の区間の値が道全体に広がるか、ほかの区間に薄まって消える）。

材料は道の向き（形の始点から終点）に走った値にそろえる（`domain/road_network_build.py: along_way`）。区間の値は、区間の一番若い
行（順方向の行。逆向きにしか走れない一方通行は逆向きの行）を読む。
"""

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import cast

import numpy as np
import shapely

from app.domain.attributes import CategoricalColumn, MaterialColumn
from app.domain.feature_materials import FeatureMaterials
from app.domain.geo import KM_PER_DEGREE_LATITUDE, km_per_degree_longitude, to_degrees
from app.domain.material_catalog import DIRECTED_REGULATION_MATERIALS, HIGHWAY, ONEWAY
from app.domain.hard_filters import HARD_FILTER_PROPERTY, directed_filter_column, hard_filter_column
from app.domain.road_classes import (
    EMPTY_ROAD_CLASSES,
    RoadClassDefinitions,
    class_columns,
    layer_columns,
    selected_rows,
)
from app.domain.region import ROAD_SURFACE_ALL_WAYS_MIN_ZOOM, ROAD_SURFACE_TILE_HIGHWAYS, draws_dense_points
from app.domain.road_network import (
    MAX_KEYED_SEGMENT, MAX_KEYED_WAY, RoadNetwork, edge_facts, edge_key, edge_row_of, elevation_attribute, key_row_ranges,
    key_rows, lean_edge_at, regulation_notes_along,
)
from app.domain.route import (
    SectionFacts, concat_edge_geometries, facts_of_edges, merge_section_facts, steepest_grade_percent,
)
from app.domain.route_road_classes import SegmentClassReader
from app.domain.strict_model import StrictModel
from app.domain.road_network_build import along_way, blocked_one_way
from app.domain.search_graph import EDGE_VALUE_DTYPE, range_positions
from app.domain.search_materials import ColumnsOrEmpty
from app.domain.timed_regulations import regulation_codes_at, regulation_variant
from app.domain.turn_signs import turn_sign_features
from app.domain.traffic_regulation import REGULATION_VOCABS, RegulationKind


#: 路面タイルが、一方通行の道に生成が辿れる向きを載せるプロパティと、その値（形の始点から終点の向きだけか、逆向きだけか）。
#: 地図の線の層のid（英小文字・数字・`_`）と重ならないよう`-`を含める。
ONE_WAY_PROPERTY = "one-way"
ONE_WAY_ALONG = "along"
ONE_WAY_AGAINST = "against"
#: 路面タイルが、道の種別（OSMの`highway`の値。材料`highway`）を載せるプロパティ。地図はこれで背景の地図が描く道の幅を引く。
HIGHWAY_PROPERTY = "osm-highway"


#: フィーチャーの鍵（同じ道の続いた区間）の形。区間の鍵（`domain/graph.py: edge_id_of`）と違い向きを持たない——タイルの線は区間を
#: 往復で共有する。桁は、配列の区間の鍵へ詰められる番号の桁までしか読まない。
_FEATURE_KEY_PATTERN = re.compile(
    rf"^(?P<way>\d{{1,{len(str(MAX_KEYED_WAY))}}})-(?P<first>\d{{1,{len(str(MAX_KEYED_SEGMENT))}}})"
    rf"(?:-(?P<last>\d{{1,{len(str(MAX_KEYED_SEGMENT))}}}))?$")


def feature_key_of(osm_way_id: int, first_segment: int, last_segment: int) -> str:
    """道`osm_way_id`の区間`first_segment`から`last_segment`までをつないだフィーチャーの鍵。1区間なら`道-区間`。"""
    if first_segment == last_segment:
        return f"{osm_way_id}-{first_segment}"
    return f"{osm_way_id}-{first_segment}-{last_segment}"


def parse_feature_key(key: str) -> tuple[int, int, int] | None:
    """`feature_key_of`の逆（`(osm_way_id, 始まりの区間, 終わりの区間)`）。形が違うか、番号が配列の区間の鍵へ詰められる上限
    （`domain/road_network.py: MAX_KEYED_WAY`・`MAX_KEYED_SEGMENT`）を超えるか、終わりが始まりより前ならNone。"""
    match = _FEATURE_KEY_PATTERN.match(key)
    if match is None:
        return None
    way, first = int(match["way"]), int(match["first"])
    last = first if match["last"] is None else int(match["last"])
    if way > MAX_KEYED_WAY or last > MAX_KEYED_SEGMENT or first > last:
        return None
    return way, first, last


@dataclass(frozen=True)
class MapFeatures:
    """地図のフィーチャーの並び: 鍵（`feature_key_of`）と、道の番号と、始まり・終わりの区間の番号と、形を組む
    区間の行。"""

    keys: tuple[str, ...]
    way_ids: np.ndarray  # int64
    first_segments: np.ndarray  # int64
    last_segments: np.ndarray  # int64
    #: フィーチャーの区間の一番若い行（フィーチャーの順、フィーチャーの中は区間の順）と、行ごとのフィーチャーの添字。
    shape_rows: np.ndarray
    shape_owner: np.ndarray

    def __len__(self) -> int:
        return len(self.keys)

    def take(self, picked: Sequence[int] | np.ndarray) -> "MapFeatures":
        """フィーチャーの添字`picked`の順に並べたもの。"""
        at = np.asarray(picked, dtype=np.int64)
        start = np.searchsorted(self.shape_owner, at, side="left")
        counts = np.searchsorted(self.shape_owner, at, side="right") - start
        return MapFeatures(tuple(self.keys[i] for i in at.tolist()), self.way_ids[at], self.first_segments[at],
                           self.last_segments[at], self.shape_rows[range_positions(start, counts)],
                           np.repeat(np.arange(len(at), dtype=np.int64), counts))


def _features(ways: np.ndarray, first: np.ndarray, last: np.ndarray, shape_rows: np.ndarray,
              shape_owner: np.ndarray) -> MapFeatures:
    return MapFeatures(tuple(feature_key_of(*ids) for ids in zip(ways.tolist(), first.tolist(), last.tolist(), strict=True)),
                       ways, first, last, shape_rows, shape_owner)


def edge_features(network: RoadNetwork, rows: np.ndarray) -> MapFeatures:
    """区間の一番若い行`rows`の、区間ごとのフィーチャー（`rows`の順）。"""
    rows = np.asarray(rows, dtype=np.int64)
    segments = np.asarray(network.edge_segment)[rows].astype(np.int64)
    return _features(np.asarray(network.edge_way_id)[rows].astype(np.int64), segments, segments, rows,
                     np.arange(len(rows), dtype=np.int64))


def drawn_rows(network: RoadNetwork, z: int, rows: np.ndarray, definitions: RoadClassDefinitions) -> np.ndarray:
    """区間の行`rows`のうち、ズーム`z`の路面タイルが描く行。`ROAD_SURFACE_TILE_HIGHWAYS`に載るズームはそこに書いた道の種別
    （材料`highway`）の行だけ、`ROAD_SURFACE_ALL_WAYS_MIN_ZOOM`より引いたズームは引いた地図で描かない区分（区分の全体
    `definitions`の`detail_classes`）に当たる行を除く。"""
    if (drawn := ROAD_SURFACE_TILE_HIGHWAYS.get(z)) is not None:
        column = network.categorical_ids.index(HIGHWAY)
        picked = np.isin(np.asarray(network.categorical_vocab[column], dtype=object), drawn)
        rows = rows[picked[np.asarray(network.categorical_codes[rows, column], dtype=np.int64)]]
    if z >= ROAD_SURFACE_ALL_WAYS_MIN_ZOOM or not definitions.detail_classes:
        return rows
    # 道路網に無い材料は値の無い列で読む。
    facts = ColumnsOrEmpty(edge_facts(network, rows), len(rows), definitions)
    return rows[~selected_rows(definitions, definitions.detail_classes, facts, len(rows))]


def undrawn_edges(network: RoadNetwork, z: int, way_ids: np.ndarray, segments: np.ndarray,
                  definitions: RoadClassDefinitions) -> np.ndarray:
    """区間`(道, 区間番号)`ごとの、道路網にあってズーム`z`の路面タイルが描かない（`drawn_rows`が除く）か。道路網に無い区間は偽。"""
    positions, rows = key_rows(network, edge_key(way_ids, segments))
    drawn = np.isin(rows, drawn_rows(network, z, rows, definitions))
    undrawn = np.zeros(len(way_ids), dtype=bool)
    undrawn[positions] = True
    undrawn[positions[drawn]] = False
    return undrawn


def drawn_regulation_variant(network: RoadNetwork, z: int, rows: np.ndarray, definitions: RoadClassDefinitions, at: datetime, *,
                             turn_signs: bool) -> str:
    """区間の行`rows`（タイルに掛かる区間）の、ズーム`z`のタイルの時刻`at`の規制の効き方の印（`domain/timed_regulations.py:
    regulation_variant`）。印はそのズームで描く区間（`drawn_rows`。タイルがつなぐ区間と同じ）の規制と、`turn_signs`（タイルが
    曲がる所の禁止の標識を載せる）ならその中の曲がる所の規制から作る（描かない細い道の規制や、描かない標識で持ちを分けない）。"""
    return regulation_variant(network, drawn_rows(network, z, rows, definitions), at, turns=turn_signs and draws_dense_points(z))


def _range_edges(network: RoadNetwork, ways: np.ndarray, first_segments: np.ndarray,
                 last_segments: np.ndarray) -> np.ndarray:
    """道`ways`ごとの、区間`first_segments`から`last_segments`までのうち配列にある区間の一番若い行（道の並びの順、道の中は区間の
    順）。"""
    start, stop = key_row_ranges(network, edge_key(ways, first_segments), edge_key(ways, last_segments + 1))
    first = network.edge_first_rows
    low, high = np.searchsorted(first, start), np.searchsorted(first, stop)
    return first[range_positions(low, high - low)]


def map_edges(network: RoadNetwork, z: int, rows: np.ndarray, definitions: RoadClassDefinitions, *,
              whole_ways: bool) -> tuple[MapFeatures, np.ndarray]:
    """区間の行`rows`（どちらの向きの行でもよい。昇順）のうちズーム`z`で描く行（`drawn_rows`）の区間ごとのフィーチャー（同じ道の
    区間は続いて区間の順）と、区間ごとに`rows`の区間か。`whole_ways`ならその区間の道の全区間を選ぶ——つないだフィーチャー
    （`map_features`）の鍵と形が、どの範囲から選んでも同じになる。偽なら`rows`の区間だけで、範囲の端でフィーチャーが切れる。"""
    rows = drawn_rows(network, z, np.asarray(rows, dtype=np.int64), definitions)
    first = network.edge_first_rows
    touched_edges = np.unique(first[np.searchsorted(first, rows, side="right") - 1])
    if not whole_ways:
        return edge_features(network, touched_edges), np.ones(len(touched_edges), dtype=bool)
    ways = np.unique(np.asarray(network.edge_way_id)[rows]).astype(np.int64)
    edges = _range_edges(network, ways, np.zeros_like(ways), np.full_like(ways, MAX_KEYED_SEGMENT))
    return edge_features(network, edges), np.isin(edges, touched_edges)


def map_features(edges: MapFeatures, touched: np.ndarray, values: np.ndarray,
                 kept: np.ndarray | None = None) -> tuple[MapFeatures, np.ndarray]:
    """区間ごとのフィーチャー`edges`（`map_edges`の並び）のうち`kept`の区間（省くと全部）を、同じ道で区間番号が続き、区間ごとの
    値の行`values`（`(区間, 値)`。NaNどうしは同じ値とみなす）が全部同じ隣り合う区間どうし1本につないだフィーチャーのうち、
    `touched`の区間を含むものと、フィーチャーごとの始まりの区間の`edges`の中の添字（つないだ区間の値はどれも同じなので、
    フィーチャーの値はその区間の値で読む）。読み手は、自分が載せる値を`values`に渡す。"""
    picked = np.arange(len(edges), dtype=np.int64) if kept is None else np.flatnonzero(kept)
    if not len(picked):
        empty = np.zeros(0, dtype=np.int64)
        return _features(empty, empty, empty, empty, empty), empty
    ways, segments = edges.way_ids[picked], edges.first_segments[picked]
    rows = np.asarray(values, dtype=np.float64)[picked]
    same = (rows[1:] == rows[:-1]) | (np.isnan(rows[1:]) & np.isnan(rows[:-1]))
    starts = np.r_[True, ~((ways[1:] == ways[:-1]) & (segments[1:] == segments[:-1] + 1) & same.all(axis=1))]
    owner = np.cumsum(starts) - 1
    first = np.flatnonzero(starts)
    last = np.r_[first[1:], len(picked)] - 1
    reached = np.bincount(owner, weights=np.asarray(touched, dtype=np.float64)[picked], minlength=len(first)) > 0
    shown = reached[owner]
    runs = np.flatnonzero(reached)
    return (_features(ways[first[runs]], segments[first[runs]], segments[last[runs]], edges.shape_rows[picked[shown]],
                      (np.cumsum(reached) - 1)[owner[shown]]),
            picked[first[runs]])


def _feature_points(network: RoadNetwork, features: MapFeatures) -> tuple[np.ndarray, np.ndarray]:
    """フィーチャーの形の点の位置（`shape_lon_e7`・`shape_lat_e7`の中。フィーチャーの順に、道の順方向に）と、点ごとのフィーチャーの添字。"""
    counts = np.asarray(network.edge_shape_points, dtype=np.int64)[features.shape_rows]
    points = range_positions(np.asarray(network.edge_shape_start)[features.shape_rows], counts)
    return points, np.repeat(features.shape_owner, counts)


def feature_lines(network: RoadNetwork, features: MapFeatures) -> np.ndarray:
    """フィーチャーごとの線（経度・緯度、道の順方向。区間の形を区間の順につないだもの）の LineString の列。"""
    if not len(features):
        return np.empty(0, dtype=object)
    points, owner = _feature_points(network, features)
    return np.asarray(shapely.linestrings(np.column_stack([to_degrees(network.shape_lon_e7[points]),
                                                           to_degrees(network.shape_lat_e7[points])]),
                                          indices=owner))


def routable(network: RoadNetwork, edges: MapFeatures, at: datetime | None) -> np.ndarray:
    """区間ごとのフィーチャー`edges`ごとに、時刻`at`（Noneは時刻で変わらない規制だけ）に生成が通りうるか——路面タイルが通れない道の
    印を描かない（`road_layer_columns`の`HARD_FILTER_PROPERTY`が値を持たない）か。レンズと押した道は、生成が通らない区間の値を出さない
    （路面タイルは通れない道の印を描くので絞らない）。"""
    materials = feature_materials(network, edges.keys, edges.shape_rows)
    n = len(materials)
    columns = ColumnsOrEmpty(_columns_at(network, edges, at, materials), n, EMPTY_ROAD_CLASSES)
    return _hard_filters(columns, n, travel_rows(network, edges, at)).codes == 0


def nearest_features(network: RoadNetwork, features: MapFeatures, lon: float, lat: float, radius_m: float,
                     limit: int) -> np.ndarray:
    """フィーチャー`features`のうち、押した所`(lon, lat)`から`radius_m`以内のものの添字を、近い順（同じ距離は鍵の順）に`limit`個。
    距離は、押した所の緯度で経度を縮めた平面の地面の m で測る（半径は指の幅ほどなので、地球の丸みは距離を変えない）。"""
    if not len(features):
        return np.zeros(0, dtype=np.int64)
    points, owner = _feature_points(network, features)
    # 押した所を原点にした地面の m の線。
    lines = shapely.linestrings((to_degrees(network.shape_lon_e7[points]) - lon) * km_per_degree_longitude(lat) * 1000.0,
                                (to_degrees(network.shape_lat_e7[points]) - lat) * KM_PER_DEGREE_LATITUDE * 1000.0, indices=owner)
    nearest = np.asarray(shapely.distance(lines, shapely.Point(0.0, 0.0)))
    within = np.flatnonzero(nearest <= radius_m).tolist()
    return np.asarray(sorted(within, key=lambda feature: (nearest[feature], features.keys[feature]))[:limit], dtype=np.int64)


def feature_row_ranges(network: RoadNetwork, features: MapFeatures) -> tuple[np.ndarray, np.ndarray]:
    """フィーチャーごとの、区間の両向きの有向の行の範囲`[始まり, 終わり)`（区間の順、同じ区間は順方向の行が先）。"""
    return key_row_ranges(network, edge_key(features.way_ids, features.first_segments),
                          edge_key(features.way_ids, features.last_segments + 1))


def feature_materials(network: RoadNetwork, keys: tuple[str, ...], rows: np.ndarray) -> FeatureMaterials:
    """フィーチャーの鍵`keys`と同じ並びの区間の一番若い行`rows`の、道の向きに走った材料。向きを持つ規制の種類の材料は、向きごとに
    値が違い、フィーチャーの1つの値にならないので持たない（その向きを辿れないことは`TravelRows.directions`が出す）。"""
    rows = np.asarray(rows, dtype=np.int64)
    # 探索と同じ型で持つ（道の向きへ読み替えた値も、探索が同じ区間に持つ値と同じ桁に丸める）。
    numeric = np.empty((len(keys), len(network.numeric_ids)), dtype=EDGE_VALUE_DTYPE)
    for column, material_id in enumerate(network.numeric_ids):
        numeric[:, column] = along_way(material_id, network.numeric_values[rows, column], network.edge_forward[rows],
                                       network.elevation_loss_m[rows], network.distance_m[rows])
    codes = np.asarray(network.categorical_codes[rows])
    columns: dict[str, MaterialColumn] = {
        **{material_id: numeric[:, i] for i, material_id in enumerate(network.numeric_ids)},
        **{material_id: CategoricalColumn(codes[:, i], vocab)
           for i, (material_id, vocab) in enumerate(zip(network.categorical_ids, network.categorical_vocab, strict=True))
           if material_id not in DIRECTED_REGULATION_MATERIALS},
    }
    return FeatureMaterials(feature_keys=keys, columns=columns)


def _regulation_at(network: RoadNetwork, rows: np.ndarray, columns: dict[RegulationKind, CategoricalColumn],
                   at: datetime) -> dict[str, CategoricalColumn]:
    """区間の行`rows`ごとの、規制の種類ごとの材料の列`columns`を、時刻`at`の値へ置き換えた列（鍵は材料のid）。"""
    codes = {kind: np.array([REGULATION_VOCABS[kind].index(value) for value in column.vocab], dtype=np.int16)[column.codes]
             for kind, column in columns.items()}
    regulated = np.flatnonzero(np.asarray(network.edge_regulation_count)[rows] > 0)
    if len(regulated):
        at_codes = regulation_codes_at(network, rows[regulated], at)
        for kind, kind_codes in codes.items():
            kind_codes[regulated] = at_codes[kind]
    return {kind.value: CategoricalColumn(kind_codes, REGULATION_VOCABS[kind]) for kind, kind_codes in codes.items()}


@dataclass(frozen=True)
class TravelRows:
    """フィーチャーごとの、生成が辿れる有向の行の数え。道路網は物理で辿れる向きの行を持ち、そのうち向きの通行禁止が自転車も塞ぐ行は、
    生成が辿らないので辿れる行に数えない（`travel_rows`）。"""

    #: 辿れる行のうち順方向（形の始点から終点）の行の数。
    along: np.ndarray
    #: 辿れる行の数。
    open: np.ndarray
    #: 物理で辿れる行の数。
    physical: np.ndarray
    #: 物理で辿れる行が全部塞がれたフィーチャーの、塞ぐ向きの通行禁止の名前の番号（`domain/hard_filters.py: HARD_FILTER_VOCAB`）。
    #: 塞がれていなければ0。
    closed: np.ndarray
    #: 物理で辿れる行（`feature_row_ranges`の範囲を順につないだ並び）ごとの、生成が辿れるか。
    open_rows: np.ndarray

    def directions(self) -> tuple[np.ndarray, np.ndarray]:
        """生成が形の順（始点から終点）に辿れるか・逆に辿れるか（どれかの区間がその向きに辿れれば真）。上下線の片側のように
        一方通行の材料が偽の道も、辿れる向きだけが真になる。"""
        return self.along > 0, self.along < self.open


def travel_rows(network: RoadNetwork, features: MapFeatures, at: datetime | None) -> TravelRows:
    """フィーチャー`features`の`TravelRows`。時刻`at`を渡せばその時刻に効く規制で、渡さなければ時刻で変わらない規制だけで
    塞がる行を決める（道路網の分類の材料の列は、時刻で変わらない規制の値を持つ）。"""
    start, stop = feature_row_ranges(network, features)
    physical = stop - start
    rows = range_positions(start, physical)
    owner = np.repeat(np.arange(len(start)), physical)
    codes = np.asarray(network.categorical_codes)[rows]
    columns: dict[str, CategoricalColumn] = {
        material_id: CategoricalColumn(codes[:, i], vocab) for i, (material_id, vocab)
        in enumerate(zip(network.categorical_ids, network.categorical_vocab, strict=True))
        if material_id in DIRECTED_REGULATION_MATERIALS}
    if at is not None:
        columns |= _regulation_at(network, rows, {RegulationKind(material_id): column
                                                  for material_id, column in columns.items()}, at)
    blocking = directed_filter_column(ColumnsOrEmpty(columns, len(rows), EMPTY_ROAD_CLASSES), len(rows)).codes
    open_rows = blocking == 0
    open_count = np.bincount(owner[open_rows], minlength=len(start))
    closed = np.full(len(start), np.iinfo(np.int16).max, dtype=np.int16)
    np.minimum.at(closed, owner, blocking)
    return TravelRows(along=np.bincount(owner[open_rows], weights=np.asarray(network.edge_forward)[rows[open_rows]],
                                        minlength=len(start)),
                      open=open_count, physical=physical,
                      closed=np.where((open_count == 0) & (physical > 0), closed, 0).astype(np.int16), open_rows=open_rows)


def materials_at(materials: FeatureMaterials, travel: TravelRows) -> FeatureMaterials:
    """区間ごとのフィーチャーの材料`materials`（`feature_materials`）の一方通行の材料（時刻で変わらない規制だけを読む）を、
    `travel`の時刻の値にしたもの（片向きの行だけが塞がれた区間を一方通行に足す。`domain/road_network_build.py: blocked_one_way`）。
    道路網が一方通行の材料を持たなければそのまま。"""
    if ONEWAY not in materials.columns:
        return materials
    oneway = np.asarray(materials.columns[ONEWAY])
    at_value = np.where(blocked_one_way(travel.physical, travel.physical - travel.open), 1, oneway).astype(oneway.dtype)
    return FeatureMaterials(feature_keys=materials.feature_keys, columns={**materials.columns, ONEWAY: at_value})


def _one_way(travel: TravelRows, oneway: MaterialColumn, filtered: np.ndarray) -> CategoricalColumn:
    """区間ごとに、生成が辿れる向き（辿れる行が順方向の行だけなら`ONE_WAY_ALONG`、逆向きだけなら`ONE_WAY_AGAINST`）。
    一方通行の材料`oneway`が真の区間だけに付け（上下線の片側は材料が偽）、0次ハードフィルタの区間（`filtered`。生成が辿らない）
    には付けない。"""
    one_way = (np.asarray(oneway) == 1) & ~filtered & (travel.open > 0)
    codes = np.where(one_way & (travel.along == travel.open), 1,
                     np.where(one_way & (travel.along == 0), 2, 0)).astype(np.int16)
    return CategoricalColumn(codes, (None, ONE_WAY_ALONG, ONE_WAY_AGAINST))


def _columns_at(network: RoadNetwork, edges: MapFeatures, at: datetime | None,
                materials: FeatureMaterials) -> dict[str, MaterialColumn]:
    """区間ごとのフィーチャー`edges`の材料`materials`（`feature_materials`）の、規制の種類の材料を時刻`at`の値にした列（Noneなら
    時刻で変わらない規制だけのまま）。"""
    columns = dict(materials.columns)
    if at is not None:
        columns |= _regulation_at(network, edges.shape_rows, {
            kind: column for kind in RegulationKind if isinstance(column := columns.get(kind.value), CategoricalColumn)}, at)
    return columns


def _hard_filters(columns: Mapping[str, MaterialColumn], n: int, travel: TravelRows) -> CategoricalColumn:
    """区間ごとのフィーチャーの、当たる0次ハードフィルタの名前（事実の列`columns`は`_columns_at`の時刻のもの、辿れる行`travel`も
    同じ時刻のもの）。物理で辿れる向きを全部塞がれた区間は、塞ぐ向きの通行禁止の名前。"""
    prohibited = hard_filter_column(columns, n)
    return CategoricalColumn(np.where(prohibited.codes == 0, travel.closed, prohibited.codes).astype(np.int16),
                             prohibited.vocab)


def road_layer_columns(network: RoadNetwork, edges: MapFeatures, definitions: RoadClassDefinitions, at: datetime | None,
                       materials: FeatureMaterials, travel: TravelRows) -> dict[str, CategoricalColumn]:
    """区間ごとのフィーチャー`edges`（材料`materials`は`feature_materials`、辿れる行`travel`は`travel_rows`の時刻`at`のもの）の、
    地図の線の層のid（`domain/road_classes.py: layer_columns`）と当たる0次ハードフィルタの名前（`domain/hard_filters.py:
    HARD_FILTER_PROPERTY`）と生成が辿れる向き（`ONE_WAY_PROPERTY`）と
    道の種別（`HIGHWAY_PROPERTY`）→区間ごとの値の列。時刻`at`を渡すと、規制の当たる区間の区分と0次ハードフィルタと辿れる向きは
    その時刻に効く規制で決める（渡さなければ、時刻で変わらない規制だけが効く）。区分は一方通行の材料の一日中の値で決め、時刻の値は
    辿れる向きにだけ使う。物理で辿れる向きを全部塞がれた区間は、塞ぐ向きの通行禁止を0次ハードフィルタの名前に
    載せる。"""
    n = len(materials)
    columns = _columns_at(network, edges, at, materials)
    facts = ColumnsOrEmpty(columns, n, definitions)
    classified = ColumnsOrEmpty({**columns, **class_columns(definitions, facts, n)}, n, definitions)
    filters = _hard_filters(facts, n, travel)
    return {
        **layer_columns(definitions, classified),
        HARD_FILTER_PROPERTY: filters,
        # 材料`highway`は分類の材料（`domain/material_catalog.py: MATERIAL_CATALOG`）。
        HIGHWAY_PROPERTY: cast(CategoricalColumn, classified[HIGHWAY]),
        ONE_WAY_PROPERTY: _one_way(travel, ColumnsOrEmpty(materials_at(materials, travel).columns, n, definitions)[ONEWAY],
                                   filters.codes != 0),
    }


def layer_codes(layers: dict[str, CategoricalColumn]) -> np.ndarray:
    """地図の線の層の値の列`layers`（`road_layer_columns`）の、区間ごとの値の行（`map_features`へ渡す）。"""
    return np.column_stack([column.codes for column in layers.values()])


def layer_values_at(layers: dict[str, CategoricalColumn], edge: int) -> dict[str, str]:
    """地図の線の層の値の列`layers`の、区間`edge`の層のid→値（値の無い層は載せない）。"""
    return {layer: value for layer, column in layers.items() if (value := column.value_at(edge)) is not None}


def road_surface_features(network: RoadNetwork, z: int, rows: np.ndarray, definitions: RoadClassDefinitions,
                          at: datetime | None) -> tuple[MapFeatures, dict[str, dict[str, str]]]:
    """区間の行`rows`の区間の、ズーム`z`の路面タイルのフィーチャー（地図の線の層の値（`road_layer_columns`。時刻`at`）が全部
    同じ隣り合う区間をつないだもの）と、鍵→層のid→値（値の無いフィーチャーは鍵ごと載せない）。タイルの地物の鍵をタイルどうしで
    突き合わせる読み手は無いので、タイルに掛かる区間だけでつなぐ（タイルの端で切れる）。"""
    edges, touched = map_edges(network, z, rows, definitions, whole_ways=False)
    layers = road_layer_columns(network, edges, definitions, at, feature_materials(network, edges.keys, edges.shape_rows),
                                travel_rows(network, edges, at))
    features, first = map_features(edges, touched, layer_codes(layers))
    values = {key: row for key, edge in zip(features.keys, first.tolist(), strict=True) if (row := layer_values_at(layers, edge))}
    return features, values


def road_surface_tile(network: RoadNetwork, z: int, rows: np.ndarray, definitions: RoadClassDefinitions,
                      at: datetime | None) -> tuple[tuple[str, ...], list[bytes], Mapping[str, Mapping[str, str | float]]]:
    """区間の行`rows`（タイルに掛かる区間）の、ズーム`z`の路面タイルのフィーチャー（`road_surface_features`）と曲がる所の禁止の
    標識（`domain/turn_signs.py: turn_sign_features`。時刻`at`）の、鍵と形（線か点。経度・緯度の WKB）と、鍵→プロパティ→値。
    標識は、持ちの印（`drawn_regulation_variant`）と同じく、そのズームで描く区間の中から作る。"""
    features, layer_values = road_surface_features(network, z, rows, definitions, at)
    sign_keys, sign_shapes, sign_values = turn_sign_features(network, z, drawn_rows(network, z, rows, definitions), at)
    return ((*features.keys, *sign_keys), shapely.to_wkb(feature_lines(network, features)).tolist() + sign_shapes,
            {**layer_values, **sign_values})


class RoadInspection(StrictModel):
    """道の窓（地図の道を押すと出る）。押した道の一次属性（OSMのタグ）と、押したフィーチャーの道の事実（区間が道路網に無ければ
    None）。"""

    highway: str
    tags: dict[str, str]
    section: SectionFacts | None


def feature_rows(network: RoadNetwork, key: str) -> list[int] | None:
    """鍵`key`（`feature_key_of`）の区間の行を、道を走れる向きに並べたもの。両向きに走れれば道の向き（OSMの点の順）、一方通行の
    逆向きにしか走れなければ逆向きの行を道の逆の順に。鍵の形が違うか、範囲の区間が配列に無いか、両方の向きが混ざればNone。
    鍵は区間の番号の上限まで範囲を書けるので、無い区間に当たったらその向きを読むのをやめる（引く数を道の区間の数で抑える）。"""
    parsed = parse_feature_key(key)
    if parsed is None:
        return None
    way, first, last = parsed
    segments = range(first, last + 1)
    for forward, order in ((True, segments), (False, reversed(segments))):
        rows: list[int] = []
        for segment in order:
            row = edge_row_of(network, way, segment, forward)
            if row is None:
                break
            rows.append(row)
        else:
            return rows
    return None


def feature_section(network: RoadNetwork, rows: list[int], classes: SegmentClassReader) -> SectionFacts:
    """区間の行`rows`（`feature_rows`）をつないだ道の事実。ルートの区間と同じ部品（`domain/route.py: facts_of_edges`・
    `merge_section_facts`）で作る。道の区分は、区間の行を昇順に切り出した`classes`から、時刻で変わる規制を見込まずに読む。
    台帳の写しの規制は、区間に当たったものを向きによらず全部出す。
    走る向きが決まらないので、続く坂は登りと下りのうち急なほうの大きさ（`domain/route.py: steepest_grade_percent`）にする。"""
    edges = [lean_edge_at(network, row) for row in rows]
    geometry, offsets, distances = concat_edge_geometries(edges)
    position = {row: index for index, row in enumerate(classes.road.rows.tolist())}
    elevations = [elevation_attribute(network, row, edge.edge_id) for row, edge in zip(rows, edges, strict=True)]
    facts = merge_section_facts(facts_of_edges(
        edges, (geometry["coordinates"], distances, offsets), elevations,
        [classes.values_at(position[row], None) for row in rows], regulation_notes_along(network, rows, directed=False),
    ))
    steepest = [grade for elevation in elevations if (grade := steepest_grade_percent(elevation)) is not None]
    return facts.model_copy(update={"sustained_gradient_percent": max(steepest, default=None)})

"""地図のフィーチャー（路面タイルの`feature_key`の単位。区間で塗るズームは区間、それより引いたズームは道1本）の選び方と形と、
道路網の配列の行と材料と、地図の線の層の値。路面タイル・レンズ・押した所の道・派生データベースの書き出しは、どれもここで選んだ
フィーチャーを読み、単位の決め方を別に持たない。

材料は道の向き（形の始点から終点）に走った値にそろえる（`domain/road_network_build.py: along_way`）。区間のフィーチャーは
区間の一番若い行（順方向の行。逆向きにしか走れない一方通行は逆向きの行）、道1本のフィーチャーは道の値の行
（`RoadNetwork`の`way_*`）を読む。
"""

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import cast
from datetime import datetime

import numpy as np
import shapely

from app.domain.attributes import CategoricalColumn, MaterialColumn
from app.domain.feature_materials import FeatureMaterials
from app.domain.geo import KM_PER_DEGREE_LATITUDE, degrees_covering_m, km_per_degree_longitude, to_degrees
from app.domain.graph import edge_feature_key
from app.domain.material_catalog import HIGHWAY, ONEWAY
from app.domain.hard_filters import HARD_FILTER_PROPERTY, hard_filter_column, hard_filtered
from app.domain.legal_rules import SLOW_ZONE_KEY
from app.domain.road_classes import (
    EMPTY_ROAD_CLASSES,
    RoadClassDefinitions,
    class_columns,
    class_material_id,
    layer_columns,
)
from app.domain.region import EDGE_UNIT_MIN_ZOOM, ROAD_SURFACE_TILE_HIGHWAYS
from app.domain.search_graph import range_positions
from app.domain.road_network import RoadNetwork, edge_key, key_row_ranges, positions_in, rows_in_bbox
from app.domain.road_network_build import along_way
from app.domain.search_graph import EDGE_VALUE_DTYPE
from app.domain.search_materials import ColumnsOrEmpty
from app.domain.timed_regulations import regulation_codes_at
from app.domain.traffic_regulation import BICYCLE_PROHIBITED, DIRECTED_REGULATION_KINDS, REGULATION_VOCABS, RegulationKind


#: 路面タイルが、一方通行の道に生成が辿れる向きを載せるプロパティと、その値（形の始点から終点の向きだけか、逆向きだけか）。
#: 地図の線の層のid（英小文字・数字・`_`）と重ならないよう`-`を含める。
ONE_WAY_PROPERTY = "one-way"
ONE_WAY_ALONG = "along"
ONE_WAY_AGAINST = "against"
#: 路面タイルが、道の種別（OSMの`highway`の値。材料`highway`）を載せるプロパティ。地図はこれで背景の地図が描く道の幅を引く。
HIGHWAY_PROPERTY = "osm-highway"


@dataclass(frozen=True)
class MapFeatures:
    """地図のフィーチャーの並び（鍵と、道・区間の番号。道1本のフィーチャーの区間の番号はNone）と、形を組む区間の行。"""

    keys: tuple[str, ...]
    way_ids: tuple[int, ...]
    segment_indexes: tuple[int | None, ...]
    #: 形を組む区間の一番若い行（フィーチャーの順。道1本のフィーチャーはその道の全区間を区間の順に）と、行ごとのフィーチャーの添字。
    shape_rows: np.ndarray
    shape_owner: np.ndarray

    def __len__(self) -> int:
        return len(self.keys)

    def take(self, picked: Sequence[int]) -> "MapFeatures":
        """フィーチャーの添字`picked`の順に並べたもの。"""
        at = np.asarray(picked, dtype=np.int64)
        start = np.searchsorted(self.shape_owner, at, side="left")
        counts = np.searchsorted(self.shape_owner, at, side="right") - start
        return MapFeatures(tuple(self.keys[i] for i in picked), tuple(self.way_ids[i] for i in picked),
                           tuple(self.segment_indexes[i] for i in picked), self.shape_rows[range_positions(start, counts)],
                           np.repeat(np.arange(len(at), dtype=np.int64), counts))


def map_features(network: RoadNetwork, z: int, rows: np.ndarray) -> MapFeatures:
    """区間の行`rows`（どちらの向きの行でもよい）の区間を含むフィーチャー（区間の順）。ズーム`z`が`EDGE_UNIT_MIN_ZOOM`以上なら
    区間、それより引いたズームは道1本（範囲の外の区間も含めた道の全区間。どのタイルから見ても道1本の形と値が同じ）。
    `ROAD_SURFACE_TILE_HIGHWAYS`に載るズームは、そこに書いた道の種別の道だけ。"""
    first = network.edge_first_rows
    starts = np.unique(first[np.searchsorted(first, np.asarray(rows, dtype=np.int64), side="right") - 1])
    way_of_row = np.asarray(network.edge_way_id)
    if z >= EDGE_UNIT_MIN_ZOOM:
        ways, segments = way_of_row[starts].tolist(), np.asarray(network.edge_segment)[starts].tolist()
        return MapFeatures(tuple(edge_feature_key(way, segment) for way, segment in zip(ways, segments, strict=True)),
                           tuple(ways), tuple(segments), starts, np.arange(len(starts), dtype=np.int64))
    ways = np.unique(way_of_row[starts])
    if (drawn := ROAD_SURFACE_TILE_HIGHWAYS.get(z)) is not None:
        ways = ways[_has_highway(network, ways, drawn)]
    start, stop = _row_ranges(network, ways, np.full(len(ways), -1, dtype=np.int64))
    low, high = np.searchsorted(first, start), np.searchsorted(first, stop)
    return MapFeatures(tuple(str(way) for way in ways.tolist()), tuple(ways.tolist()), (None,) * len(ways),
                       first[range_positions(low, high - low)], np.repeat(np.arange(len(ways), dtype=np.int64), high - low))


def drawn_rows(network: RoadNetwork, z: int, rows: np.ndarray) -> np.ndarray:
    """区間の行`rows`のうち、ズーム`z`の路面タイルが描く道（`ROAD_SURFACE_TILE_HIGHWAYS`）の行。"""
    if (drawn := ROAD_SURFACE_TILE_HIGHWAYS.get(z)) is None:
        return rows
    return rows[_has_highway(network, np.asarray(network.edge_way_id)[rows], drawn)]


def _has_highway(network: RoadNetwork, ways: np.ndarray, highways: tuple[str, ...]) -> np.ndarray:
    """道の番号`ways`ごとに、道の種別（材料`highway`）が`highways`のどれかか。道の値の行が無い道は種別が分からないので外す。"""
    column = network.categorical_ids.index(HIGHWAY)
    picked = np.isin(np.asarray(network.categorical_vocab[column], dtype=object), highways)
    rows = positions_in(np.asarray(network.way_osm_id), ways)
    return (rows >= 0) & picked[network.way_categorical_codes[np.maximum(rows, 0), column]]


def map_features_in(network: RoadNetwork, z: int, min_lon: float, min_lat: float, max_lon: float,
                    max_lat: float) -> MapFeatures:
    """区間の形の外接矩形が範囲に重なる区間を含む、ズーム`z`のフィーチャー（`map_features`）。"""
    return map_features(network, z, rows_in_bbox(network, min_lon, min_lat, max_lon, max_lat))


def _feature_points(network: RoadNetwork, features: MapFeatures) -> tuple[np.ndarray, np.ndarray]:
    """フィーチャーの形の点の位置（`shape_lon_e7`・`shape_lat_e7`の中。フィーチャーの順に、道の順方向に）と、点ごとのフィーチャーの添字。"""
    counts = np.asarray(network.edge_shape_points, dtype=np.int64)[features.shape_rows]
    points = range_positions(np.asarray(network.edge_shape_start)[features.shape_rows], counts)
    return points, np.repeat(features.shape_owner, counts)


def feature_lines(network: RoadNetwork, features: MapFeatures) -> np.ndarray:
    """フィーチャーごとの線（経度・緯度、道の順方向。道1本のフィーチャーは区間の形を区間の順につないだもの）の LineString の列。"""
    if not len(features):
        return np.empty(0, dtype=object)
    points, owner = _feature_points(network, features)
    return np.asarray(shapely.linestrings(np.column_stack([to_degrees(network.shape_lon_e7[points]),
                                                           to_degrees(network.shape_lat_e7[points])]),
                                          indices=owner))


def routable_features(network: RoadNetwork, features: MapFeatures) -> MapFeatures:
    """フィーチャー`features`のうち、0次ハードフィルタに当たらない（生成が通りうる）もの。時刻で変わる事実は、時刻で変わらない
    規制だけで見る。レンズと押した道は、生成が通らない道の値を出さない（路面タイルは通れない道の印を描くので絞らない）。"""
    materials = feature_materials(network, features.keys, *feature_rows(network, features.way_ids, features.segment_indexes))
    n = len(materials)
    return features.take(np.flatnonzero(~hard_filtered(ColumnsOrEmpty(materials.columns, n, EMPTY_ROAD_CLASSES), n)).tolist())


def map_features_near(network: RoadNetwork, z: int, lon: float, lat: float, radius_m: float, limit: int) -> MapFeatures:
    """押した所`(lon, lat)`から`radius_m`以内の、ズーム`z`の生成が通りうるフィーチャー（`routable_features`）を、近い順（同じ距離は
    鍵の順）に`limit`本。距離は、押した所
    の緯度で経度を縮めた平面の地面の m で測る（半径は指の幅ほどなので、地球の丸みは距離を変えない）。"""
    reach = degrees_covering_m(radius_m)
    features = routable_features(network, map_features_in(network, z, lon - reach, lat - reach, lon + reach, lat + reach))
    if not len(features):
        return features
    points, owner = _feature_points(network, features)
    # 押した所を原点にした地面の m の線。
    lines = shapely.linestrings((to_degrees(network.shape_lon_e7[points]) - lon) * km_per_degree_longitude(lat) * 1000.0,
                                (to_degrees(network.shape_lat_e7[points]) - lat) * KM_PER_DEGREE_LATITUDE * 1000.0, indices=owner)
    nearest = np.asarray(shapely.distance(lines, shapely.Point(0.0, 0.0)))
    within = np.flatnonzero(nearest <= radius_m).tolist()
    return features.take(sorted(within, key=lambda feature: (nearest[feature], features.keys[feature]))[:limit])


def _ids(way_ids: Iterable[int], segment_indexes: Iterable[int | None]) -> tuple[np.ndarray, np.ndarray]:
    """道の番号と区間番号の列（区間番号の無い道1本のフィーチャーは-1）。"""
    return (np.fromiter(way_ids, dtype=np.int64),
            np.array([-1 if segment is None else segment for segment in segment_indexes], dtype=np.int64))


def feature_row_ranges(network: RoadNetwork, way_ids: Iterable[int],
                       segment_indexes: Iterable[int | None]) -> tuple[np.ndarray, np.ndarray]:
    """フィーチャー（区間番号の無いものは道1本）ごとの、有向の区間の行の範囲`[始まり, 終わり)`。区間のフィーチャーはその区間の
    両向きの行（順方向の行が先）、道1本のフィーチャーは道の全区間の行。配列に行が無ければ空の範囲。"""
    ways, segments = _ids(way_ids, segment_indexes)
    return _row_ranges(network, ways, segments)


def _row_ranges(network: RoadNetwork, ways: np.ndarray, segments: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """区間（`segments`が0以上）か道1本（-1）ごとの、有向の区間の行の範囲（`feature_row_ranges`）。"""
    low = edge_key(ways, np.maximum(segments, 0))
    return key_row_ranges(network, low, np.where(segments >= 0, low + 1, edge_key(ways + 1, np.zeros_like(ways))))


def feature_rows(network: RoadNetwork, way_ids: Iterable[int],
                 segment_indexes: Iterable[int | None]) -> tuple[np.ndarray, np.ndarray]:
    """フィーチャー（区間番号の無いものは道1本）ごとの、区間の一番若い行と道の値の行（どちらも無ければ-1）。区間のフィーチャーは
    道の値の行を、道1本のフィーチャーは区間の行を-1にする。"""
    ways, segments = _ids(way_ids, segment_indexes)
    start, stop = _row_ranges(network, ways, segments)
    is_edge = segments >= 0
    return (np.where(is_edge & (stop > start), start, -1),
            np.where(is_edge, -1, positions_in(np.asarray(network.way_osm_id), ways)))


#: 向きを持つ規制の種類の材料のid。
_DIRECTED_MATERIALS = frozenset(kind.value for kind in DIRECTED_REGULATION_KINDS)


def feature_materials(network: RoadNetwork, keys: tuple[str, ...], edge_rows: np.ndarray,
                      way_rows: np.ndarray) -> FeatureMaterials:
    """フィーチャーの鍵`keys`と同じ並びの、区間の行`edge_rows`か道の値の行`way_rows`（`feature_rows`）の、道の向きに走った
    材料。どちらも無いフィーチャーは値を持たない。向きを持つ規制の種類の材料は、向きごとに値が違い、フィーチャーの1つの値に
    ならないので持たない（その向きを辿れないことは`travel_directions`が出す）。"""
    edge_rows, way_rows = np.asarray(edge_rows, dtype=np.int64), np.asarray(way_rows, dtype=np.int64)
    on_edge, on_way = edge_rows >= 0, way_rows >= 0
    rows = edge_rows[on_edge]
    # 探索と同じ型で持つ（道の向きへ読み替えた値も、探索が同じ区間に持つ値と同じ桁に丸める）。
    numeric = np.full((len(keys), len(network.numeric_ids)), np.nan, dtype=EDGE_VALUE_DTYPE)
    for column, material_id in enumerate(network.numeric_ids):
        numeric[on_edge, column] = along_way(material_id, network.numeric_values[rows, column], network.edge_forward[rows],
                                             network.elevation_loss_m[rows], network.distance_m[rows])
    numeric[on_way] = network.way_numeric_values[way_rows[on_way]]
    codes = np.zeros((len(keys), len(network.categorical_ids)), dtype=np.int16)
    codes[on_edge] = network.categorical_codes[rows]
    codes[on_way] = network.way_categorical_codes[way_rows[on_way]]
    columns: dict[str, MaterialColumn] = {
        **{material_id: numeric[:, i] for i, material_id in enumerate(network.numeric_ids)},
        **{material_id: CategoricalColumn(codes[:, i], vocab)
           for i, (material_id, vocab) in enumerate(zip(network.categorical_ids, network.categorical_vocab, strict=True))
           if material_id not in _DIRECTED_MATERIALS},
    }
    return FeatureMaterials(feature_keys=keys, columns=columns)


def _regulation_at(network: RoadNetwork, way_ids: Sequence[int], segment_indexes: Sequence[int | None],
                   columns: dict[RegulationKind, CategoricalColumn], at: datetime) -> dict[str, CategoricalColumn]:
    """フィーチャーごとの規制の種類ごとの材料の列`columns`を、時刻`at`の値へ置き換えた列（鍵は材料のid）。区間のフィーチャーは
    その区間の値、道1本のフィーチャーは配列を作るときと同じく、値ごとの区間の長さの和が一番長い値（`domain/road_network_build.py`）。"""
    start, stop = feature_row_ranges(network, way_ids, segment_indexes)
    codes = {kind: np.array([REGULATION_VOCABS[kind].index(value) for value in column.vocab], dtype=np.int16)[column.codes]
             for kind, column in columns.items()}
    # フィーチャーの区間ごとの一番若い行（区間のフィーチャーは1行、道1本のフィーチャーは道の区間の数）。
    first = network.edge_first_rows
    low, high = np.searchsorted(first, start), np.searchsorted(first, stop)
    rows, owner = first[range_positions(low, high - low)], np.repeat(np.arange(len(start)), high - low)
    touched = np.unique(owner[np.asarray(network.edge_regulation_count)[rows] > 0])
    if len(touched):
        kept = np.isin(owner, touched)
        rows, owner = rows[kept], owner[kept]
        at_codes = regulation_codes_at(network, rows, at)
        for kind, kind_codes in codes.items():
            lengths = np.zeros((len(start), len(REGULATION_VOCABS[kind])))
            np.add.at(lengths, (owner, at_codes[kind]), np.asarray(network.distance_m)[rows])
            lengths[:, 0] = 0.0
            kind_codes[touched] = np.where(lengths[touched].max(axis=1) > 0, np.argmax(lengths[touched], axis=1), 0)
    return {kind.value: CategoricalColumn(kind_codes, REGULATION_VOCABS[kind]) for kind, kind_codes in codes.items()}


def _forward_rows(network: RoadNetwork, way_ids: Sequence[int],
                  segment_indexes: Sequence[int | None]) -> tuple[np.ndarray, np.ndarray]:
    """フィーチャーごとの、生成が辿れる有向の行のうち順方向（形の始点から終点）の行の数と、辿れる行の数。道路網は物理で辿れる向きの
    行を持ち、そのうち時刻で変わらず向きを持つ規制が自転車も塞ぐ行は、生成が辿らないので数えない。"""
    start, stop = feature_row_ranges(network, way_ids, segment_indexes)
    rows = range_positions(start, stop - start)
    owner = np.repeat(np.arange(len(start)), stop - start)
    open_rows = ~_blocked_by_directed_regulations(network, rows)
    rows, owner = rows[open_rows], owner[open_rows]
    return (np.bincount(owner, weights=np.asarray(network.edge_forward)[rows], minlength=len(start)),
            np.bincount(owner, minlength=len(start)))


def _blocked_by_directed_regulations(network: RoadNetwork, rows: np.ndarray) -> np.ndarray:
    """行`rows`ごとに、時刻で変わらず向きを持つ規制が自転車も塞ぐか（道路網の分類の材料の列は、時刻で変わらない規制の値を持つ）。"""
    blocked = np.zeros(len(rows), dtype=bool)
    for kind in DIRECTED_REGULATION_KINDS:
        if kind.value in network.categorical_ids:
            column = network.categorical_ids.index(kind.value)
            prohibited = network.categorical_vocab[column].index(BICYCLE_PROHIBITED)
            blocked |= np.asarray(network.categorical_codes)[rows, column] == prohibited
    return blocked


def travel_directions(network: RoadNetwork, features: MapFeatures) -> tuple[np.ndarray, np.ndarray]:
    """フィーチャーごとに、生成が形の順（始点から終点）に辿れるか・逆に辿れるか。道1本のフィーチャーは、どれかの区間がその向きに
    辿れれば真。上下線の片側のように一方通行の材料が偽の道も、辿れる向きだけが真になる。"""
    along, counts = _forward_rows(network, features.way_ids, features.segment_indexes)
    return along > 0, along < counts


def _one_way(network: RoadNetwork, way_ids: Sequence[int], segment_indexes: Sequence[int | None], oneway: MaterialColumn,
             filtered: np.ndarray) -> CategoricalColumn:
    """フィーチャーごとに、生成が辿れる向き（道路網の配列の有向の行が全部順方向なら`ONE_WAY_ALONG`、全部逆向きなら
    `ONE_WAY_AGAINST`）。一方通行の材料が真の道だけに付け（上下線の片側は材料が偽）、0次ハードフィルタの道（`filtered`。生成が
    辿らない）と、向きの混ざる道1本には付けない。"""
    along, counts = _forward_rows(network, way_ids, segment_indexes)
    one_way = (np.asarray(oneway) == 1) & ~filtered & (counts > 0)
    codes = np.where(one_way & (along == counts), 1, np.where(one_way & (along == 0), 2, 0)).astype(np.int16)
    return CategoricalColumn(codes, (None, ONE_WAY_ALONG, ONE_WAY_AGAINST))


def road_layer_values(network: RoadNetwork, feature_keys: Sequence[str], way_ids: Sequence[int],
                      segment_indexes: Sequence[int | None], definitions: RoadClassDefinitions,
                      at: datetime | None) -> dict[str, dict[str, str]]:
    """フィーチャー（鍵と、道・区間の番号。道1本のフィーチャーの区間の番号はNone）の鍵→地図の線の層のid
    （`domain/road_classes.py: layer_columns`）と当たる0次ハードフィルタの名前（`domain/hard_filters.py: HARD_FILTER_PROPERTY`）と
    徐行の区分（`domain/legal_rules.py: SLOW_ZONE_KEY`）と
    生成が辿れる向き（`ONE_WAY_PROPERTY`）と道の種別（`HIGHWAY_PROPERTY`）→値。値の無い層は載せず、値の無いフィーチャーは鍵ごと
    載せない。時刻`at`を渡すと、規制の当たる道の区分と0次ハードフィルタはその時刻に効く規制で決める（渡さなければ、時刻で変わらない
    規制だけが効く）。"""
    edge_rows, way_rows = feature_rows(network, way_ids, segment_indexes)
    materials = feature_materials(network, tuple(feature_keys), edge_rows, way_rows)
    n = len(materials)
    regulated = {kind: column for kind in RegulationKind
                 if isinstance(column := materials.columns.get(kind.value), CategoricalColumn)}
    if at is not None and regulated:
        materials = FeatureMaterials(feature_keys=materials.feature_keys, columns={
            **materials.columns, **_regulation_at(network, way_ids, segment_indexes, regulated, at)})
    facts = ColumnsOrEmpty(materials.columns, n, definitions)
    columns = ColumnsOrEmpty({**materials.columns, **class_columns(definitions, facts, n)}, n, definitions)
    filters = hard_filter_column(columns, n)
    layers = {
        **layer_columns(definitions, columns),
        HARD_FILTER_PROPERTY: filters,
        # 徐行の区分（`domain/road_classes.py: SLOW_ZONES`）の区分の鍵。
        SLOW_ZONE_KEY: cast(CategoricalColumn, columns[class_material_id(SLOW_ZONE_KEY)]),
        # 材料`highway`は分類の材料（`domain/material_catalog.py: MATERIAL_CATALOG`）。
        HIGHWAY_PROPERTY: cast(CategoricalColumn, columns[HIGHWAY]),
        ONE_WAY_PROPERTY: _one_way(network, way_ids, segment_indexes, columns[ONEWAY], filters.codes != 0),
    }
    out: dict[str, dict[str, str]] = {}
    for row, key in enumerate(materials.feature_keys):
        if values := {layer: value for layer, column in layers.items() if (value := column.value_at(row)) is not None}:
            out[key] = values
    return out

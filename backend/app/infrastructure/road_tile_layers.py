"""道の線のタイル（`/api/region/road-tiles/{name}`）の宣言。系統の名前と配る一番引いたズームは`domain/map_display.py: RoadTileSource`が
持ち、ここはタイルの中のレイヤー名・時刻を読むか・焼き込みの形を足す。どの層を焼く口かは`services/region_service.py`が結び付ける。
"""

import inspect
from collections.abc import Mapping
from dataclasses import dataclass
from functools import cached_property
from types import MappingProxyType

from app.domain import hard_filters, regulation_reference, road_features, timed_regulations, traffic_regulation, turn_signs
from app.domain.geo import to_degrees, turn_deg
from app.domain.legal_rules import DIRECTED_PROHIBITED_RULES, PROHIBITED_RULES
from app.domain.map_display import (
    FOOTPATH_TILE, REGULATION_REFERENCE_TILE, ROAD_SURFACE_TILE, TRAFFIC_REGULATION_ATTRIBUTION, RoadTileSource,
)
from app.domain.primary_attributes import PRIMARY_ATTRIBUTES
from app.domain.region import DENSE_POINT_MIN_ZOOM, ROAD_SURFACE_ALL_WAYS_MIN_ZOOM, ROAD_SURFACE_TILE_HIGHWAYS, draws_dense_points
from app.domain.registry import TileKind
from app.domain.attributes import CategoricalColumn
from app.domain.road_classes import _class_column, class_columns, class_rows, layer_columns, selected_rows
from app.domain.road_conditions import _term_matches, conditions_match
from app.domain.road_network import RoadNetwork, edge_key, key_row_ranges, key_rows, positions_in, rows_in_bbox
from app.domain.road_network_build import blocked_one_way
from app.domain.search_graph import range_positions
from app.domain.search_materials import ColumnsOrEmpty
from app.infrastructure.cache_identity import shape_digest
from app.infrastructure.footpath_tile_sql import FOOTPATH_TILE_MVT_SQL
from app.infrastructure.point_tile_layers import POINT_TILE_LAYERS, check_point_tile_layers
from app.infrastructure.road_network_store import NETWORK_SHAPE
from app.infrastructure.road_tile_sql import REGULATION_REFERENCE_HITS_SQL, ROAD_SURFACE_TILE_MVT_SQL
from app.infrastructure.vector_tile import FOOTPATH_LAYER_NAME, REGULATION_REFERENCE_LAYER_NAME, ROAD_SURFACE_LAYER_NAME


@dataclass(frozen=True)
class RoadTileLayer:
    """道の線のタイル1つ。どの層も同じ配信と同じキャッシュで配る。"""

    tile: RoadTileSource
    #: タイルの中のレイヤー名（MapLibreのsource-layer）。空タイルもこの名前を名乗る。
    source_layer: str
    #: 出発の時刻を含む路面タイルのコマの印`frame`を読むか。読まない層は時刻によらず焼き、印を付けた要求を断る。
    timed: bool
    #: 焼き込むものの形（SQL・定数・値を引くコードの全文）。どれかが変わると、タイルの世代が変わる。
    baked: tuple[object, ...]
    #: その層を地図に出している間だけ出す出典（ルートと常設の表示には使わない出典）。無ければNone。
    attribution: str | None = None

    @property
    def name(self) -> TileKind:
        """配信のパス・キャッシュのパスに入る名前。"""
        return self.tile.name

    @property
    def min_zoom(self) -> int:
        return self.tile.min_zoom

    @cached_property
    def shape(self) -> str:
        """タイルの世代に入る形の署名。source-layer名を変えても鍵が変わる（古い名前のタイルを配らない）。"""
        return shape_digest(*self.baked, self.source_layer)


#: ズームごとに描く区間を道路網の配列から選ぶもの（`domain/road_features.py: drawn_rows`）。路面タイルと参考の層が同じ区間を描く。
_DRAWN_ROWS = (NETWORK_SHAPE, dict(ROAD_SURFACE_TILE_HIGHWAYS), ROAD_SURFACE_ALL_WAYS_MIN_ZOOM, *(inspect.getsource(code) for code in (
    road_features, edge_key, key_row_ranges, key_rows, range_positions, selected_rows, class_rows, conditions_match, _term_matches, CategoricalColumn.matches, ColumnsOrEmpty)))

#: 名前→道の線のタイル。
ROAD_TILE_LAYERS: Mapping[str, RoadTileLayer] = MappingProxyType({
    layer.name: layer
    for layer in (
        # 地図の線の層の値（道路網の配列の材料に道の区分を当てたもの）と、当たる0次ハードフィルタと、曲がる所の禁止の標識を焼く。
        RoadTileLayer(ROAD_SURFACE_TILE, ROAD_SURFACE_LAYER_NAME, timed=True, baked=(
            ROAD_SURFACE_TILE_MVT_SQL, PROHIBITED_RULES, DIRECTED_PROHIBITED_RULES, DENSE_POINT_MIN_ZOOM, *_DRAWN_ROWS, *(inspect.getsource(code) for code in (
                timed_regulations, traffic_regulation, hard_filters, turn_signs, draws_dense_points, turn_deg, to_degrees,
                rows_in_bbox, positions_in, class_columns, _class_column, layer_columns, blocked_one_way,
                *(RoadNetwork.__dict__[name].func for name in ("edge_first_rows", "turn_hit_rows")))))),
        # 警察の台帳の規制の当たりを、路面タイルと同じ区間に描く。
        RoadTileLayer(REGULATION_REFERENCE_TILE, REGULATION_REFERENCE_LAYER_NAME, timed=False, baked=(
            ROAD_SURFACE_TILE_MVT_SQL, REGULATION_REFERENCE_HITS_SQL, DENSE_POINT_MIN_ZOOM, *_DRAWN_ROWS,
            *(inspect.getsource(code) for code in (regulation_reference, traffic_regulation, draws_dense_points))),
            attribution=TRAFFIC_REGULATION_ATTRIBUTION),
        RoadTileLayer(FOOTPATH_TILE, FOOTPATH_LAYER_NAME, timed=False, baked=(FOOTPATH_TILE_MVT_SQL,)),
    )
})

check_point_tile_layers(POINT_TILE_LAYERS, PRIMARY_ATTRIBUTES, [layer.source_layer for layer in ROAD_TILE_LAYERS.values()])

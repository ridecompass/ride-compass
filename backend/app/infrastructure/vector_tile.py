from functools import cache

import mapbox_vector_tile

# レイヤー名とextentはPostGIS側のST_AsMVTと空タイルの生成の両方が読む。手で揃えると片方だけ変えたときに
# クライアントがレイヤーを見失う。
TILE_EXTENT = 4096
# PostGIS側の`ST_AsMVTGeom`がタイルの境の外に残す幅（`TILE_EXTENT`と同じタイル座標の単位）。
TILE_BUFFER = 256
ROAD_SURFACE_LAYER_NAME = "road_surface"
#: 地図のレンズのタイル（`services/lens_service.py: LensService.lens_tile`）のレイヤー名。
LENS_LAYER_NAME = "lens"

# 道のフィーチャーが材料の外に持つ列（役割→列名）。押した所に近い道の口は全部を、路面タイルは`feature_key`だけを持つ。
# 材料の列の名前は材料の`tile_property`が持つ。画面は生成物`region-tile-config.json`の`road_surface.properties`から引き、列名を持たない。
# - feature_key: フィーチャーの識別子（同じ道の続いた区間の範囲。`domain/graph.py: feature_key_of`）
# - way_id: 道の窓が道を引き直すosm_way_id
# - name・ref: 道路名・路線番号（表示専用の生値）
ROAD_FEATURE_PROPERTIES: dict[str, str] = {
    "feature_key": "feature_key",
    "way_id": "osm_way_id",
    "name": "name",
    "ref": "ref",
}


@cache
def encode_empty_tile(layer_name: str) -> bytes:
    """フィーチャを持たない空のMVT（カバレッジ外・DB障害時）。レイヤーそのものは名乗る。"""
    return mapbox_vector_tile.encode(
        [{"name": layer_name, "features": []}],
        default_options={"y_coord_down": True, "extents": TILE_EXTENT},
    )

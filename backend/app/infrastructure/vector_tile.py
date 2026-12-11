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
#: 地図の参考の層（警察の台帳の交通規制）のタイルのレイヤー名。
REGULATION_REFERENCE_LAYER_NAME = "regulation_reference"
#: 地図の歩行者用の道の層のタイルのレイヤー名。
FOOTPATH_LAYER_NAME = "footpaths"

@cache
def encode_empty_tile(layer_name: str) -> bytes:
    """フィーチャを持たない空のMVT（カバレッジ外・DB障害時）。レイヤーそのものは名乗る。"""
    return mapbox_vector_tile.encode(
        [{"name": layer_name, "features": []}],
        default_options={"y_coord_down": True, "extents": TILE_EXTENT},
    )

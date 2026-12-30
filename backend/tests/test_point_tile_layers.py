"""`infrastructure/point_tile_layers.py`——点のレイヤーの宣言と、そこから組み立てるもの。

確かめるのは、レイヤーの世代が自分のSQLとsource-layer名だけに従うこと。

ここで見ないもの:
- 焼き込むSQLが出す点 → `test_point_tiles.py`
- 配信（キャッシュ・空タイル・未知のレイヤーの404） → `test_region_service.py`・`test_region_routes.py`
"""

import dataclasses

from sqlalchemy import text

from app.infrastructure.point_tile_layers import POINT_TILE_LAYERS


def test_a_layers_generation_follows_only_its_own_sql_and_source_layer():
    """世代はレイヤーごとに独立している。1つのSQLを変えて作り直すとき、他のレイヤーのキャッシュを捨てない。
    source-layer名を変えたタイルを古い鍵で配ると、画面が新しい名前のレイヤーを見つけられない。"""
    layer = next(iter(POINT_TILE_LAYERS.values()))

    assert dataclasses.replace(layer, sql=text(f"{layer.sql.text} -- changed")).shape != layer.shape
    assert dataclasses.replace(layer, source_layer=f"{layer.source_layer}_renamed").shape != layer.shape

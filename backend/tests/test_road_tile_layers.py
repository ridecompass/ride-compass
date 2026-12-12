"""`infrastructure/road_tile_layers.py`——道の線のタイルの宣言が持つ世代（形の署名）。

確かめるのは、焼き込むものかsource-layer名が変わると、その層の世代が変わること（変わらないと、デプロイのあとも前の形で焼いた
タイルをディスクから配り続ける）。

ここで見ないもの:
- 世代ごとのディスクの掃除 → `test_region_tile_cache.py`
- 層ごとに焼く中身 → `test_region_service.py`・`test_footpath_tiles.py`
"""

import dataclasses
import importlib
from types import MappingProxyType

import pytest

from app.domain import region
from app.infrastructure import road_tile_layers


def test_renaming_the_source_layer_changes_the_generation():
    """source-layer名を変えたタイルを古い鍵で配ると、画面が新しい名前のレイヤーを見つけられない。"""
    layer = road_tile_layers.ROAD_TILE_LAYERS["footpath"]

    assert dataclasses.replace(layer, source_layer=f"{layer.source_layer}_renamed").shape != layer.shape


def test_the_road_surface_generation_changes_when_the_roads_drawn_per_zoom_change():
    """ズームごとに描く道の種別を変えると、路面タイルの世代が変わる。変わらないと、表を変えたデプロイが前の表で焼いたタイルを
    配り続ける。"""
    before = road_tile_layers.ROAD_TILE_LAYERS["road_surface"].shape
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(region, "ROAD_SURFACE_TILE_HIGHWAYS", MappingProxyType(
            {**region.ROAD_SURFACE_TILE_HIGHWAYS, 10: (*region.ROAD_SURFACE_TILE_HIGHWAYS[10], "unclassified")}))
        changed = importlib.reload(road_tile_layers).ROAD_TILE_LAYERS["road_surface"].shape
    importlib.reload(road_tile_layers)

    assert changed != before
    assert road_tile_layers.ROAD_TILE_LAYERS["road_surface"].shape == before

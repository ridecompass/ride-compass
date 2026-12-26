"""`infrastructure/point_tile_layers.py`——点のレイヤーの宣言と、そこから組み立てるもの。

確かめるのは、点の一次属性を配らない・source-layer名が重なる宣言を断ること（`check_point_tile_layers`へ架空の宣言を渡す。
本番の宣言は読み込みの時点でこれを通る）。

ここで見ないもの:
- 焼き込むSQLが出す点 → `test_point_tiles.py`
- 配信（キャッシュ・空タイル・未知のレイヤーの404） → `test_region_service.py`・`test_region_routes.py`
"""


import pytest
from sqlalchemy import text

from app.domain.registry import PrimaryAttributeSpec
from app.infrastructure.point_tile_layers import PointTileLayer, check_point_tile_layers
from app.infrastructure.road_tile_layers import ROAD_TILE_LAYERS


def _layer(name="poi", source_layer="points") -> PointTileLayer:
    return PointTileLayer(name=name, source_layer=source_layer, sql=text("SELECT 1"))


_POINT = PrimaryAttributeSpec(attr_id="p", label="点", geometry="point", tile_kind="poi")
_ROAD_SOURCE_LAYERS = [layer.source_layer for layer in ROAD_TILE_LAYERS.values()]


@pytest.mark.parametrize(
    ("layers", "attributes"),
    [
        pytest.param({"accident": _layer("accident")}, (_POINT,), id="点の属性が指す系統が無い"),
        *(pytest.param({"poi": _layer(source_layer=layer.source_layer)}, (), id=f"道の区間の線のタイル{name}と同じsource-layer名")
          for name, layer in ROAD_TILE_LAYERS.items()),
        pytest.param({"poi": _layer(), "accident": _layer("accident")}, (), id="点のレイヤーどうしで同じsource-layer名"),
    ],
)
def test_layers_that_do_not_serve_points_one_way_are_refused(layers, attributes):
    with pytest.raises(ValueError):
        check_point_tile_layers(layers, attributes, _ROAD_SOURCE_LAYERS)

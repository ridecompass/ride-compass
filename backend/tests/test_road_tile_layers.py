"""`infrastructure/road_tile_layers.py`——道の線のタイルの宣言が持つ世代（形の署名）。

確かめるのは、焼き込むものかsource-layer名が変わると、その層の世代が変わること（変わらないと、デプロイのあとも前の形で焼いた
タイルをディスクから配り続ける）と、焼き込まないコードを変えても世代が変わらないこと。焼き込むコードを変えた版は、ソースの読み出し（`linecache`）だけを差し替えて作る。

ここで見ないもの:
- 世代ごとのディスクの掃除 → `test_region_tile_cache.py`
- 層ごとに焼く中身 → `test_region_service.py`・`test_footpath_tiles.py`
"""

import dataclasses
import importlib
import linecache

import pytest

from app.domain import road_conditions, road_features, road_inspection, road_regulation_notes
from app.infrastructure import road_tile_layers


def test_renaming_the_source_layer_changes_the_generation():
    """source-layer名を変えたタイルを古い鍵で配ると、画面が新しい名前のレイヤーを見つけられない。"""
    layer = road_tile_layers.ROAD_TILE_LAYERS["footpath"]

    assert dataclasses.replace(layer, source_layer=f"{layer.source_layer}_renamed").shape != layer.shape


@pytest.mark.parametrize(("module", "changed_layers"), [
    (road_conditions, {"road_surface", "regulation_reference"}),
    (road_features, {"road_surface"}),
    (road_inspection, set()),
    (road_regulation_notes, set()),
])
def test_adding_a_helper_changes_only_the_generations_of_the_layers_the_module_bakes(module, changed_layers):
    """domain のモジュールに補助の関数を足すと、そのモジュールが中身を決める層の世代だけが変わる。決める層の世代が変わらないと、
    選び方を変えたデプロイが前の選び方で焼いたタイルを配り続け、決めない層の世代が変わると、見せ方だけの変更で地図のタイルが
    冷えて焼き直しになる。"""
    before = {name: layer.shape for name, layer in road_tile_layers.ROAD_TILE_LAYERS.items()}
    path = module.__file__
    lines = [*linecache.getlines(path), "\n", "def added_helper() -> int:\n", "    return 1\n"]
    with pytest.MonkeyPatch.context() as patch:
        # 更新の時刻を持たない行は、`linecache.checkcache`がディスクと照らさずに使う。
        patch.setitem(linecache.cache, path, (sum(map(len, lines)), None, lines, path))
        changed = importlib.reload(road_tile_layers).ROAD_TILE_LAYERS
    linecache.checkcache(path)
    importlib.reload(road_tile_layers)

    assert {name for name, layer in changed.items() if layer.shape != before[name]} == changed_layers
    assert {name: layer.shape for name, layer in road_tile_layers.ROAD_TILE_LAYERS.items()} == before

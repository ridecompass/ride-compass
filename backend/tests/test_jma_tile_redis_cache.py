"""`infrastructure/jma_tile_redis_cache.py`——気象庁のタイルの本体をRedisへ持つ置き場。

入口は`get`・`set`・`set_empty`。Redisはfakeredis、時計はfreezegunで与える。描くものが無いタイル（`infrastructure/jma_tile_content.py: is_empty_tile`）
を空と誤って判じると、キャッシュも在否インデックスも「取りに行かなくてよい」と扱い、危険度の色が地図に出なくなる。

ここで見ないもの:
- いつ`set_empty`を呼ぶか（確定した404） → `test_jma_tile_client.py`
- 一度も書いていないパスの外れ → `test_redis_json_cache.py`（ここは`get_bytes`・`set_bytes`へ委ねるだけ）
- 後から書いた値が前の値を置き換えること → Redisの`SET`の振る舞いで、ここに判断が無い
"""

import pytest
from PIL import Image

from app.infrastructure import jma_tile_redis_cache
from app.infrastructure.http_client import UPSTREAM_NOT_FOUND
from tests.tile_images import encode

TILE = "bosai/jmatile/data/risk/20260101000000/none/20260101000000/surf/land/10/908/403.png"
OTHER_TILE = "bosai/jmatile/data/risk/20260101000000/none/20260101000000/surf/land/10/908/404.png"
VECTOR_TILE = "bosai/jmatile/data/risk/20260101000000/none/20260101000000/surf/flood/10/908/403.pbf"
GEOJSON_TILE = "bosai/jmatile/data/nowc/20260101000000/none/20260101000000/surf/liden/data.geojson"


def png(alpha: int) -> bytes:
    return encode(Image.new("RGBA", (4, 4), (255, 0, 0, alpha)))


async def test_a_stored_tile_comes_back_byte_for_byte_with_its_content_type(fake_redis):
    """本体は区切りのNULを含みうる。区切りで本体を切ると、画像が途中で切れて壊れて届く。"""
    content = png(255) + b"\0trailing\0bytes"

    await jma_tile_redis_cache.set(TILE, content, "image/png; charset=binary")

    assert await jma_tile_redis_cache.get(TILE) == (content, "image/png; charset=binary")


def transparent_palette_png() -> bytes:
    """配信元のタイルの形（パレットの0番を透明にした画像）で、全画素が透明の番。"""
    image = Image.new("P", (4, 4), 0)
    image.putpalette([0, 0, 0, 255, 40, 0] + [0, 0, 0] * 254)
    image.info["transparency"] = 0
    return encode(image)


@pytest.mark.parametrize(
    ("path", "content", "content_type", "flagged"),
    [
        (TILE, transparent_palette_png(), "image/png", True),
        # ベクタは長さで空を見る。画像として読もうとすると、空のベクタも「中身あり」で実体を持つ。
        (VECTOR_TILE, b"", "application/x-protobuf", True),
        # 落雷の地点等の地物の集まりは、地物が無いコマも空の集まりが中身（空と判じて404にすると、画面は取れなかったと読む）。
        (GEOJSON_TILE, b'{"type":"FeatureCollection","features":[]}', "application/json", False),
    ],
    ids=["transparent_raster", "empty_vector", "empty_feature_collection"],
)
async def test_a_tile_with_nothing_to_draw_comes_back_as_the_flag(fake_redis, path, content, content_type, flagged):
    await jma_tile_redis_cache.set(path, content, content_type)

    expected = UPSTREAM_NOT_FOUND if flagged else (content, content_type)
    assert await jma_tile_redis_cache.get(path) == expected


async def test_tiles_and_flags_are_forgotten_after_twenty_minutes(fake_redis, clock):
    """プリウォームの間隔（10分）より長く持ち、1回温め損ねても地図から消えない。"""
    await jma_tile_redis_cache.set(TILE, png(255), "image/png")
    await jma_tile_redis_cache.set_empty(OTHER_TILE)

    clock.tick(20 * 60 - 1)
    assert await jma_tile_redis_cache.get(TILE) is not None
    assert await jma_tile_redis_cache.get(OTHER_TILE) is not None
    clock.tick(2)
    assert await jma_tile_redis_cache.get(TILE) is None
    assert await jma_tile_redis_cache.get(OTHER_TILE) is None

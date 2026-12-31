"""気象庁タイルの中継の段取り（キャッシュ → 親タイルからの補間 → 上流）。"""

from collections.abc import Callable

from app.domain.jma_tile_specs import jma_tile_path, source_zoom_for_interpolation
from app.infrastructure.simple_api_client import UnexpectedShapeError
from app.infrastructure.http_client import UpstreamNotFound
from app.infrastructure.jma_tile_client import JmaTileClient
from app.infrastructure.jma_tile_interpolation import crop_and_upscale, crop_and_upscale_mvt, parent_tile, quadrant_of
from app.infrastructure.jma_tile_paths import read_jma_tile_path


async def _interpolated_tile(jma_tile_client: JmaTileClient, path: str) -> tuple[bytes, str] | None:
    """配信元が実データを持たないズームの要求に対し、親タイルから補間したタイルの内容とContent-Type。

    ラスタ（画像の拡大）・ベクタ（座標の変換）のどちらも対象。対象外（実データがあるズーム・タイル以外のパス）・
    親が空のときはNone。親が読めず補間できなければ投げる。Content-Typeは親タイルのものをそのまま使う（配信元が返す値と
    揃え、拡張子から推測しない）。
    """
    # タイル以外（時刻一覧・地点のGeoJSON等）と宣言の無い要素は読み戻せない。
    tile = read_jma_tile_path(path)
    if tile is None or source_zoom_for_interpolation(tile.element_id, tile.z) is None:
        return None
    parent_path = jma_tile_path(parent_tile(tile))
    parent = await jma_tile_client.get(parent_path)
    if isinstance(parent, UpstreamNotFound):
        # 親が空なら拡大しても空にしかならない。
        return None
    parent_content, parent_content_type = parent
    try:
        # 読み戻せたパスはテンプレートどおりに拡張子（ベクタは`pbf`、ラスタは`png`）で終わる。
        crop = crop_and_upscale_mvt if path.endswith(".pbf") else crop_and_upscale
        return crop(parent_content, quadrant_of(tile)), parent_content_type
    except (OSError, ValueError, SyntaxError) as error:
        raise UnexpectedShapeError(f"jma parent tile cannot be interpolated: {parent_path}") from error


async def proxied_tile(
    jma_tile_client: JmaTileClient, path: str, before_upstream: Callable[[], None]
) -> tuple[bytes, str] | UpstreamNotFound:
    """`path`の内容とContent-Type。

    キャッシュに無いときだけ、補間・上流へ出る前に`before_upstream`を1回呼ぶ（呼び出し側の歯止め。
    送出すればそこで止まる）。配信元が実データを持たないズームは親タイルから補間し、元のパスの鍵で
    キャッシュへ書き戻す。上流に無い（描くものが無いと確認済みを含む）なら`UpstreamNotFound`。上流の障害は投げる。
    """
    cached = await jma_tile_client.get_cached(path)
    if cached is not None:
        return cached
    before_upstream()
    interpolated = await _interpolated_tile(jma_tile_client, path)
    if interpolated is not None:
        content, content_type = interpolated
        return await jma_tile_client.store(path, content, content_type)
    return await jma_tile_client.fetch(path)

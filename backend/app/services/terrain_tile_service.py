"""地理院の標高タイルを、MapLibreの`raster-dem`が読むTerrain-RGBにして配る。

**画素は道の標高と同じ製品の並びで埋める**（`domain/gsi_tiles.py: PRODUCT_PRIORITY`。DEM5A→DEM5B→DEM5C→DEM10B）——上の製品の
タイルに値の無い画素がある間だけ、次の製品のタイルを読んで埋める。欠けの無い所が読むのは1枚。
**下の製品の値は、上の製品との差を足してから埋める**（`_filled`）。上の製品が空ける画素の多くは川・池の水面で、10mの製品
（等高線から作る格子）は狭く深い川の溝を拾えず、そのまま埋めると川が両岸より高い台になる。差は両方に値のある画素で測り、
空いた画素へはGDALの穴埋め（逆距離の重み）で広げてならす——川は両岸の上の製品の値に寄り、上の製品の整備区域の外では
製品どうしの差（陸ではわずか）を足すだけで下の製品の起伏が残る。製品の上限より細かいズームでは、
その製品の上限のズームのタイルの、そのタイルに当たる部分を引き伸ばして使う。どの製品にも値の無い画素は海抜0mにする
（`infrastructure/gsi_dem_png.py`）。置き場の標高タイルを点で引く`infrastructure/dem_elevation.py: elevations_at`へは寄せない
——置き場は道の通るタイルしか持たず、地図は道の無い所も描くので配信元から取り、1枚のタイルの全画素を配列で重ねるため。配信元の陰影起伏図も、精度の良い製品から順に重ねて作られている
（https://maps.gsi.go.jp/development/ichiran.html の陰影起伏図の欄）。

変換後のタイルはキャッシュしない。ネットワークを使うのは変換前のタイルの取得だけで、そちらは
`GsiTileClient`がディスクへ持つ。変換自体はタイル数枚ぶんの配列演算とPNGの書き出しで、
同じものを二重にディスクへ置くだけの価値は無い。
"""

import asyncio
import math

import numpy as np
from PIL import Image

from app.infrastructure.proj_data import pin_bundled_proj_data

pin_bundled_proj_data()

from rasterio.fill import fillnodata  # noqa: E402

from app.domain.gsi_tiles import DEM_PRODUCT_MAX_ZOOM  # noqa: E402
from app.infrastructure.gsi_dem_png import gsi_dem_png_path, read_gsi_dem_png, terrain_rgb_png  # noqa: E402
from app.infrastructure.gsi_tile_client import GsiTileClient  # noqa: E402
from app.infrastructure.http_client import UPSTREAM_NOT_FOUND, UpstreamNotFound  # noqa: E402

#: 配るタイルのURLへ入る版。ブラウザはタイルを`immutable`で覚えるので、同じ座標の画素を変える変換の変更のたびに上げる。
TERRAIN_TILE_REVISION = "3"


def _grid(png: bytes, z: int, x: int, y: int, zoom: int) -> tuple[np.ndarray, np.ndarray]:
    """ズーム`zoom`のタイル1枚の格子から、ズーム`z`のタイル(`x`, `y`)に当たる部分を、タイルの大きさへ双一次の補間で
    引き伸ばして返す（画素を同じ値で並べて引き伸ばすと、陰影が画素の境で段になる）。値の無い画素が補間に混ざる画素は、
    値が無いとする。"""
    signed, missing = read_gsi_dem_png(png)
    scale = 1 << (z - zoom)
    if scale == 1:
        return signed, missing
    size = signed.shape[0] // scale
    row, column = (y % scale) * size, (x % scale) * size
    part = (slice(row, row + size), slice(column, column + size))
    full = signed.shape[::-1]

    def stretched(grid: np.ndarray) -> np.ndarray:
        return np.asarray(Image.fromarray(grid.astype(np.float32), mode="F").resize(full, Image.Resampling.BILINEAR))

    values = stretched(np.where(missing[part], 0, signed[part]))
    return np.rint(values).astype(np.int64), stretched(missing[part]) > 0


def _filled(signed: np.ndarray, missing: np.ndarray, values: np.ndarray, absent: np.ndarray) -> np.ndarray:
    """上の製品の格子（`signed`・`missing`）の空いた画素を、下の製品の格子（`values`・`absent`）に両者の差を足した値で埋める。
    両方に値のある画素が無ければ、差は0とする。"""
    known = ~missing & ~absent
    delta = np.where(known, signed - values, 0).astype(np.float32)
    if known.any():
        # 探す距離をタイルの対角線にして、どの空いた画素にも差を届ける（届かない画素は0のまま残る）。穴埋めは4方向の円錐で
        # 値を探して岸の1画素の凹凸を直線に沿って運び、陰影に放射状の筋を出すので、埋めた画素をならして消す（ならす回数の根拠は
        # docs/modules/backend/weather-dynamic-layers.md「標高タイルの変換」）。
        delta = fillnodata(delta, mask=known.astype(np.uint8), max_search_distance=math.hypot(*signed.shape),
                           smoothing_iterations=50)
    return np.where(missing & ~absent, values + np.rint(delta).astype(np.int64), signed)


async def get_terrain_rgb_tile(client: GsiTileClient, z: int, x: int, y: int) -> bytes | UpstreamNotFound:
    signed: np.ndarray | None = None
    missing: np.ndarray | None = None
    for product, max_zoom in DEM_PRODUCT_MAX_ZOOM.items():
        if missing is not None and not missing.any():
            break
        zoom = min(z, max_zoom)
        shift = z - zoom
        result = await client.get(gsi_dem_png_path(product, zoom, x >> shift, y >> shift))
        if isinstance(result, UpstreamNotFound):  # その製品の整備区域の外
            continue
        # 配列演算はCPUを掴む。同時に多数のタイルが来るため、イベントループの外へ逃がす（gsi_tile_client.pyのディスクI/Oと同じ理由）。
        values, absent = await asyncio.to_thread(_grid, result[0], z, x, y, zoom)
        if signed is None or missing is None:
            signed, missing = values, absent
        else:
            signed = await asyncio.to_thread(_filled, signed, missing, values, absent)
            missing = missing & absent
    if signed is None or missing is None:
        return UPSTREAM_NOT_FOUND
    return await asyncio.to_thread(terrain_rgb_png, signed, missing)

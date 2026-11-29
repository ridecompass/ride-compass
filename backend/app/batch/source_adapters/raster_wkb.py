"""画素の並びを、PostGISのrasterが読める形（WKB）へ包む。

面のソースはタイル1枚=1行で入る。**画素はDB側で引く**ので、位置・画素の大きさ・型・
欠測値をこちらが`attrs`へ書いて読み手に解釈させるのではなく、rasterの値自身に持たせる。

包むだけで、画素の並びには触らない——取込が作った1画素1バイトの配列をヘッダの後ろへ置けばよい。

タイルはWebメルカトル（EPSG:3857）で正方格子になるので、その座標系で位置を与える。
経緯度（4326）だと緯度方向の画素幅が一定でなく、位置から画素を引けない。
"""

import struct

import shapely
from shapely.geometry import box

from app.domain.region import tile_bounds_3857, tile_bounds_lonlat

#: 画素の型（8BUI。符号なし8ビット）のPostGISのバンド種別。番号はPostGISが決めたもので、
#: 出典はWKBの仕様（https://github.com/postgis/postgis/blob/master/raster/doc/RFC2-WellKnownBinaryFormat の pixtype）。
_BAND_TYPE_UINT8 = 4

#: バンドが欠測値を持つことを表すフラグ。下位4ビットが種別。
_HAS_NODATA = 0x40


def tile_raster_wkb(pixels: bytes, *, zoom: int, x: int, y: int,
                    width: int, height: int, nodata: int) -> bytes:
    """タイル1枚のraster WKB。`pixels`（1画素1バイト）はそのまま1バンドの中身になる。"""
    west, south, east, north = tile_bounds_3857(zoom, x, y)
    header = struct.pack(
        "<BHH dddd dd i HH",
        1,                              # リトルエンディアン
        0,                              # 版
        1,                              # バンド数
        (east - west) / width,          # 画素の幅
        (south - north) / height,       # 画素の高さ（上から下へ）
        west,                           # 左上のX
        north,                          # 左上のY
        0.0, 0.0,                       # ゆがみ
        3857,
        width, height,
    )
    band = struct.pack("<BB", _HAS_NODATA | _BAND_TYPE_UINT8, nodata)
    return header + band + pixels


def tile_bbox_wkb(zoom: int, x: int, y: int) -> bytes:
    """タイルが覆う範囲のWKB（SRID 4326の座標で作る）。"""
    bounds = tile_bounds_lonlat(zoom, x, y)
    return shapely.to_wkb(box(bounds.min_longitude, bounds.min_latitude,
                              bounds.max_longitude, bounds.max_latitude))

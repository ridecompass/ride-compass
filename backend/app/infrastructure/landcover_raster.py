"""土地被覆ラスタ（Esri×Impact Observatory Sentinel-2 10m Annual LULC）のタイル描画。

置き場（`data_paths.py: RASTER_DIR`）のGeoTIFFから、要求されたXYZタイルが覆う範囲を切り出し、
`domain/landcover.py: LANDCOVER_CLASSES`の配色で塗ったPNG（RGBA）を返す。集約を挟まず
元の10m画素を1画素1色のまま出すため、割合の混合（材料が持つクラス別の割合）を
どう塗るかという問題が起きない。

**再投影は最近傍で行う**。画素値はクラス番号であって量ではなく、平均・線形補間をかけると
存在しないクラス（例: 農地5と建物7の平均で6）が生まれる。

`rasterio`のimport前に`proj_data.pin_bundled_proj_data()`を呼ぶ必要があるため、この
モジュールはimport順に依存する（呼ばないとEPSG解決が環境によって失敗する）。
"""

import math
import threading
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path

import numpy as np
from PIL import Image, ImageColor

from app.domain.landcover import LANDCOVER_CLASSES, LANDCOVER_TILE_SIZE_PX
from app.domain.region import tile_bounds_3857
from app.infrastructure import data_paths
from app.infrastructure.proj_data import pin_bundled_proj_data
from app.infrastructure.source_models import LULC_CLASS_PIXELS

pin_bundled_proj_data()

import rasterio  # noqa: E402
import rasterio.errors  # noqa: E402
from rasterio.transform import from_bounds  # noqa: E402
from rasterio.enums import Resampling  # noqa: E402
from rasterio.warp import reproject, transform_bounds  # noqa: E402
from rasterio.windows import Window, transform as window_transform  # noqa: E402


_TILE_CRS = "EPSG:3857"

# 1回の読み取りで扱う元画素の上限（1辺）。低ズームのタイルほど元画素を多く覆うため、
# これを超える場合は間引いて読む（GDAL側で間引かれ、メモリは常にこの辺長の2乗で収まる）。
# 出力が`LANDCOVER_TILE_SIZE_PX`画素である以上、これ以上細かく読んでも結果は変わらない。
_MAX_SOURCE_READ_SIDE = 1024


@dataclass
class _RasterSource:
    """開いたままのラスタ1枚。

    `rasterio`のDatasetReaderは同時読み取りに耐えないため、読み取りをロックで直列化する
    （タイル要求はスレッドプールから並列に入る）。
    """

    dataset: "rasterio.DatasetReader"
    lock: threading.Lock


@dataclass(frozen=True)
class Rasters:
    """置き場から開いたラスタの一揃い。"""

    #: 開いたときの置き場のファイル（パスの順）と、それぞれの更新時刻。
    listing: tuple[tuple[str, int], ...]
    sources: tuple[_RasterSource, ...]

    @property
    def paths(self) -> list[str]:
        return [path for path, _ in self.listing]


_opened: Rasters | None = None
_sources_lock = threading.Lock()


#: 画素値→RGBA。`LULC_CLASS_PIXELS`に無い値（No Data・Clouds）と、塗らないと宣言した
#: クラスは透明のまま残る。
_PALETTE = np.zeros((256, 4), dtype=np.uint8)
for _cls in (c for c in LANDCOVER_CLASSES if c.painted):
    _PALETTE[LULC_CLASS_PIXELS[_cls.percent_field]] = (*ImageColor.getrgb(_cls.color), 255)


def raster_paths() -> list[str]:
    """置き場にあるラスタのパス（名前の順）。"""
    return sorted(str(path) for path in data_paths.RASTER_DIR.glob("*.tif"))


def open_rasters() -> Rasters:
    """置き場のラスタを全部開いた一揃い。置き場のファイルが開いたときから変われば（足す・消す・同じ名前で置き換える）
    開き直す。置き場は配信中にも入れ替わりうるので、1つの用（タイル1枚・取込1回）は1つの一揃いを使い通す。
    入れ替えた前のラスタは閉じずに手放す（読んでいる途中の要求があり、最後の参照が消えたときに閉じる）。"""
    global _opened
    with _sources_lock:
        listing = tuple((path, Path(path).stat().st_mtime_ns) for path in raster_paths())
        if _opened is None or _opened.listing != listing:
            _opened = Rasters(listing, tuple(_RasterSource(rasterio.open(path), threading.Lock())
                                             for path, _ in listing))
        return _opened


def close_sources() -> None:
    """開いたラスタを閉じる。次の読み取りで開き直す。"""
    global _opened
    with _sources_lock:
        for source in _opened.sources if _opened else ():
            source.dataset.close()
        _opened = None


def _read_decimated(source: _RasterSource, bounds: tuple[float, float, float, float]):
    """ラスタ`source`から`bounds`（そのラスタのCRS）を覆う部分を、必要なら間引いて読む。

    戻り値は(画素配列, その配列に対応するtransform)。範囲が重ならなければNone。
    """
    dataset = source.dataset
    # **datasetへ触る全体をロックで囲う**。`read`だけを囲っても、`window`・`transform`は
    # 同じDatasetReaderの状態を読むため直列化にならない（docstringが宣言しているのは
    # 「読み取りの直列化」で、1行だけではそれを満たさない）。
    with source.lock:
        exact = dataset.window(*bounds)
        # 始まりは切り捨て・終わりは切り上げる。長さを丸めると、始まりを下げた分だけ終わりの端が
        # 範囲の手前で止まり、タイルの東と南の縁が読み取りから落ちる。
        col_off, row_off = math.floor(exact.col_off), math.floor(exact.row_off)
        window = Window(
            col_off,
            row_off,
            math.ceil(exact.col_off + exact.width) - col_off,
            math.ceil(exact.row_off + exact.height) - row_off,
        )
        try:
            window = window.intersection(Window(0, 0, dataset.width, dataset.height))
        except rasterio.errors.WindowError:
            # 重なりが空（rasterioは幅か高さが0の重なりも空として送出する）。ゾーン単位のラスタに
            # 対しては、覆っていないタイルの方が普通に多い。
            return None
        scale = max(1, max(window.width, window.height) / _MAX_SOURCE_READ_SIDE)
        out_shape = (max(1, int(window.height / scale)), max(1, int(window.width / scale)))
        data = dataset.read(1, window=window, out_shape=out_shape, resampling=Resampling.nearest)
        base = window_transform(window, dataset.transform)
    # 間引いて読むと1画素が覆う実距離が伸びる。読んだ配列の形へtransformを合わせないと、
    # 再投影が元の画素サイズのまま貼り付けてタイルの一部しか埋まらない。
    return data, base * base.scale(window.width / data.shape[1], window.height / data.shape[0])


def empty_tile_png() -> bytes:
    """全面透明のPNG（ラスタが覆わない範囲へ返す空タイル）。"""
    return _png(Image.new("RGBA", (LANDCOVER_TILE_SIZE_PX, LANDCOVER_TILE_SIZE_PX), (0, 0, 0, 0)))


def _png(image: Image.Image) -> bytes:
    buffer = BytesIO()
    image.save(buffer, format="PNG", optimize=True)
    return buffer.getvalue()


def tile_classes(rasters: Rasters, z: int, x: int, y: int) -> "np.ndarray | None":
    """1タイルぶんのクラス番号（uint8、`LANDCOVER_TILE_SIZE_PX`四方）を返す。

    どのラスタも覆っていない範囲ではNone——ラスタの外側は「土地被覆が無い」のではなく
    このデータが何も言えない場所である。
    """
    bounds = tile_bounds_3857(z, x, y)
    dst_transform = from_bounds(*bounds, LANDCOVER_TILE_SIZE_PX, LANDCOVER_TILE_SIZE_PX)
    classes = np.zeros((LANDCOVER_TILE_SIZE_PX, LANDCOVER_TILE_SIZE_PX), dtype=np.uint8)

    for source in rasters.sources:
        dataset = source.dataset
        # densify_pts: 投影をまたぐと矩形の辺は直線でなくなる。角だけで変換すると、
        # 辺のふくらみぶんが読み取り範囲から落ちてタイルの縁が欠ける。
        src_bounds = transform_bounds(_TILE_CRS, dataset.crs, *bounds, densify_pts=21)
        read = _read_decimated(source, src_bounds)
        if read is None:
            continue
        data, src_transform = read
        patch = np.zeros((LANDCOVER_TILE_SIZE_PX, LANDCOVER_TILE_SIZE_PX), dtype=np.uint8)
        reproject(
            source=data,
            destination=patch,
            src_transform=src_transform,
            src_crs=dataset.crs,
            dst_transform=dst_transform,
            dst_crs=_TILE_CRS,
            resampling=Resampling.nearest,
            src_nodata=0,
            dst_nodata=0,
        )
        # 先に値が入った側を残す（複数枚が重なる継ぎ目で、後のラスタの範囲外[0]が
        # 既に描けている画素を消さないようにする）。
        classes = np.where(classes == 0, patch, classes)

    return classes if classes.any() else None


def render_tile(rasters: Rasters, z: int, x: int, y: int) -> bytes | None:
    """1タイルぶんのPNG（RGBA、`LANDCOVER_TILE_SIZE_PX`四方）を返す。覆っていない範囲ではNone。

    呼び出し側は覆っていない範囲を空タイルとして扱う（後からラスタを足せば値を
    持ちうるため、キャッシュへは残さない）。
    """
    classes = tile_classes(rasters, z, x, y)
    if classes is None:
        return None
    return _png(Image.fromarray(_PALETTE[classes], mode="RGBA"))

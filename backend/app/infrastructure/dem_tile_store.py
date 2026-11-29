"""地理院の標高タイルを手元へ写して置く場所。

本文を解釈せずにそのまま置く。取得側は中身について何も決めなくて済み、どう読むかは読み手（`infrastructure/dem_elevation.py`）が持つ。

**PNG形式を取る。**配信元のテキスト形式は更新が止まっており（https://maps.gsi.go.jp/development/ichiran.html
の備考）、新しい測量はPNG形式にだけ入る。置き場は配信元の名前（`dem5a_png`等）のディレクトリに
置く——形式ごとに配る範囲が違い、別の形式で置いたタイルを読み違えないように。

**製品ごとに置く。**配信元は製品ごとに整備範囲が違い、同じタイル座標に複数の製品が値を
持つ。どれを採るかは点ごとに読み手が決めるので、ここでは返ってきたものを全部持つ。その製品に無いタイルは置かない。
"""

from pathlib import Path

from app.infrastructure import data_paths
from app.infrastructure.data_paths import FETCH_PART_SUFFIX

TILE_ROOT = data_paths.DATA_DIR / "dem"

TILE_SUFFIX = ".png"


def _directory(product: str) -> str:
    return f"{product}_png"


def tile_path(root: Path, product: str, zoom: int, x: int, y: int) -> Path:
    return root / _directory(product) / str(zoom) / str(x) / f"{y}{TILE_SUFFIX}"


def is_stored(root: Path, product: str, zoom: int, x: int, y: int) -> bool:
    return tile_path(root, product, zoom, x, y).exists()


def read_tile(root: Path, product: str, zoom: int, x: int, y: int) -> bytes:
    return tile_path(root, product, zoom, x, y).read_bytes()


def write_tile(root: Path, product: str, zoom: int, x: int, y: int, content: bytes) -> None:
    """一時ファイルへ書いてから移す。半端なファイルが「取得済み」に見えないように。"""
    path = tile_path(root, product, zoom, x, y)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + FETCH_PART_SUFFIX)
    temporary.write_bytes(content)
    temporary.replace(path)

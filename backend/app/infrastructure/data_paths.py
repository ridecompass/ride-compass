"""backendがディスクへ置くもの（キャッシュ・同期したファイル・道路網の置き場等）の根。

本番ではホストのディレクトリをこの場所へ載せる（`deploy-backend.yml`の`-v`）ので、コンテナを入れ替えても中身が残る。
"""

from pathlib import Path

DATA_DIR = Path(__file__).resolve().parent.parent.parent / "data"

#: 土地被覆のラスタ（配布元のGeoTIFF）の置き場。本番では`DATA_DIR`と別のホストのディレクトリを載せる——`DATA_DIR`の
#: キャッシュと違い、消えると取り直すまで土地被覆を配れない。
RASTER_DIR = DATA_DIR.parent / "raster"

#: 書きかけ・取得途中の一時ファイルの印。所定の名前と紛れないもの。
FETCH_PART_SUFFIX = ".part"


def write_replacing(path: Path, content: bytes) -> None:
    """`content`を`path`へ書く。隣の一時ファイルへ書き終えてから置き換え、読む側に書きかけを掴ませない。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + FETCH_PART_SUFFIX)
    temporary.write_bytes(content)
    temporary.replace(path)

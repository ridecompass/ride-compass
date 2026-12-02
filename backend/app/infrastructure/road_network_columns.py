"""組む道路網の列（`domain/road_network_build.py: NetworkColumns`）と組み終えた配列を、置き場のディレクトリの列ごとの`.npy`へ書く。

上限付きのコンテナでは、書いたファイルのページキャッシュもコンテナのメモリに数えられ、書き戻しより速く溜まると、
組む途中や書く途中で強制終了される。そのため、書いた分は束ごとに書き戻して手放す（`_release`）。メモリマップで開いた列は、
書き戻してこのプロセスの写しから外す（`FileColumns.settle`）——写したままのページはカーネルが捨てられず、上限まで溜まる。
"""

import math
import mmap
import os
from pathlib import Path
from typing import Any, BinaryIO, cast

import numpy as np
from numpy.lib import format as npy_format

#: 書き足す列の`.npy`の頭の長さ。行数を書き直しても頭の長さが変わらないよう、先に余白を取る。
_GROWING_HEADER_BYTES = 128
#: 組み終えた配列を書くとき、ページキャッシュを手放すまでに書く大きさ。
_WRITE_CHUNK_BYTES = 64 * 2**20


def _release(file: BinaryIO) -> None:
    file.flush()
    os.fsync(file.fileno())
    if hasattr(os, "posix_fadvise"):  # Windowsの開発機には無い（手放さずに書くだけになる）
        os.posix_fadvise(file.fileno(), 0, 0, os.POSIX_FADV_DONTNEED)


def _header(dtype: np.dtype, shape: tuple[int, ...]) -> bytes:
    """`.npy`の版1.0の頭を、`_GROWING_HEADER_BYTES`の長さに空白で埋めて返す。"""
    text = repr({"descr": npy_format.dtype_to_descr(dtype), "fortran_order": False, "shape": shape})
    body = text.encode("latin1").ljust(_GROWING_HEADER_BYTES - len(npy_format.MAGIC_PREFIX) - 4, b" ")[:-1] + b"\n"
    return npy_format.magic(1, 0) + len(body).to_bytes(2, "little") + body


class _GrowingFile:
    def __init__(self, path: Path, dtype: Any, trailing: tuple[int, ...]):
        self._path, self._dtype, self._trailing = path, np.dtype(dtype), trailing
        self._rows = 0
        self._file = path.open("wb")
        self._file.write(_header(self._dtype, (0, *trailing)))

    def append(self, values: np.ndarray) -> None:
        block = np.ascontiguousarray(values, dtype=self._dtype).reshape(len(values), *self._trailing)
        self._file.write(block.data)
        self._rows += len(block)
        _release(self._file)

    def close(self) -> None:
        if self._file.closed:
            return
        with self._file:  # 書き戻しで落ちても開いたまま残さない（Windowsは開いたファイルのあるディレクトリを消せない）
            self._file.seek(0)
            self._file.write(_header(self._dtype, (self._rows, *self._trailing)))
            _release(self._file)


class FileColumns:
    """`directory`の中に列ごとの`<名前>.npy`を書く。大きさの決まった列はメモリマップで開いて書き、書き足す列は頭のあとへ
    書き足して、閉じるときに頭の行数を書き直す。"""

    def __init__(self, directory: Path):
        self._directory = directory
        self._fixed: dict[str, np.memmap] = {}
        self._growing: list[_GrowingFile] = []

    def _path(self, name: str) -> Path:
        return self._directory / f"{name}.npy"

    def fixed(self, name: str, shape: tuple[int, ...], dtype: Any) -> np.ndarray:
        array = npy_format.open_memmap(self._path(name), mode="w+", dtype=np.dtype(dtype), shape=shape)
        self._fixed[name] = array
        return array

    def growing(self, name: str, dtype: Any, trailing: tuple[int, ...] = ()) -> _GrowingFile:
        file = _GrowingFile(self._path(name), dtype, trailing)
        self._growing.append(file)
        return file

    def write(self, name: str, value: np.ndarray) -> None:
        """組み終えた`value`を、一定の大きさごとに書き戻して手放しながら書く（`np.save`は1本を一度に書き、途中で手放せない）。"""
        rows = max(1, _WRITE_CHUNK_BYTES // max(1, value.itemsize * math.prod(value.shape[1:])))
        file = _GrowingFile(self._path(name), value.dtype, value.shape[1:])
        try:
            for start in range(0, len(value), rows):
                file.append(value[start:start + rows])
        finally:
            file.close()

    def __getitem__(self, name: str) -> np.ndarray:
        if name in self._fixed:
            return self._fixed[name]
        return np.load(self._path(name), mmap_mode="r+", allow_pickle=False)

    def settle(self) -> None:
        # 書き戻したページはページキャッシュに残す: 写しから外した書き戻し済みのページは、上限に当たればカーネルが読み直し無しに
        # 捨てられ、次の束がまた読む列（頂点・材料）をディスクから読み直さずに済む。
        for array in self._fixed.values():
            array.flush()
            if hasattr(mmap, "MADV_DONTNEED"):  # Windowsの開発機には無い（写したまま残る）
                # 中身はファイルに残り、次に触れば写し直される。`np.memmap`の土台は`mmap.mmap`（型の注釈は配列と書く）。
                cast(mmap.mmap, array.base).madvise(mmap.MADV_DONTNEED)

    def close(self) -> None:
        """書き足す列のうち、組む途中で落ちて開いたままのものを閉じ、大きさの決まった列のメモリマップを手放す（Windowsは
        開いたメモリマップのファイルを消せない）。"""
        for file in self._growing:
            file.close()
        self._fixed.clear()

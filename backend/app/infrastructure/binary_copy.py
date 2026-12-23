"""表と numpy の配列のあいだを、PostgreSQL の二進の`COPY`で運ぶ。

行を Python の値にすると、数百万行ぶんの値がメモリに載る。二進の`COPY`は値の無い欄だけ長さが変わるので、運ぶ列はどの行にも値があるものに
限る（値の無い標高は NaN で運ぶか、行ごと外す）。形は https://www.postgresql.org/docs/current/sql-copy.html の「Binary Format」。
"""

import io
import struct
from collections.abc import Mapping
from typing import Any

import asyncpg
import numpy as np

#: 頭（署名・旗・拡張の長さ）と終わり。
_HEADER = b"PGCOPY\n\xff\r\n\x00" + struct.pack(">ii", 0, 0)
_TRAILER = struct.pack(">h", -1)


def _row_dtype(columns: Mapping[str, np.dtype]) -> np.dtype:
    """1行の並び: 欄の数と、欄ごとの長さと値（どれもビッグエンディアン）。"""
    return np.dtype([("fields", ">i2")] + [part for name, dtype in columns.items()
                                          for part in ((f"{name} length", ">i4"), (name, dtype.newbyteorder(">")))])


async def read_columns(conn: asyncpg.Connection, query: str, *args: Any, **columns: type) -> dict[str, np.ndarray]:
    """`query`（`args`を`$1`からに当てる）の返す列を、`columns`（列の順の、名前と型）の配列にする。型は列の型と同じ大きさのもの。"""
    dtypes = {name: np.dtype(dtype) for name, dtype in columns.items()}
    copied = io.BytesIO()
    await conn.copy_from_query(query, *args, output=copied, format="binary")
    rows = np.frombuffer(copied.getbuffer()[len(_HEADER):-len(_TRAILER)], dtype=_row_dtype(dtypes))
    return {name: rows[name].astype(dtype) for name, dtype in dtypes.items()}


async def write_columns(conn: asyncpg.Connection, table: str, **columns: np.ndarray) -> None:
    """表`table`へ、列の名前ごとの配列を行として足す。"""
    dtypes = {name: values.dtype for name, values in columns.items()}
    rows = np.empty(len(next(iter(columns.values()))), dtype=_row_dtype(dtypes))
    rows["fields"] = len(columns)
    for name, values in columns.items():
        rows[f"{name} length"], rows[name] = values.dtype.itemsize, values
    await conn.copy_to_table(table, source=io.BytesIO(_HEADER + rows.tobytes() + _TRAILER), columns=list(columns), format="binary")

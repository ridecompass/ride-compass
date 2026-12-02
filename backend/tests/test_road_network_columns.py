"""組む段の列の書き先（`infrastructure/road_network_columns.py: FileColumns`）が、メモリマップで開いた列のページを手元から手放すこと。
手放さないと、組む段は書いた列と読んだ列のページを全部抱え、上限付きのコンテナの上限に張り付く。"""

import re
import sys
from pathlib import Path

import numpy as np
import pytest

from app.infrastructure.road_network_columns import FileColumns

pytestmark = pytest.mark.skipif(sys.platform != "linux", reason="写したページを数える /proc/self/smaps と madvise は Linux にだけある")

_REGION_HEAD = re.compile(r"^[0-9a-f]+-[0-9a-f]+ ")


def _mapped_kb(path: Path) -> int:
    """このプロセスが`path`を写した領域のうち、メモリに載っているページの KB。"""
    total, inside = 0, False
    for line in Path("/proc/self/smaps").read_text().splitlines():
        if _REGION_HEAD.match(line):
            inside = line.endswith(str(path))
        elif inside and line.startswith("Rss:"):
            total += int(line.split()[1])
    return total


def test_settling_lets_go_of_the_pages_of_a_mapped_column_after_writing_and_after_reading(tmp_path):
    columns = FileColumns(tmp_path)
    rows = 4 * 2**20
    column = columns.fixed("values", (rows,), np.int32)
    path = tmp_path / "values.npy"
    column[:] = 1
    assert _mapped_kb(path) > 0

    columns.settle()
    assert _mapped_kb(path) == 0
    assert int(column.sum()) == rows  # 書いた中身はファイルに残り、読めば写し直される
    assert _mapped_kb(path) > 0

    columns.settle()
    assert _mapped_kb(path) == 0
    columns.close()

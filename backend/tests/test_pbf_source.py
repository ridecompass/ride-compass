"""`batch/pbf_source.py`——PBFの読み取り。

対象は、要るノードの位置だけを持つ`NodePositions`。全部のノードの位置を持つと、全国のPBFでは取込のメモリが取り直しの
入れ物の上限を超える。

ここで見ないもの:
- PBFから読んだwayとノードの行 → `test_osm_pbf.py`（アダプタの入口で通す）
"""

import numpy as np

from app.batch.pbf_source import NodePositions


def test_only_the_wanted_nodes_keep_their_positions():
    """読んだノードのうち、要るidのものだけが位置を持つ。要るidでもファイルに無いノードは位置を持たない。"""
    positions = NodePositions(np.array([2, 5, 9], dtype=np.int64))
    positions.keep(np.array([1, 2, 5, 7, 12], dtype=np.int64),
                   np.array([10, 1_397_000_000, 1_397_000_005, 30, 40], dtype=np.int32),
                   np.array([11, 356_900_000, -356_900_005, 31, 41], dtype=np.int32))

    assert positions.lookup([5, 1, 2, 9, 7, 12]) == {2: (35.69, 139.7), 5: (-35.6900005, 139.7000005)}


def test_no_node_keeps_a_position_when_no_node_is_wanted():
    """採る way が1本も無い PBF では要るノードが無く、読んだノードはどれも位置を持たない（取込が落ちずに空の行で終わる）。"""
    positions = NodePositions(np.array([], dtype=np.int64))
    positions.keep(np.array([1, 2], dtype=np.int64), np.array([10, 20], dtype=np.int32), np.array([11, 21], dtype=np.int32))

    assert (positions.wants(1), positions.lookup([1, 2])) == (False, {})

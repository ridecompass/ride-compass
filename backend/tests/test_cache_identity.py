"""`infrastructure/cache_identity.py`——キャッシュ鍵（形の署名）の組み立て。

入口は`shape_digest`・`cache_identity`。署名の材料は
架空のdataclassとSQLで与え、本番の表・SQLの中身には踏み込まない。

ここで見ないもの:
- 道路網の置き場が署名で選ばれること → `test_road_network_store.py`
- 開いているラスタの構成の指紋（`raster_set_fingerprint`）で土地被覆のタイルを入れ替えること → `test_region_tile_cache.py`
"""

import dataclasses
import re

import pytest
from sqlalchemy import bindparam, text

from app.infrastructure import cache_identity


@dataclasses.dataclass
class _Columns:
    a: int
    b: float


@dataclasses.dataclass
class _SameNamesOtherTypes:
    a: str
    b: str = "x"


@dataclasses.dataclass
class _RenamedColumn:
    a: int
    renamed: float


def _query(layer: str):
    return text("SELECT :layer, :z").bindparams(bindparam("layer", value=layer))


@pytest.mark.parametrize(("left", "right", "same"), [
    ((_Columns,), (_SameNamesOtherTypes,), True),  # dataclassは列名で署名する
    ((_Columns,), (_RenamedColumn,), False),
    ((text("SELECT a FROM t"),), (text("SELECT b FROM t"),), False),
    ((_query("poi"),), (_query("poi"),), True),  # 定義のときに束ねた値も署名に入る
    ((_query("poi"),), (_query("stop"),), False),
    (("ab", "c"), ("a", "bc"), False),  # 材料ごとの境目を失わない
    ((_Columns, "SELECT 1"), (_Columns, "SELECT 2"), False),
])
def test_the_signature_changes_exactly_when_a_source_changes_its_shape(left, right, same):
    assert (cache_identity.shape_digest(*left) == cache_identity.shape_digest(*right)) is same


def test_the_identity_is_the_revision_followed_by_a_short_hex_signature():
    """鍵はタイルURLとディスクのディレクトリ名へ入る。"""
    identity = cache_identity.cache_identity("2", "SELECT 1")

    assert re.fullmatch(r"2-[0-9a-f]{12}", identity)
    assert cache_identity.cache_identity("3", "SELECT 1") != identity
    assert cache_identity.cache_identity("2", "SELECT 2") != identity

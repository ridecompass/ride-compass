"""`infrastructure/derived_data_meta.py`——派生データと生データの世代。

確かめるのは、成功した取込が生データの世代を進めること。本物の取込を通して見る。

ここで見ないもの:
- 世代の変化を読み手がどう使うか（キャッシュの追随・配列の作り直し） → それぞれの読み手のテスト
- 派生の世代が、入れ替えと同じトランザクションで進むこと・作り直しに使った取込の記録 → `test_derive_cli.py`
"""

import pytest

from app.infrastructure import derived_data_meta
from tests.source_ingest import ingest_records

pytestmark = pytest.mark.asyncio(loop_scope="module")


async def test_a_succeeded_ingest_of_any_source_advances_the_imported_revision(road_graph_session):
    """取込だけを流すと派生の世代は動かないが、派生データベースの書き出しの名前は生データの世代も持つ。成功した取込は
    ソースを問わず同じに数える（`source_models.py: succeeded_run_count`）ので、1つのソースで見る。"""
    before = (await derived_data_meta.get_revisions(road_graph_session)).imported

    await ingest_records("osm_node", [])

    assert (await derived_data_meta.get_revisions(road_graph_session)).imported == before + 1

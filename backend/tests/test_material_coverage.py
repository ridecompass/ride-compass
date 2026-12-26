"""材料の欠損割合（`infrastructure/material_coverage.py`の集計・`services/material_coverage_service.py`のレポート）。

レポートの組み立ては件数を与えて見る。集計はテスト用DBで流して、道と区間の母集団ごとに欠損を数えることを見る
（全材料の判定式が同じ1回の問い合わせに並ぶので、どれかが実在しない列を読めば問い合わせごと落ちる）。配列を作るときに求める材料は、
置き場の道路網の値で数える。

ここで見ないもの:
- 材料ごとの判定式・測らない理由（カタログの宣言） → 宣言そのもので、テストに書き写さない
- どの材料も測るか測らない理由を持つか → `test_material_catalog.py`
- レポートを管理APIの応答へ出すこと・DBの失敗を503にすること → `test_material_catalog_routes.py`
"""

from datetime import datetime, timezone

import numpy as np
import pytest

from app.batch import derive_topology
from app.domain.material_coverage_spec import NetworkMaterialCoverageSpec
from app.domain.road_classes import EMPTY_ROAD_CLASSES
from app.infrastructure.material_coverage import (
    MATERIAL_COVERAGE_SPECS,
    MaterialCoverageCounts,
    MaterialCoverageQuery,
)
from app.services.material_coverage_service import (
    MaterialCoverageCounted,
    MaterialCoverageService,
    build_material_coverage_report,
)
from tests.conftest import raw_connection
from tests.road_network_fixture import road_network
from tests.route_world import serve_road_network
from tests.source_ingest import ingest_records, zigzag_way_record

COMPUTED_AT = datetime(2026, 9, 4, tzinfo=timezone.utc)


def _counts(way_total: int, **missing_overrides: int) -> MaterialCoverageCounts:
    missing = dict.fromkeys(MATERIAL_COVERAGE_SPECS, 0)
    missing.update(missing_overrides)
    return MaterialCoverageCounts(way_total=way_total, edge_total=4, network_edge_total=4, missing_by_material=missing)


# --- レポート組み立て（純関数） ---


@pytest.mark.parametrize(("way_total", "missing", "ratio"), [(10, 8, pytest.approx(0.8)), (0, 0, None)])
def test_the_missing_ratio_is_against_the_population_and_none_without_one(way_total, missing, ratio):
    report = build_material_coverage_report(_counts(way_total=way_total, surface=missing), COMPUTED_AT)
    [surface] = [e for e in report.materials if e.material_id == "surface"]

    assert isinstance(surface, MaterialCoverageCounted)
    assert surface.missing_ratio == ratio


# --- 集計（テスト用DB） ---


@pytest.mark.asyncio(loop_scope="module")
async def test_the_report_counts_missing_values_per_population(road_graph_session, road_network_root):
    # 三角の輪をつくる道3本（路面のタグは1本だけ）を取り込んで区間へ切る。道路網の配列は区間4本で、標高は1本だけが持つ
    # （その区間だけが勾配を持つ）。本番の配列と同じく、配列を作るときに求める材料の列を全部持つ。
    await ingest_records("osm_way", [
        zigzag_way_record(way_id, nodes, tags)
        for way_id, nodes, tags in ((1, [10, 11], {"surface": "asphalt"}), (2, [11, 12], {}), (3, [12, 10], {}))])
    async with raw_connection() as conn:
        await derive_topology.derive(conn, road_classes=EMPTY_ROAD_CLASSES)
    await serve_road_network(road_network_root, road_network(
        {1: (35.0, 139.0), 2: (35.0, 139.001), 3: (35.0, 139.002)},
        {(1, 0): (1, 2), (1, 1): (2, 3), (2, 0): (1, 2), (3, 0): (2, 3)}, elevation_of={(1, 0): (0.0, 1.0)},
        numeric={material_id: lambda rows: np.full(len(rows.way), np.nan) for material_id, spec in MATERIAL_COVERAGE_SPECS.items()
                 if isinstance(spec, NetworkMaterialCoverageSpec)}))

    report = await MaterialCoverageService(MaterialCoverageQuery(road_graph_session)).get_material_coverage()
    by_id = {e.material_id: e for e in report.materials}

    assert (report.way_total, report.edge_total) == (3, 3)
    assert [(by_id[m].total, by_id[m].missing, by_id[m].missing_ratio) for m in ("surface", "gradient_percent")] == [
        (3, 2, pytest.approx(2 / 3)), (4, 3, 0.75)]

"""材料の欠損割合（`infrastructure/material_coverage.py`の集計・`services/material_coverage_service.py`のレポート・
`api/routers/material_catalog.py`の管理API）。

レポートの組み立ては件数を与えて見る。集計はテスト用DBで流して管理APIから引き、道と区間の母集団ごとに欠損を数えることを見る
（全材料の判定式が同じ1回の問い合わせに並ぶので、どれかが実在しない列を読めば問い合わせごと落ちる）。配列を作るときに求める材料は、
置き場の道路網の値で数える。

ここで見ないもの:
- 材料ごとの判定式・測らない理由（カタログの宣言） → 宣言そのもので、テストに書き写さない
- 認可 → `test_admin_route_authorization.py`
"""

from datetime import datetime, timezone

import httpx
import numpy as np
import pytest

from app.batch import derive_topology
from app.domain.material_catalog import MATERIAL_CATALOG
from app.domain.material_coverage_spec import NetworkMaterialCoverageSpec
from app.domain.road_classes import EMPTY_ROAD_CLASSES
from app.infrastructure.material_coverage import (
    MATERIAL_COVERAGE_EXCLUSIONS,
    MATERIAL_COVERAGE_SPECS,
    MaterialCoverageCounts,
)
from app.main import app
from app.services.material_coverage_service import MaterialCoverageCounted, build_material_coverage_report
from tests.admin_auth import AUTH_HEADERS
from tests.conftest import raw_connection
from tests.road_network_fixture import road_network
from tests.route_world import serve_road_network
from tests.source_ingest import ingest_records, zigzag_way_record


# --- レポート組み立て（純関数） ---


def test_there_is_no_missing_ratio_without_a_population():
    """道を1本も取り込んでいない環境でも、管理画面の欠損の表は出る。"""
    counts = MaterialCoverageCounts(way_total=0, edge_total=0, network_edge_total=0,
                                    missing_by_material=dict.fromkeys(MATERIAL_COVERAGE_SPECS, 0))
    report = build_material_coverage_report(counts, datetime(2026, 9, 4, tzinfo=timezone.utc))

    assert {e.missing_ratio for e in report.materials if isinstance(e, MaterialCoverageCounted)} == {None}


# --- 集計（テスト用DB） ---


@pytest.mark.asyncio(loop_scope="module")
@pytest.mark.usefixtures("road_graph_session", "app_on_test_database", "admin_credentials")
async def test_the_report_counts_missing_values_per_population(road_network_root):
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

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/api/admin/material-catalog/coverage", headers=AUTH_HEADERS)
    report = response.json()
    by_id = {e["material_id"]: e for e in report["materials"]}

    assert (report["way_total"], report["edge_total"]) == (3, 3)
    assert [(by_id[m]["total"], by_id[m]["missing"], by_id[m]["missing_ratio"]) for m in ("surface", "gradient_percent")] == [
        (3, 2, pytest.approx(2 / 3)), (4, 3, 0.75)]
    excluded = next(iter(MATERIAL_COVERAGE_EXCLUSIONS))
    assert by_id[excluded]["excluded_reason"] == MATERIAL_CATALOG[excluded].coverage.reason

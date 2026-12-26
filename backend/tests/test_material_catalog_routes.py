"""`api/routers/material_catalog.py`——材料の欠損割合の管理API。欠損割合のレポートを応答へ出すこと。

ここで見ないもの:
- 欠損割合の組み立て（並び・割合・集計の対象外） → `test_material_coverage.py`
- 認可 → `test_admin_route_authorization.py`
"""


from fastapi.testclient import TestClient

from app.api.dependencies import get_material_coverage_service
from app.domain.material_catalog import MATERIAL_CATALOG
from app.infrastructure.material_coverage import (
    MATERIAL_COVERAGE_EXCLUSIONS,
    MATERIAL_COVERAGE_SPECS,
    MaterialCoverageCounts,
)
from app.main import app
from app.services.material_coverage_service import MaterialCoverageService
from tests.admin_auth import AUTH_HEADERS
from tests.route_world import grid_network, serve_road_network

client = TestClient(app)


class FakeCoverageQuery:
    """DBの代役。集計の件数だけを答える。"""

    def __init__(self, counts: MaterialCoverageCounts):
        self._counts = counts

    async def get_material_coverage_counts(self, read_network) -> MaterialCoverageCounts:
        return self._counts


async def test_coverage_returns_the_report_of_counted_and_excluded_materials(admin_credentials, override_dependency, road_network_root):
    counted, excluded = next(iter(MATERIAL_COVERAGE_SPECS)), next(iter(MATERIAL_COVERAGE_EXCLUSIONS))
    missing = dict.fromkeys(MATERIAL_COVERAGE_SPECS, 0) | {counted: 1}
    counts = MaterialCoverageCounts(way_total=4, edge_total=4, network_edge_total=4, missing_by_material=missing)
    override_dependency(get_material_coverage_service, lambda: MaterialCoverageService(FakeCoverageQuery(counts)))
    await serve_road_network(road_network_root, grid_network())

    response = client.get("/api/admin/material-catalog/coverage", headers=AUTH_HEADERS)

    entries = {entry["material_id"]: entry for entry in response.json()["materials"]}
    assert entries[counted]["missing"] == 1
    assert entries[excluded]["excluded_reason"] == MATERIAL_CATALOG[excluded].coverage.reason

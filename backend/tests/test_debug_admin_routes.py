"""`/api/admin/debug`（debug_modeの切替）。

ここで見ないもの: 認可 → `test_admin_route_authorization.py`
"""

import pytest
from fastapi.testclient import TestClient

from app.main import app
from tests.admin_auth import AUTH_HEADERS

client = TestClient(app)


pytestmark = pytest.mark.usefixtures("restore_debug_mode")


# --- debug_modeのランタイム切替（再起動不要） ---


@pytest.mark.parametrize("enabled", [True, False])
def test_the_mode_switches_without_restart_and_reads_back(admin_credentials, enabled):
    update_response = client.post("/api/admin/debug/mode", json={"enabled": enabled}, headers=AUTH_HEADERS)
    read_response = client.get("/api/admin/debug/mode", headers=AUTH_HEADERS)

    assert (update_response.status_code, read_response.status_code) == (200, 200)
    assert update_response.json() == read_response.json() == {"debug_mode": enabled}


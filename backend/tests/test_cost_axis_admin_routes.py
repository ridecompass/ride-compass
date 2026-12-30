"""費用の軸の定義の管理API（`/api/admin/cost-axes`）と、道の区分の入れ替えが費用の軸の定義を通し直すこと。

注入から本物を通し、アプリのセッション工場をテストDBへ向ける。

ここで見ないもの:
- 定義の形と、材料・区分に照らす検証の判定ごと → `test_cost_axes.py`
- 認証 → `test_admin_route_authorization.py`
"""

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import delete

from app.domain.cost_axes import EFFORT_AXES, current_cost_axes
from app.domain.road_classes import EMPTY_ROAD_CLASSES
from app.infrastructure.cost_axis_models import CostAxisDefinitionsRow
from app.main import app
from tests.admin_auth import AUTH_HEADERS
from tests.cost_axes_fixture import ROLLING_AXIS, SCALE, rolling_road_classes, rolling_scale
from tests.road_class_fixture import classification, road_classes

pytestmark = pytest.mark.asyncio(loop_scope="module")

PATH = "/api/admin/cost-axes"
ROAD_CLASSES_PATH = "/api/admin/road-classes"


def _surface(*classes: str) -> dict:
    """区分`classes`の分け方「surface_estimate」。区分「paved」を路面の抵抗の軸の物差しの端にする。"""
    return rolling_road_classes(road_classes({"surface_estimate": classification({name: [] for name in classes})}),
                                "surface_estimate", "paved").model_dump(mode="json")


SURFACE = _surface("paved", "gravel")
DEFINITIONS = {
    "effort": {axis_id: {"label": axis_id, "short_label": None, "description": "", "icon_id": "icon",
                         "scale": rolling_scale("paved") if axis_id == ROLLING_AXIS else SCALE} for axis_id in EFFORT_AXES},
    "burden": {"vibration": {"label": "振動", "short_label": "揺れ", "description": "", "icon_id": "icon",
                             "scale": {"green": "paved", "red": "paved"},
                             "burden": {"kind": "categorical", "material": "class:surface_estimate",
                                        "per_km": {"paved": 0.0, "gravel": 0.6}}}},
    "total_lens": {"label": "総合", "short_label": None, "description": "", "icon_id": "icon", "scale": SCALE},
}


@pytest_asyncio.fixture(loop_scope="module")
async def client(road_graph_session, app_on_test_database, admin_credentials):
    """テストDBへ向けたアプリの口。区分を書いて始め、終わりに費用の軸の定義の行を消し、区分を空へ戻す。"""
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        assert (await client.put(ROAD_CLASSES_PATH, json=SURFACE, headers=AUTH_HEADERS)).status_code == 200
        yield client
        await road_graph_session.execute(delete(CostAxisDefinitionsRow))
        await road_graph_session.commit()
        await client.put(ROAD_CLASSES_PATH, json=EMPTY_ROAD_CLASSES.model_dump(mode="json"), headers=AUTH_HEADERS)


async def test_written_definitions_are_read_back_and_take_effect(client):
    """まだ全体が無ければ読むと404。書いた全体はそのまま読み戻り、このプロセスの定義になる。"""
    assert (await client.get(PATH, headers=AUTH_HEADERS)).status_code == 404

    assert (await client.put(PATH, json=DEFINITIONS, headers=AUTH_HEADERS)).status_code == 200

    assert (await client.get(PATH, headers=AUTH_HEADERS)).json() == DEFINITIONS
    assert current_cost_axes().model_dump(mode="json") == DEFINITIONS


async def test_definitions_that_do_not_fit_the_road_classes_are_refused_with_the_reason(client):
    """区分に重さの無い道のストレスの軸は、書く前に断る（書いていない区分を0とみなすと、その道のストレスが黙って消える）。"""
    missing_class = {**DEFINITIONS, "burden": {"vibration": {
        **DEFINITIONS["burden"]["vibration"],
        "burden": {"kind": "categorical", "material": "class:surface_estimate", "per_km": {"paved": 0.0}}}}}

    response = await client.put(PATH, json=missing_class, headers=AUTH_HEADERS)

    assert response.status_code == 409
    assert "重さの無い区分 ['gravel']" in response.json()["detail"]


async def test_replacing_the_road_classes_rechecks_the_cost_axes(client):
    """道の区分を入れ替えて区分を足すと、費用の軸の重さが漏れる。区分の入れ替えのほうを断る。"""
    assert (await client.put(PATH, json=DEFINITIONS, headers=AUTH_HEADERS)).status_code == 200
    wider = _surface("paved", "gravel", "soil")

    response = await client.put(ROAD_CLASSES_PATH, json=wider, headers=AUTH_HEADERS)

    assert response.status_code == 409
    assert "重さの無い区分 ['soil']" in response.json()["detail"]


def _vibration(per_km: dict[str, float]) -> dict:
    return {**DEFINITIONS, "burden": {"vibration": {
        **DEFINITIONS["burden"]["vibration"],
        "burden": {"kind": "categorical", "material": "class:surface_estimate", "per_km": per_km}}}}


async def _put_and_warnings(client, caplog, path: str, body: dict) -> list[str]:
    caplog.clear()
    with caplog.at_level("WARNING", logger="ridecompass.cost_axes"):
        assert (await client.put(path, json=body, headers=AUTH_HEADERS)).status_code == 200
    return [record.getMessage() for record in caplog.records if "分け方に無い区分の重さ" in record.getMessage()]


async def test_a_class_is_added_after_its_weight_and_removed_before_it_without_taking_the_axis_off(client, caplog):
    """区分を足すときは費用の軸へ重さを先に書け、消すときは区分を先に消せる。区分に無い重さは余りとして警告する（区分名の打ち間違い・
    消し忘れを知らせる）。"""
    def surplus(classes):
        return [f"費用の軸に分け方に無い区分の重さが残っています（vibration: 分け方に無い区分の重さ {classes}）"]

    assert await _put_and_warnings(client, caplog, PATH, _vibration({"paved": 0.0, "gravel": 0.6, "soil": 0.8})) == surplus(["soil"])
    assert await _put_and_warnings(client, caplog, ROAD_CLASSES_PATH, _surface("paved", "gravel", "soil")) == []
    assert await _put_and_warnings(client, caplog, ROAD_CLASSES_PATH, _surface("paved", "soil")) == surplus(["gravel"])
    assert await _put_and_warnings(client, caplog, PATH, _vibration({"paved": 0.0, "soil": 0.8})) == []

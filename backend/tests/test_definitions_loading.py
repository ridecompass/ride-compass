"""`services/definitions_loading.py: refresh_definitions`: DBの区分から作る材料を指す費用の軸の定義が読み込まれ、コードの宣言に無い
材料・体力の軸を指す定義と、今の費用の軸・道の段の行に無い名を指すひな形は、それを名指して起動を止める。

ここで見ないもの:
- 費用の軸の定義の検算（材料・区分の重さ） → `test_cost_axes.py`
- 較正値の読み込み → `test_tuning_overrides.py`
- 管理APIが今に無い名を指すひな形を断ること・区分と軸の書き込みがひな形から外すこと → `test_route_profile_admin_routes.py`
"""

import pytest
from pydantic import ValidationError
from sqlalchemy import insert

from app.domain.cost_axes import CostAxisDefinitions, current_cost_axes
from app.domain.road_classes import EMPTY_ROAD_CLASSES, class_material_id
from app.infrastructure.cost_axis_models import CostAxisDefinitionsRow
from app.infrastructure.cost_axis_repository import replace_cost_axes_row
from app.infrastructure.road_class_repository import replace_road_class_rows
from app.infrastructure.route_profile_models import RouteProfilesRow
from app.services.definitions_loading import refresh_definitions
from tests.cost_axes_fixture import cost_axes, rolling_road_classes
from tests.road_class_fixture import classification, fact_is, replaced_road_classes, road_classes

pytestmark = pytest.mark.asyncio(loop_scope="module")

#: 舗装の区分1つの分け方を、転がり抵抗の分け方にした区分（費用の軸の路面の抵抗の軸の物差しが指す）。
SURFACE = rolling_road_classes(
    road_classes({"surface": classification({"paved": [fact_is("highway", "residential")]})}), "surface", "paved")


async def test_cost_axes_reading_a_road_class_are_loaded(road_graph_session):
    """プロセスの区分が空のままでも、DBの区分を指す費用の軸の定義が読み込まれる（読めないと、起動も、本番を測る道具も
    止まる）。"""
    await replace_road_class_rows(road_graph_session, SURFACE)
    standard = cost_axes(rolling_class="paved").model_dump(mode="json")
    definitions = CostAxisDefinitions.model_validate({**standard, "burden": {"surface": {
        **standard["total_lens"], "scale": {"green": "paved", "red": "paved"},
        "burden": {"kind": "categorical", "material": class_material_id("surface"), "per_km": {"paved": 1.0}}}}})
    await replace_cost_axes_row(road_graph_session, definitions)
    await road_graph_session.commit()

    with replaced_road_classes(EMPTY_ROAD_CLASSES):
        await refresh_definitions(road_graph_session)

        assert current_cost_axes() == definitions


@pytest.mark.parametrize(
    ("change", "named"),
    [
        (lambda d: {**d, "burden": {"lighting": {**d["total_lens"], "burden": {
            "kind": "linear", "material": "removed_material", "points": [[0.0, 1.0]]}}}}, "removed_material"),
        (lambda d: {**d, "effort": {**d["effort"], "removed_axis": d["total_lens"]}}, "removed_axis"),
    ],
    ids=["材料", "体力の軸"],
)
async def test_definitions_naming_what_left_the_code_stop_the_start_naming_it(road_graph_session, change, named):
    """コードの宣言から消した材料・体力の軸を保存済みの定義が指していたら、外したり既定へ戻したりせず、それを名指して止まる
    （運用者が定義を直してから起動する）。"""
    raw = change(cost_axes().model_dump(mode="json"))
    await road_graph_session.execute(insert(CostAxisDefinitionsRow).values(only_one=True, definitions=raw))
    await road_graph_session.commit()

    with pytest.raises((RuntimeError, ValidationError), match=named):
        await refresh_definitions(road_graph_session)


async def test_route_profiles_naming_what_is_not_there_stop_the_start_naming_it(road_graph_session):
    """管理APIを通らずに入った行（バックアップから戻した等）が今の軸に無い名を指していたら、外さずに名指して止まる
    （黙って外すと、運営が書いたひな形が知らないうちに変わる）。"""
    await replace_road_class_rows(road_graph_session, SURFACE)
    await replace_cost_axes_row(road_graph_session, cost_axes(rolling_class="paved"))
    await road_graph_session.execute(insert(RouteProfilesRow).values(only_one=True, profiles={"profiles": [{
        "name": "夜", "description": "", "published": True, "road_avoidance": {},
        "cost_preference": {"strength": 1.0, "multipliers": {"removed_axis": 2.0}, "disabled_axes": []}}]}))
    await road_graph_session.commit()

    with replaced_road_classes(EMPTY_ROAD_CLASSES), pytest.raises(RuntimeError, match="removed_axis"):
        await refresh_definitions(road_graph_session)

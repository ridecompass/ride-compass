"""`infrastructure/ground_m_srs.py`: 地面の m の行が無い・投影が違う DB では、起動の照らしが止める。

ここで見ないもの: 写した平面でまとめる停止要因・立ち寄り先の中身 → `test_traffic.py`・立ち寄り先の作り直しのテスト
"""

import pytest
from sqlalchemy import text

from app.domain.geo import GROUND_M_SRID
from app.infrastructure.ground_m_srs import check_ground_m_srs
from tests.conftest import on_test_db


@on_test_db
@pytest.mark.parametrize(("change", "message"), [
    (f"DELETE FROM spatial_ref_sys WHERE srid = {GROUND_M_SRID}", "ありません"),
    (f"UPDATE spatial_ref_sys SET proj4text = '+proj=longlat +datum=WGS84 +no_defs' WHERE srid = {GROUND_M_SRID}",
     "投影が違います"),
])
async def test_startup_stops_without_the_row_as_declared(road_graph_session, change, message):
    """行が無いまま動くと写す式が落ち、投影が違うまま動くと古い投影でまとめる。止めるときは DB の管理者が打つ文を出す。
    変えた行は、足場がテストの後に巻き戻す。"""
    await check_ground_m_srs(road_graph_session)
    await road_graph_session.execute(text(change))
    with pytest.raises(RuntimeError, match=f"{message}.*INSERT INTO spatial_ref_sys"):
        await check_ground_m_srs(road_graph_session)

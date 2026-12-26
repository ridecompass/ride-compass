"""`infrastructure/ground_m_srs.py`: 表を作る処理が置いた行で写すと、投影を文字列で渡したときと同じ座標になり、行が無い・投影が
違う DB では起動の照らしが止める。

ここで見ないもの: 写した平面でまとめる停止要因・立ち寄り先の中身 → `test_traffic.py`・立ち寄り先の作り直しのテスト
"""

import pytest
from sqlalchemy import text

from app.domain.geo import GROUND_M_PROJ, GROUND_M_SRID, ground_m_sql
from app.infrastructure.ground_m_srs import check_ground_m_srs
from tests.conftest import on_test_db


@on_test_db
async def test_the_row_projects_points_as_the_projection_text_does(road_graph_session):
    """番号で写した座標が文字列の投影と違うと、停止要因・立ち寄り先をまとめる距離が地面の m からずれる。点は投影の中心の
    近く（東京）と遠い所（北海道・沖縄）。"""
    rows = (await road_graph_session.execute(text(f"""
        SELECT ST_X(a), ST_Y(a), ST_X(b), ST_Y(b)
        FROM (VALUES (139.767, 35.681), (141.354, 43.062), (127.681, 26.212)) AS p(lon, lat),
             LATERAL (SELECT ST_SetSRID(ST_MakePoint(lon, lat), 4326) AS geom) g,
             LATERAL (SELECT {ground_m_sql("g.geom")} AS a, ST_Transform(g.geom, '{GROUND_M_PROJ}') AS b) t
    """))).all()
    assert [(ax, ay) for ax, ay, _, _ in rows] == [pytest.approx((bx, by), abs=1e-6) for _, _, bx, by in rows]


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

"""地面の m の投影（`domain/geo.py: GROUND_M_PROJ`）を、PostGIS の`spatial_ref_sys`の1行（`domain/geo.py: GROUND_M_SRID`）として置く。

行は拡張が持ち込む表にあり、ORM の宣言の外にある。まっさらな DB では表を作るときに足し、今の DB へは DB の管理者が入れる
（アプリの利用者は表を読めるだけ）。動き出す前には照らすだけで書かない。行が無い・違うまま動くと、写す式が落ちるか、古い投影でまとめる。
行は`pg_dump`の書き出しに入り、戻すと戻る（PostGIS は自分の配る番号の外の行を拡張の設定の表として書き出させる）。
"""

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.domain.geo import GROUND_M_PROJ, GROUND_M_SRID

#: DB の管理者が打つ文（`ON CONFLICT`で投影が違う行も書き直す）。
UPSERT_SQL = (f"INSERT INTO spatial_ref_sys (srid, proj4text) VALUES ({GROUND_M_SRID}, '{GROUND_M_PROJ}') "
              f"ON CONFLICT (srid) DO UPDATE SET proj4text = EXCLUDED.proj4text")


async def _read_proj(conn: AsyncConnection | AsyncSession) -> str | None:
    return (await conn.execute(text("SELECT proj4text FROM spatial_ref_sys WHERE srid = :srid"),
                               {"srid": GROUND_M_SRID})).scalar_one_or_none()


async def insert_ground_m_srs(conn: AsyncConnection) -> None:
    """行を置く（まっさらな DB 向け）。表へ書く権限が無ければ、何を打てばよいかを告げて止まる。"""
    if await _read_proj(conn) == GROUND_M_PROJ:
        return
    # `ON CONFLICT DO UPDATE`は両方の権限が要る（`has_table_privilege`に並べて渡すと、どちらか1つで真になる）。
    if not (await conn.execute(text("SELECT has_table_privilege('spatial_ref_sys', 'INSERT') "
                                    "AND has_table_privilege('spatial_ref_sys', 'UPDATE')"))).scalar_one():
        raise RuntimeError(f"このDBの利用者は spatial_ref_sys へ書けません。スーパーユーザーで先に実行してください: {UPSERT_SQL};")
    await conn.execute(text(UPSERT_SQL))


async def check_ground_m_srs(session: AsyncSession) -> None:
    """行があり、投影が`GROUND_M_PROJ`と一致するかを照らす。違えば何を打てばよいかを告げて止まる。"""
    current = await _read_proj(session)
    if current != GROUND_M_PROJ:
        found = "ありません" if current is None else f"の投影が違います（DB: {current}）"
        raise RuntimeError(f"spatial_ref_sys に SRID {GROUND_M_SRID} の行{found}。"
                           f"DBの管理者で実行してから起動してください: {UPSERT_SQL};")

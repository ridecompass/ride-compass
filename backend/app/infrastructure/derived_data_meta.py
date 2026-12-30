"""派生データの世代（1行のみ、id=1固定）と、今の派生の表を作った取込（`derived_source_runs`）。

世代は、派生の作り直しが作り直した表を入れ替えるたびに進める単調カウンタで、読み手は中身が作り直されたかをこの値で
見分ける。生データの世代と一緒に読める（`get_revisions`）。

**作り直しに使った取込の記録（`derived_source_runs`）では代用できない。** 同じ取込runのままバッチをもう一度
回す（バッチ側のバグ修正後の再実行、`derive_cli.py`の再実行）と値は変わりうるのに、
記録は変わらないためである。「中身を書き直した」という事実を
表せるのは書いた側が進めるカウンタだけである。

行は表を作るとき（`road_graph_repository.py: create_tables`が`insert_first_revision`を呼ぶ）に世代0で入り、
読み手と`bump_revision`は行があるものとして読み書きする。
"""

from dataclasses import dataclass

import asyncpg
from sqlalchemy import BigInteger, CheckConstraint, ForeignKey, Integer, String, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from app.infrastructure.orm_base import Base
from app.infrastructure.source_models import succeeded_run_count


class DerivedDataMetaRow(Base):
    __tablename__ = "derived_data_meta"
    __table_args__ = (CheckConstraint("id = 1", name="derived_data_meta_single_row"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    revision: Mapped[int] = mapped_column(Integer, nullable=False)


class DerivedSourceRunRow(Base):
    """今の`public`の派生の表を作った取込。ソースごとに1行。

    そのソースを読む段が全部流れたら作り直しを始めた時点の成功した最新の取込を、そうでなければ前回の記録を書く。作り直す派生の表と一緒に作業用のスキーマで書き、表ごと入れ替える（`derive_cli.py`）——
    段が読んだ生データがこの記録と一致するのは、取込と作り直しが同時に走らないためである。
    """

    __tablename__ = "derived_source_runs"

    source: Mapped[str] = mapped_column(String, primary_key=True)
    run_id: Mapped[int] = mapped_column(BigInteger, ForeignKey("source_runs.run_id"), nullable=False)


@dataclass(frozen=True)
class DataRevisions:
    """派生データの世代と生データの世代。"""

    #: 派生データの世代。
    derived: int
    #: 生データの世代（`source_models.py: succeeded_run_count`）。取込だけを流したときは
    #: 派生の世代が動かないため、別に持つ。
    imported: int


async def get_revisions(session: AsyncSession) -> DataRevisions:
    """派生データの世代と生データの世代を1回の問い合わせで読む。"""
    row = (await session.execute(select(DerivedDataMetaRow.revision, succeeded_run_count()))).one()
    return DataRevisions(derived=row[0], imported=row[1])


async def insert_first_revision(conn: AsyncConnection) -> None:
    """世代の1行を世代0で入れる。既にあれば何もしない。"""
    await conn.execute(insert(DerivedDataMetaRow).values(id=1, revision=0).on_conflict_do_nothing())


async def bump_revision(conn: asyncpg.Connection) -> int:
    """世代を1つ進めて新しい値を返す。

    派生の表を入れ替えるトランザクションの中で呼ぶ——入れ替えと世代が別々にコミットされると、
    その間の読み手は新しい表を古い世代の鍵でキャッシュする。
    """
    revision: int = await conn.fetchval(
        "UPDATE derived_data_meta SET revision = revision + 1 RETURNING revision")
    return revision


async def replace_source_runs(conn: asyncpg.Connection, runs: dict[str, int]) -> None:
    """派生の表を作った取込を`runs`へ置き換える。"""
    await conn.execute(f"DELETE FROM {DerivedSourceRunRow.__tablename__}")
    await conn.executemany(
        f"INSERT INTO {DerivedSourceRunRow.__tablename__} (source, run_id) VALUES ($1, $2)", runs.items())


async def read_source_runs(conn: asyncpg.Connection) -> dict[str, int]:
    """今の`public`の派生の表を作った取込（ソース → run）。段を選んだ作り直しが、流さなかった段の分を残すために読む。"""
    return {row["source"]: row["run_id"] for row in await conn.fetch(
        f"SELECT source, run_id FROM public.{DerivedSourceRunRow.__tablename__}")}


"""本番の調査の道具（`scripts/run_probe.py`）が手元実行のプローブへ渡す接続情報で、本物のDBへ繋がるか。

差し替えるのは接続情報の置き場（ディスクの`.env.oracle.local`）と、チェックアウトの遅れの確かめ（網と
このチェックアウトの履歴を読む。`test_checkout_freshness.py`が見る）だけで、接続先はテストDB、
プローブは別プロセスのPythonとして本当に走らせる。

作り直しかバックアップが取込・作り直しの錠（`SOURCE_DATA_LOCK`）を排他で持つ間は、プローブを走らせずに断ることも見る。

ここで見ないもの: 接続文字列をasyncpgの形へ直す規則は`test_batch_common.py`、コンテナの中で走らせる経路
（`--in-container`）は本番VMへのSSHなので通さない。プローブの後ろの引数をそのまま渡すのはargparseの設定。
"""

import asyncio

import asyncpg
import pytest
from sqlalchemy import make_url

import _prod_env
import run_probe
from app.batch.common import SOURCE_DATA_LOCK, asyncpg_dsn
from tests.conftest import postgis_database_url

#: 繋ぐ先のテストDBを用意させる。
pytestmark = pytest.mark.usefixtures("road_graph_engine")


@pytest.fixture(autouse=True)
def _checkout_is_current(monkeypatch):
    monkeypatch.setattr(_prod_env, "require_current_checkout", lambda: None)


_PROBE = """
import asyncio
import os

import asyncpg


async def main():
    connection = await asyncpg.connect(os.environ["PROBE_ASYNCPG_DSN"])
    try:
        print(await connection.fetchval("SELECT 1"))
    finally:
        await connection.close()


asyncio.run(main())
"""


@pytest.fixture
def probe(tmp_path, monkeypatch):
    env_file = tmp_path / ".env.oracle.local"
    # 本番の接続文字列と同じく`ssl=`をクエリに持つ形。`prefer`はSSLの無いテストDBへも繋がる。
    env_file.write_text(f"DATABASE_URL={postgis_database_url()}?ssl=prefer\n", encoding="utf-8")
    monkeypatch.setattr(_prod_env, "prod_env_file", lambda: env_file)
    path = tmp_path / "probe.py"
    path.write_text(_PROBE, encoding="utf-8")
    return path


def test_a_probe_connects_with_plain_asyncpg_when_the_url_carries_the_sqlalchemy_ssl_query(probe, capfd):
    assert run_probe.main([str(probe)]) == 0
    assert capfd.readouterr().out.strip() == "1"


@pytest.mark.parametrize(("take", "database", "refused"), [
    ("pg_advisory_lock", None, True),
    ("pg_advisory_lock_shared", None, False),
    # 同じサーバーの別のDB（並べて走るテストのワーカーのDB等）の作り直しは、繋ぐDBの表を入れ替えない。
    ("pg_advisory_lock", "postgres", False),
])
async def test_a_probe_runs_only_while_no_rebuild_or_backup_holds_the_source_data_lock(
        probe, capfd, take, database, refused):
    # 作り直し・バックアップは排他で、取込は共有で持つ（`app/batch/derive_cli.py`・`app/batch/ingest.py`と同じ取り方）。
    holder_url = make_url(postgis_database_url())
    if database is not None:
        holder_url = holder_url.set(database=database)
    holder = await asyncpg.connect(asyncpg_dsn(holder_url.render_as_string(hide_password=False)))
    try:
        await holder.execute(f"SELECT {take}(hashtext($1))", SOURCE_DATA_LOCK)
        if refused:
            with pytest.raises(SystemExit, match="作り直しかDBのバックアップが走っている"):
                await asyncio.to_thread(run_probe.main, [str(probe)])
            assert capfd.readouterr().out.strip() == ""
        else:
            assert await asyncio.to_thread(run_probe.main, [str(probe)]) == 0
    finally:
        await holder.close()

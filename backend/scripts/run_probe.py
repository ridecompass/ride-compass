"""調査用スクリプトを本番DBに対して走らせる。

性能・データの計測は本番DBで行う（開発DBはスペックも中身も前提が違う）。その都度
接続先を手で組み立てると、環境変数の付け忘れ・SSHの引用の崩れで失敗する。ここへ寄せる。

    # 手元のPythonから本番DBを引く（読み取りのみの調査はこちら）
    python scripts/run_probe.py path/to/probe.py

    # 本番コンテナの中で走らせる（アプリと同じ環境・localhost接続で測りたいとき）
    python scripts/run_probe.py --in-container path/to/probe.py

    # プローブの後ろに書いた引数は、そのままプローブへ渡る
    python scripts/run_probe.py path/to/probe.py --bbox 35.65,139.72,35.71,139.80

手元実行の場合、プローブは次を環境変数から受け取る:

- `PROBE_DATABASE_URL`: 本番の接続文字列（SQLAlchemyの`create_async_engine`へ渡す形）
- `PROBE_ASYNCPG_DSN`: 同じ接続先を素の`asyncpg.connect`へ渡せる形にしたもの。SQLAlchemyの形の
  `ssl=`クエリをasyncpgは接続オプションと解さず、サーバーの実行時パラメータとして送って拒否される
- `BACKEND_DIR`: `app`パッケージのある場所

コンテナ実行の場合は`app.config.settings.database_url`を使い、素のasyncpgで繋ぐなら
`app.batch.common.asyncpg_dsn`を通す。

接続情報は`backend/.env.oracle.local`の`DATABASE_URL`と`SSH_COMMAND`から読む（在処の探し方は`_prod_env.py`）。

派生の作り直しかDBのバックアップが走っている間（取込・作り直し・バックアップが取るadvisory lockを排他で持つ間）は、
プローブを走らせずに断る。作り直しの最後の表の入れ替えは、入れ替える表を読む取引と錠を取り合い、作り直しの側が落ちる。
"""

import argparse
import asyncio
import os
import pathlib
import shlex
import subprocess
import sys

from _prod_env import BACKEND_DIR, read_prod_env
from _probe_env import PROBE_ASYNCPG_DSN, PROBE_DATABASE_URL

sys.path.insert(0, str(BACKEND_DIR))

import asyncpg

from app.batch.common import SOURCE_DATA_LOCK, asyncpg_dsn

_CONTAINER = "ridecompass-backend"

#: 鍵（`pg_advisory_lock(hashtext(名前))`の64ビット）を排他で持つ者がいるか。pg_locksは64ビットの鍵を上と下の32ビット
#: （classid・objid）に分けて見せる。勧告的な錠はDBごとに別だが、pg_locksはサーバーの全部のDBの錠を見せるので、繋いだDBに絞る。
_SOURCE_DATA_LOCKED_SQL = """
SELECT EXISTS (
    SELECT 1 FROM pg_locks, (SELECT hashtext($1)::bigint AS key) AS k
    WHERE locktype = 'advisory' AND mode = 'ExclusiveLock' AND granted AND objsubid = 1
      AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
      AND classid::bigint = (k.key >> 32) & 4294967295 AND objid::bigint = k.key & 4294967295
)
"""


async def _source_data_locked(database_url: str) -> bool:
    conn = await asyncpg.connect(asyncpg_dsn(database_url))
    try:
        return await conn.fetchval(_SOURCE_DATA_LOCKED_SQL, SOURCE_DATA_LOCK)
    finally:
        await conn.close()


def _run_locally(probe: pathlib.Path, probe_args: list[str], database_url: str) -> int:
    env = {
        **os.environ,
        PROBE_DATABASE_URL: database_url,
        PROBE_ASYNCPG_DSN: asyncpg_dsn(database_url),
        "BACKEND_DIR": str(BACKEND_DIR),
        "PYTHONIOENCODING": "utf-8",
    }
    return subprocess.call([sys.executable, str(probe), *probe_args], env=env)


def _run_in_container(probe: pathlib.Path, probe_args: list[str]) -> int:
    """プローブの本文を標準入力でコンテナ内のPythonへ流す（VMにもコンテナにもファイルを残さない）。"""
    ssh = read_prod_env("SSH_COMMAND").split()
    remote = " ".join(
        [f"sudo docker exec -i -w /app -e PYTHONPATH=/app {_CONTAINER} python -", *map(shlex.quote, probe_args)]
    )
    with probe.open("rb") as source:
        return subprocess.call([*ssh, remote], stdin=source)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("probe", type=pathlib.Path, help="走らせるPythonファイル")
    parser.add_argument(
        "--in-container",
        action="store_true",
        help="本番VMのbackendコンテナ内で走らせる（既定は手元のPythonから本番DBを引く）",
    )
    parser.add_argument("probe_args", nargs=argparse.REMAINDER, help="プローブへそのまま渡す引数")
    args = parser.parse_args(argv)
    if not args.probe.exists():
        raise SystemExit(f"{args.probe} がない")
    database_url = read_prod_env("DATABASE_URL")
    if asyncio.run(_source_data_locked(database_url)):
        raise SystemExit(
            "派生の作り直しかDBのバックアップが走っているので打たない（入れ替える表を読むと作り直しが落ちる）。終わってから打つ"
        )
    if args.in_container:
        return _run_in_container(args.probe, args.probe_args)
    return _run_locally(args.probe, args.probe_args, database_url)


if __name__ == "__main__":
    from _stdio import use_utf8_stdio

    use_utf8_stdio()
    raise SystemExit(main())

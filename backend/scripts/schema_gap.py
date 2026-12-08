"""実DBのスキーマと、ORMが宣言する形のGAPを出す。

**正本は実DBで、ORMの宣言は「あるべき姿」である。**一致は誰も保証していないので測る。

宣言の側も実DBに作らせてから比べる。同じ接続の一時スキーマ（`pg_temp`）へ宣言どおりの表を作り、
`public`の表とカタログを突き合わせて、最後に巻き戻す。制約・既定値・索引の式はPostgreSQLが
正規化した文字列（`pg_get_constraintdef`等）で比べるので、ORMの書き方と実DBの表記の違い
（括弧・型の付け方）では差が出ず、CHECKの式・主キー・一意・外部キーの中身の違いは差として出る。
名前は比べない——作った経路によって名前だけが違うものを差と数えないため。

比べるもの: 表・パーティションの切り方・列（型・NULL許容・既定値・格納の仕方）・制約（主キー・
一意・外部キー・CHECK・排他）・索引（制約が持つものを除く）。

母集団から外すのは、アプリのスキーマではない表——拡張が持ち込む表（PostGISの`spatial_ref_sys`等）と、
取込が作る子パーティション（ORMは親の表だけを宣言する）。どちらも名前ではなく実DBのカタログから引く。
子パーティションは問い合わせの中で外す——式を文字に戻す関数（`pg_get_expr`等）は表ごとに読むロックを
取るので、取込が子パーティションを入れ直す間の排他ロックを待ってしまう。

子パーティション（生データの区画）は、列のNULL許容だけを別に比べる。宣言はアダプタが必ず持つとした列
（`batch/ingest.py: partition_required_columns`）で、既定のプロファイルのソースごとに導く。実DBの側は
カタログの`attnotnull`を読むだけで、区画のロックを待たない。

一時スキーマは接続ごとのもので、作った表はトランザクションの巻き戻しで消える。`public`の表には
書かない。

実行方法（backendディレクトリから）:
    .venv\\Scripts\\python.exe scripts\\schema_gap.py                    # settings.database_url
    .venv\\Scripts\\python.exe scripts\\schema_gap.py --database-url ...
    .venv\\Scripts\\python.exe scripts\\run_probe.py scripts\\schema_gap.py   # 本番

差は2つに分ける。新しいコードの読み書きを壊しうる差（本番に足りない表・列・制約・索引、型・NULL許容・既定値の値の違い、
本番だけが持つ制約（宣言に無い列だけを見るCHECKを除く）・一意の索引、本番だけが持つNOT NULLで既定値の無い列）は落とす差で、1件でもあれば終了コード1。本番が宣言より
多く持つだけで、新しいコードが読みも書きもしない差（宣言に無い表、NULLを許すか既定値のある宣言に無い列、宣言に無い列だけを見るCHECK、宣言に無い既定値、一意でない索引、取り込まないソースの区画）は
出すだけで落とさない——古いコードが読む列を消すのは出したあとなので、出してから本番で消すまでの間も差は残る。それを消すのは、その差を持つ
本番の作業の issue の約束で、デプロイの約束ではない。
"""

import argparse
import asyncio
import re
import sys
from collections.abc import Iterable
from pathlib import Path
from typing import NamedTuple

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import create_async_engine

from app.batch.ingest import ingests, partition_required_columns, partition_table_name
from app.batch.source_profile import load_source_profile
from app.infrastructure.orm_base import declared_metadata
from app.infrastructure.source_models import SourceFeatureRow

_TABLES = """
SELECT c.relname AS table, coalesce(pg_get_partkeydef(c.oid), '') AS partition
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = :schema AND c.relkind IN ('r', 'p') AND NOT c.relispartition
  AND NOT EXISTS (SELECT 1 FROM pg_depend d
                  WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
"""

_COLUMNS = """
SELECT c.relname AS table, a.attname AS column,
       format_type(a.atttypid, a.atttypmod) AS type,
       CASE WHEN a.attnotnull THEN 'NOT NULL' ELSE 'NULL' END AS nullable,
       coalesce(pg_get_expr(d.adbin, d.adrelid), '') AS default,
       a.attstorage::text AS storage
FROM pg_attribute a
JOIN pg_class c ON c.oid = a.attrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
WHERE n.nspname = :schema AND c.relkind IN ('r', 'p') AND NOT c.relispartition
  AND a.attnum > 0 AND NOT a.attisdropped
"""

#: NOT NULLは列の側で比べる（PostgreSQL 18からは制約の表にも載る）。`columns`は制約が見る列（CHECKなら式が読む列）。
_CONSTRAINTS = """
SELECT c.relname AS table, con.contype::text AS kind, pg_get_constraintdef(con.oid) AS definition,
       array(SELECT a.attname::text FROM pg_attribute a
             WHERE a.attrelid = con.conrelid AND a.attnum = ANY(con.conkey)) AS columns
FROM pg_constraint con
JOIN pg_class c ON c.oid = con.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = :schema AND NOT c.relispartition AND con.contype <> 'n'
"""

#: 制約（主キー・一意・排他）が持つ索引は制約の側で比べる。
_INDEXES = """
SELECT c.relname AS table, pg_get_indexdef(ix.indexrelid) AS definition
FROM pg_index ix
JOIN pg_class c ON c.oid = ix.indrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = :schema AND NOT c.relispartition
  AND NOT EXISTS (SELECT 1 FROM pg_constraint con
                  WHERE con.conrelid = ix.indrelid AND con.conindid = ix.indexrelid
                    AND con.contype IN ('p', 'u', 'x'))
"""

#: 生データの区画の列ごとのNOT NULLと、親の表のNOT NULL。カタログの値だけを読む。
_PARTITION_COLUMNS = """
SELECT c.relname AS partition, a.attname AS column, a.attnotnull AS not_null, pa.attnotnull AS parent_not_null
FROM pg_inherits i
JOIN pg_class c ON c.oid = i.inhrelid
JOIN pg_attribute a ON a.attrelid = i.inhrelid AND a.attnum > 0 AND NOT a.attisdropped
JOIN pg_attribute pa ON pa.attrelid = i.inhparent AND pa.attname = a.attname
WHERE i.inhparent = to_regclass(:parent)
"""

_KIND = {"p": "主キー", "u": "一意", "f": "外部キー", "c": "CHECK", "x": "排他"}
_COLUMN_FIELDS = {"type": "型", "nullable": "NULL許容", "default": "既定値", "storage": "格納の仕方"}

#: どちらのスキーマの名前で修飾されたかは比べない。一時スキーマの表が同じ名前の`public`の表を
#: 隠すため、式の中の名前は片側だけ修飾されて出る。
_SCHEMA_PREFIX = re.compile(r"\b(?:public|pg_temp_\d+)\.")
_INDEX_HEAD = re.compile(r"^CREATE (UNIQUE )?INDEX \S+ ON (?:ONLY )?\S+ ")


def _plain(sql: str) -> str:
    return _SCHEMA_PREFIX.sub("", sql)


class _Catalog:
    """1つのスキーマの表・列・制約・索引を、名前を除いた比べられる形で持つ。"""

    def __init__(self, conn: Connection, schema: str):
        def rows(sql: str) -> Iterable:
            return conn.execute(text(sql), {"schema": schema}).mappings()

        self.tables = {r["table"]: r["partition"] for r in rows(_TABLES)}
        self.columns = {(r["table"], r["column"]): {f: _plain(r[f]) for f in _COLUMN_FIELDS}
                        for r in rows(_COLUMNS) if r["table"] in self.tables}
        #: 制約（表・種類・定義）→ 見る列。
        self.constraints = {(r["table"], _KIND.get(r["kind"], r["kind"]), _plain(r["definition"])): frozenset(r["columns"])
                            for r in rows(_CONSTRAINTS) if r["table"] in self.tables}
        self.indexes = {(r["table"], "索引", _INDEX_HEAD.sub(r"\1", _plain(r["definition"])))
                        for r in rows(_INDEXES) if r["table"] in self.tables}


class Gaps(NamedTuple):
    """実DBとORMの宣言の差。breaking は新しいコードの読み書きを壊しうる差（落とす）、surplus は本番が宣言より多く持つだけの差（出すだけ）。"""

    breaking: list[str]
    surplus: list[str]


def _differences(actual: _Catalog, declared: _Catalog) -> Gaps:
    breaking = [f"{t}: ORMが宣言しているが実DBに無い表" for t in declared.tables.keys() - actual.tables.keys()]
    surplus = [f"{t}: 実DBにあるがORMが宣言していない表" for t in actual.tables.keys() - declared.tables.keys()]
    both = declared.tables.keys() & actual.tables.keys()
    breaking += [f"{t}: パーティションの切り方が違う（実DB={actual.tables[t] or 'なし'} ORM={declared.tables[t] or 'なし'}）"
                 for t in both if actual.tables[t] != declared.tables[t]]

    for key in declared.columns.keys() | actual.columns.keys():
        if key[0] not in both:
            continue
        name = ".".join(key)
        if key not in actual.columns:
            breaking.append(f"{name}: ORMが宣言しているが実DBに無い列")
        elif key not in declared.columns:
            column = actual.columns[key]
            # 新しいコードは宣言に無い列へ値を渡さないので、NOT NULLで既定値が無ければ書き込みが断られる。
            writable = column["nullable"] == "NULL" or column["default"]
            (surplus if writable else breaking).append(f"{name}: 実DBにあるがORMが宣言していない列")
        else:
            for f, label in _COLUMN_FIELDS.items():
                if actual.columns[key][f] == declared.columns[key][f]:
                    continue
                line = f"{name}: {label}が違う（実DB={actual.columns[key][f] or 'なし'} ORM={declared.columns[key][f] or 'なし'}）"
                # 宣言に無い既定値は、どの書き手も値を省かない列にだけ残る（省く書き手の要る既定値は宣言が持つ）。
                (surplus if f == "default" and not declared.columns[key][f] else breaking).append(line)

    for side, only in (("ORMが宣言しているが実DBに無い", declared.constraints.keys() - actual.constraints.keys()),
                       ("ORMが宣言しているが実DBに無い", declared.indexes - actual.indexes)):
        breaking += [f"{table}: {side}{kind} {definition}" for table, kind, definition in only if table in both]
    # 本番だけが持つCHECKは、見る列が全部宣言に無ければ（宣言から消して本番に残る列だけを見るなら）、新しいコードは
    # その列へ値を渡さないので書き込みを断らない。
    for constraint in actual.constraints.keys() - declared.constraints.keys():
        table, kind, definition = constraint
        if table not in both:
            continue
        columns = actual.constraints[constraint]
        unread = kind == "CHECK" and bool(columns) and all((table, column) not in declared.columns for column in columns)
        (surplus if unread else breaking).append(f"{table}: 実DBにあるがORMが宣言していない{kind} {definition}")
    # 本番だけが持つ索引は、一意なら新しいコードの書き込みを断りうるが、一意でなければ読み書きに効かない。
    for table, kind, definition in actual.indexes - declared.indexes:
        if table in both:
            (breaking if definition.startswith("UNIQUE ") else surplus).append(f"{table}: 実DBにあるがORMが宣言していない{kind} {definition}")
    return Gaps(sorted(breaking), sorted(surplus))


def _nullable(not_null: bool) -> str:
    return "NOT NULL" if not_null else "NULL"


def _partition_differences(conn: Connection) -> Gaps:
    """生データの区画の列のNULL許容と、アダプタの宣言との差。宣言に無いソースの区画は、親の表と同じであるべき。
    取り込まないソースの区画は、列を比べずに、残っていることを本番が多く持つ差として出す（読み書きする者が居ない）。"""
    sources = load_source_profile(None).sources
    declared = {partition_table_name(spec.name): partition_required_columns(spec) for spec in sources if ingests(spec)}
    unused = {partition_table_name(spec.name) for spec in sources if not ingests(spec)}
    breaking: list[str] = []
    surplus: set[str] = set()
    for r in conn.execute(text(_PARTITION_COLUMNS),
                          {"parent": f"public.{SourceFeatureRow.__tablename__}"}).mappings():
        if r["partition"] in unused:
            surplus.add(f"{r['partition']}: 取り込まないソースの区画が実DBにある")
            continue
        expected = r["parent_not_null"] or r["column"] in declared.get(r["partition"], ())
        if r["not_null"] != expected:
            breaking.append(f"{r['partition']}.{r['column']}: NULL許容が違う"
                            f"（実DB={_nullable(r['not_null'])} 宣言={_nullable(expected)}）")
    return Gaps(breaking, sorted(surplus))


def collect_gaps(conn: Connection) -> Gaps:
    """`conn`のDBの`public`と、ORMの宣言を一時スキーマへ作ったものとの差。何も残さない。"""
    transaction = conn.begin_nested() if conn.in_transaction() else conn.begin()
    try:
        # 式を文字に戻すときに`public`の表へ読むロックを取るので、表を入れ替える相手と重なっても待ち続けない。
        conn.execute(text("SET LOCAL lock_timeout = '5s'"))
        declared_metadata().create_all(
            conn.execution_options(schema_translate_map={None: "pg_temp"}), checkfirst=False)
        temp: str = conn.execute(text("SELECT nspname FROM pg_namespace WHERE oid = pg_my_temp_schema()")).scalar_one()
        gaps = _differences(_Catalog(conn, "public"), _Catalog(conn, temp))
        partitions = _partition_differences(conn)
        return Gaps(sorted(gaps.breaking + partitions.breaking), sorted(gaps.surplus + partitions.surplus))
    finally:
        transaction.rollback()


async def _collect(url: str) -> Gaps:
    engine = create_async_engine(url)
    try:
        async with engine.connect() as conn:
            return await conn.run_sync(collect_gaps)
    finally:
        await engine.dispose()


def main() -> int:
    parser = argparse.ArgumentParser(description="実DBとORM宣言のGAPを出す")
    parser.add_argument("--database-url", default=None)
    args = parser.parse_args()
    from _probe_env import probe_database_url

    gaps = asyncio.run(_collect(probe_database_url(args.database_url)))
    if gaps.surplus:
        print(f"本番が宣言より多く持つ差 {len(gaps.surplus)} 件（落とさない。消すのは、その差を持つ本番の作業）")
        for gap in gaps.surplus:
            print(f"  {gap}")
    if not gaps.breaking:
        print("GAP なし（新しいコードの読み書きを壊しうる差が無い）")
        return 0
    print(f"GAP {len(gaps.breaking)} 件")
    for gap in gaps.breaking:
        print(f"  {gap}")
    return 1


if __name__ == "__main__":
    from _stdio import use_utf8_stdio

    use_utf8_stdio()
    raise SystemExit(main())

"""`scripts/removed_names.py`の、消えた名前の取り方と、それを書いた文の探し方のテスト。

一時ディレクトリに作った小さなリポジトリで、名前を消すコミットを作って確かめる。
"""

import json
import textwrap
from pathlib import Path

import pytest
from git_repo import git
from script_module import load_script

rn = load_script("removed_names")


def _write(root: Path, files: dict[str, str]) -> None:
    for relative, text in files.items():
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(textwrap.dedent(text), encoding="utf-8")


def _repository(root: Path) -> None:
    git(root, "init", "-q", "-b", "master")
    _write(root, {
        "app/kept.py": """\
            def kept_name():
                pass


            def gone_name():
                pass
        """,
        "app/old_module.py": "OLD_VALUE = 1\n",
        "app/caller.py": '# gone_name を呼ぶ\nLABEL = "kept_name"\n',
        "app/table.ts": "export const GoneTable = 1;\n",
        "docs/guide.md": "`gone_name`・`kept_name`・`old_module.py`・`old_module`・`GoneTable`・events。\n",
        "docs/records/old.md": "`gone_name`\n",
    })
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "前")


def test_finds_prose_naming_what_the_range_removed(tmp_path):
    """範囲で消えた定義名と消えたファイルの名前を、維持する文書とコメントから拾う。今もコードにある名前・記録・1語の名前は拾わない。"""
    _repository(tmp_path)
    _write(tmp_path, {"app/kept.py": "def kept_name():\n    pass\n"})
    (tmp_path / "app/old_module.py").unlink()
    git(tmp_path, "add", "-A")
    git(tmp_path, "commit", "-q", "-m", "消す")

    names = rn.removed_names(tmp_path, "HEAD^..HEAD")

    assert names == {"gone_name", "old_module", "old_module.py", "OLD_VALUE"}
    assert rn.prose_hits(tmp_path, names) == [
        "app/caller.py:1: gone_name",
        "docs/guide.md:1: gone_name",
        "docs/guide.md:1: old_module.py",
        "docs/guide.md:1: old_module",
    ]


def test_counts_uncommitted_removals_from_the_merge_base(tmp_path):
    """範囲を省くと、origin の master との合流点から、まだコミットしていない変更までを見る。"""
    _repository(tmp_path)
    git(tmp_path, "update-ref", "refs/remotes/origin/master", "HEAD")
    _write(tmp_path, {"app/table.ts": "export const KeptTable = 1;\n"})

    assert rn.removed_names(tmp_path, None) == {"GoneTable"}


def test_finds_quoted_screen_words_the_range_removed_from_the_dictionary(tmp_path):
    """辞書から消えた・変わった値を、対になる囲みの中でだけ拾う。今の辞書の値・文書の見出し・置き換えを除いて1字の値は拾わない。
    コードの文字列はテストのファイル（テスト名）でだけ拾う。"""
    git(tmp_path, "init", "-q", "-b", "master")
    before = {"route": {"targetDistance": "距離を指定", "basic": "基本", "count": "{count}回", "tab": "合成{number}",
                        "kept": "指定なし", "heading": "走りの記録"}}
    _write(tmp_path, {"frontend/messages/ja.json": json.dumps(before, ensure_ascii=False, indent=2) + "\n"})
    git(tmp_path, "add", "-A")
    git(tmp_path, "commit", "-q", "-m", "前")
    after = {"route": {"kept": "指定なし", "noDistanceUsage": "距離を指定せずに作ります。", "tab": "組み合わせ{number}"}}
    _write(tmp_path, {
        "frontend/messages/ja.json": json.dumps(after, ensure_ascii=False, indent=2) + "\n",
        "docs/guide.md": """\
            ## 走りの記録
            「距離を指定」の入り切り。距離を指定せずに作る。「基本」タブと「合成2」と`合成コスト/長さ`。
            下記「走りの記録」。「5回」。「指定なし」。
        """,
        "app/view.py": '"""基本`value`を返す。"""\n',
        "app/view.ts": 'export const label = "「基本」";\n',
        "app/view.test.ts": 'it("「基本」で閉じる", () => {});\n',
    })
    git(tmp_path, "add", "-A")
    git(tmp_path, "commit", "-q", "-m", "消す")

    words = rn.removed_words(tmp_path, "HEAD^..HEAD")

    assert words == {"距離を指定", "基本", "合成{number}"}
    assert rn.prose_hits(tmp_path, set(), words) == [
        "app/view.test.ts:1: 基本",
        "docs/guide.md:2: 距離を指定",
        "docs/guide.md:2: 基本",
        "docs/guide.md:2: 合成2",
    ]


def test_reads_descriptions_of_removed_definitions_from_the_version_before(tmp_path):
    """消えた定義の説明を消す前の版から読む（説明を書き直して定義の行だけを消した差分でも）。"""
    git(tmp_path, "init", "-q", "-b", "master")
    _write(tmp_path, {
        "app/bar.tsx": """\
            /**
             * 「作る」の左に置く1行。
             */
            export function GoneLead() {
              return 1;
            }
        """,
        "app/helper.py": '''\
            def gone_helper():
                """「保存」の隣に出す。"""
        ''',
    })
    git(tmp_path, "add", "-A")
    git(tmp_path, "commit", "-q", "-m", "前")
    _write(tmp_path, {
        "app/bar.tsx": """\
            /**
             * 見出しの右に置く「作る」。
             */
            export function KeptButton() {
              return 1;
            }
        """,
        "app/helper.py": "",
    })
    git(tmp_path, "add", "-A")
    git(tmp_path, "commit", "-q", "-m", "消す")

    descriptions = rn.removed_descriptions(tmp_path, "HEAD^..HEAD", rn.removed_names(tmp_path, "HEAD^..HEAD"))

    assert descriptions == {"GoneLead": "「作る」の左に置く1行。", "gone_helper": "「保存」の隣に出す。"}


def test_stops_with_the_reason_when_the_version_before_cannot_be_read(tmp_path, monkeypatch):
    """消す前の版を読めなければ、どの版かと git の応答を出して落ちる（空の中身として続けると、説明が欠けたまま出る）。"""
    _repository(tmp_path)
    missing = "0" * 40
    patch = (f"commit {missing}\n"
             "diff --git a/app/kept.py b/app/kept.py\n--- a/app/kept.py\n+++ b/app/kept.py\n"
             "@@ -5 +4,0 @@\n-def gone_name():\n")
    monkeypatch.setattr(rn, "_range_output", lambda *_args: [patch])

    with pytest.raises(RuntimeError, match=rf"{missing}\^:app/kept.py を読めない（.*missing）"):
        rn.removed_descriptions(tmp_path, "HEAD^..HEAD", {"gone_name"})

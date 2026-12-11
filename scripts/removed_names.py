"""範囲で消えた名前を、今の維持する対象の人が読む文と、置き場の開いた issue から探す。

撤去のあとに、消えた名前を今のもののように名指す文が残るのを見つける。消えた名前は次の3つで、今の作業ツリーに無いものに限る。
  - 範囲の各コミットの削除行にある定義名（`DEFINITIONS`の形の複合の名前。今の作業ツリーのコードの字句に無いもの）
  - 範囲で消えた・改名されたファイルの前の名前と、拡張子を除いた複合の名前（今の作業ツリーのファイル名とコードの字句に無いもの）
  - 範囲の各コミットで辞書（`MESSAGES`）の削除行にある値＝画面の語（今の辞書の値と、維持する文書の見出しに同じものが
    無いもの。文書は自分の節を「見出し」と名指す）。画面の語は区切りの無い日本語で、基本・地点のような短い語は一般の語として
    文の至る所に現れるので、開きと閉じが対になる囲み（`QUOTES`）に囲まれた所だけを引く（文書とコメントは画面の語をこの形で
    名指す）。値の中の`{名前}`は文字と数字の続きに当て、`{名前}`を除いて日本語が2字に満たない値（`{count}回`・`[{names}]`）は、
    囲みの中の何にでも当たるので引かない。`select`・`plural`の入れ子の`{}`を持つ値は形が定まらないので引かない。
消えた定義の、消す前の版の説明（直前のコメントと、Python の docstring）も出し、説明が囲んだ画面の語を、位置（上下左右・隣）で
語る文を引く。部品を消すと、今も実在する画面の語を、消えた部品の置き場で語る文が残る。
探す先は、維持する対象（`repo_population.py: is_maintained_prose`）の人が読む文（テストのファイル（`review_checks.py: is_test`）は、
テスト名を文字列で書くので全文）と、置き場の開いた issue の題名と本文。
出すのは候補で、断りつきで経緯を書いた文と、たまたま同じ綴りの外の名前は、読んで外す。

使い方: python scripts/removed_names.py [<範囲>] [--no-issues]
  範囲（`A..B`）を省くと、origin の master との合流点から今の作業ツリーまで（まだコミットしていない変更を含む）。
  開いた issue は`gh issue list`を1回打って読む。担当は置き場を読めるよう`GH_TOKEN=$FLOW_BOT_TOKEN`を付ける。
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path

from repo_git import merge_base, run
from repo_population import (
    JAPANESE,
    code_text,
    is_maintained_prose,
    prose_text,
    read_text,
    repository_files,
)
from review_checks import is_test

ROOT = Path(__file__).resolve().parents[1]
TASKS_REPO = "ridecompass/ride-compass-tasks"
MESSAGES = "frontend/messages/ja.json"
#: 画面の語を名指すときの囲み（開き→閉じ）。
QUOTES = {"「": "」", "『": "』", "“": "”", '"': '"', "`": "`"}

_PY = {".py"}
_TS = {".ts", ".tsx", ".js", ".mjs", ".cjs"}
_NAME = r"([A-Za-z_$][A-Za-z0-9_$]*)"
#: 拡張子ごとの定義の形。字下げした`名前: 型`は、クラスの欄・引数・interface の欄（消えると名指しが残りやすいが、定義名ではない）。
DEFINITIONS: dict[frozenset[str], tuple[re.Pattern[str], ...]] = {
    frozenset(_PY): (
        re.compile(rf"^\s*(?:async\s+)?def\s+{_NAME}"),
        re.compile(rf"^\s*class\s+{_NAME}"),
        re.compile(rf"^{_NAME}\s*(?::[^=]+)?=(?!=)"),
        re.compile(rf"^\s+{_NAME}\s*:\s*[A-Za-z_\[\"'(]"),
    ),
    frozenset(_TS): (
        re.compile(rf"^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\*?\s+{_NAME}"),
        re.compile(rf"^\s*(?:export\s+)?(?:abstract\s+)?class\s+{_NAME}"),
        re.compile(rf"^\s*(?:export\s+)?(?:const|let|var)\s+{_NAME}"),
        re.compile(rf"^\s*(?:export\s+)?(?:declare\s+)?(?:type|interface|enum)\s+{_NAME}"),
        re.compile(rf"^\s+(?:readonly\s+)?{_NAME}\??\s*:\s*[A-Za-z_\[\"'({{]"),
    ),
}
#: 名前に数えるのは、下線か小文字から大文字への境を持つ複合の名前だけ（`events`・`catch`のような1語は、文の中の一般の語と
#: 見分けられない）。
COMPOUND = re.compile(r"[A-Za-z0-9]_[A-Za-z0-9]|[a-z0-9][A-Z]")
_TOKEN = re.compile(r"[A-Za-z_$][A-Za-z0-9_$]*")


def _patterns(rel_path: str) -> tuple[re.Pattern[str], ...]:
    suffix = Path(rel_path).suffix
    return next((patterns for suffixes, patterns in DEFINITIONS.items() if suffix in suffixes), ())


def _defined(rel_path: str, lines: list[str]) -> set[str]:
    patterns = _patterns(rel_path)
    return {m.group(1) for line in lines for p in patterns if (m := p.match(line)) and COMPOUND.search(m.group(1))}


def _tokens_in_code(root: Path, files: list[str]) -> set[str]:
    """今の作業ツリーのコード（人が読む文を除く）に現れる字句。定義・引数・import・モジュールの名前を含む。"""
    tokens: set[str] = set()
    for rel_path in files:
        if is_maintained_prose(rel_path) and not rel_path.endswith(".md"):
            tokens |= set(_TOKEN.findall(code_text(rel_path, read_text(root / rel_path))))
    return tokens


_FILE_HEADER = re.compile(r"^diff --git a/(.+?) b/")


def _removed_lines(patch: str) -> dict[str, list[str]]:
    """差分の削除行を、前の版のファイルごとに。ファイルの見出し（`diff --git`から最初の`@@`まで）は読まない
    （消した行が`-- `で始まるSQLのコメントなら、削除行も`--- `で始まる）。"""
    by_file: dict[str, list[str]] = {}
    current, in_header = None, False
    for line in patch.splitlines():
        if m := _FILE_HEADER.match(line):
            current, in_header = m.group(1), True
        elif line.startswith("@@"):
            in_header = False
        elif not in_header and current is not None and line.startswith("-"):
            by_file.setdefault(current, []).append(line[1:])
    return by_file


def _gone_files(name_status: str) -> set[str]:
    """消えた・改名されたファイルの前のパス（`git ... --name-status --diff-filter=DR`の出力から）。"""
    gone = set()
    for line in name_status.splitlines():
        fields = line.split("\t")
        if len(fields) >= 2 and fields[0][:1] in "DR":
            gone.add(fields[1])
    return gone


def _range_output(root: Path, rev_range: str | None, log_args: list[str], diff_args: list[str],
                  paths: tuple[str, ...] = ()) -> list[str]:
    """範囲の各コミットの`git log`の出力。範囲を省くと、合流点からの各コミットと、まだコミットしていない変更の`git diff`。"""
    if rev_range is not None:
        return [run("log", *log_args, rev_range, "--", *paths, cwd=root, check=True).stdout]
    return [run("log", *log_args, f"{merge_base(cwd=root)}..HEAD", "--", *paths, cwd=root, check=True).stdout,
            run("diff", *diff_args, "HEAD", "--", *paths, cwd=root, check=True).stdout]


def removed_names(root: Path, rev_range: str | None) -> set[str]:
    """範囲で消えた定義名とファイルの名前のうち、今の作業ツリーに無いもの。"""
    patches = _range_output(root, rev_range, ["-p", "-U0", "--format="], ["-U0"])
    statuses = _range_output(root, rev_range, ["--format=", "--name-status", "--diff-filter=DR"],
                             ["--name-status", "--diff-filter=DR"])
    removed = set()
    for patch in patches:
        for rel_path, lines in _removed_lines(patch).items():
            removed |= _defined(rel_path, lines)
    files = repository_files(root)
    alive = _tokens_in_code(root, files) | {Path(f).name for f in files} | {Path(f).stem for f in files}
    for gone in set().union(*map(_gone_files, statuses)):
        removed.add(Path(gone).name)
        if COMPOUND.search(Path(gone).stem):
            removed.add(Path(gone).stem)
    return removed - alive


_COMMENT_LINE = re.compile(r"^\s*(?:/\*\*?|\*/|\*|//|#:?)\s?(.*?)\s*(?:\*/)?\s*$")
_DOCSTRING_OPEN = re.compile(r'^\s*[rbuf]*("""|\'\'\')')


def _description(rel_path: str, lines: list[str], at: int) -> str:
    """`lines`の`at`行目の定義の説明。直前に続くコメントの行と、Python は直後の docstring。"""
    start = at
    while start > 0 and _COMMENT_LINE.match(lines[start - 1]):
        start -= 1
    parts = [_COMMENT_LINE.match(line).group(1) for line in lines[start:at]]
    if rel_path.endswith(".py") and at + 1 < len(lines) and (m := _DOCSTRING_OPEN.match(lines[at + 1])):
        for line in lines[at + 1:]:
            parts.append(line.strip().strip(m.group(1)).strip())
            if line.count(m.group(1)) >= (2 if line is lines[at + 1] else 1):
                break
    return "".join(part for part in parts if part)


_COMMIT = re.compile(r"^commit ([0-9a-f]{40})$")
_HUNK = re.compile(r"^@@ -(\d+)")


def removed_descriptions(root: Path, rev_range: str | None, names: set[str]) -> dict[str, str]:
    """`names`の定義の、消す前の版での説明（説明の無い定義は出さない）。定義の行だけを消して説明を書き直した差分もあるので、
    説明は削除行でなく消す前の版のファイルから読む。"""
    sources: dict[tuple[str, str], list[str]] = {}

    def before(base: str, rel_path: str) -> list[str]:
        if (base, rel_path) not in sources:
            sources[base, rel_path] = run("show", f"{base}:{rel_path}", cwd=root).stdout.splitlines()
        return sources[base, rel_path]

    descriptions: dict[str, str] = {}
    for patch in _range_output(root, rev_range, ["-p", "-U0", "--format=commit %H"], ["-U0"]):
        base, current, line_no, in_header = "HEAD", None, 0, False
        for line in patch.splitlines():
            if m := _COMMIT.match(line):
                base = f"{m.group(1)}^"
            elif m := _FILE_HEADER.match(line):
                current, in_header = m.group(1), True
            elif m := _HUNK.match(line):
                in_header, line_no = False, int(m.group(1))
            elif not in_header and current is not None and line.startswith("-"):
                for name in _defined(current, [line[1:]]) & names - descriptions.keys():
                    if text := _description(current, before(base, current), line_no - 1):
                        descriptions[name] = text
                line_no += 1
    return descriptions


#: 画面の語を置き場で語る形の、置き場の語（`下の「語」`・`「語」の左`）。
_SIDES = "上下左右横隣"


def quoted_words(descriptions: dict[str, str]) -> set[str]:
    """説明が囲みの中に書いた画面の語（日本語が2字以上のもの）。"""
    words = set()
    for text in descriptions.values():
        for opening, closing in QUOTES.items():
            pattern = rf"{re.escape(opening)}([^{re.escape(opening + closing)}\n]+){re.escape(closing)}"
            words |= {w for w in re.findall(pattern, text) if len(JAPANESE.findall(w)) >= 2}
    return words


def _maintained_prose(root: Path) -> Iterator[tuple[str, str]]:
    """維持する対象のファイルごとの人が読む文（テストのファイルは、テスト名を文字列で書くので全文）。"""
    for rel_path in repository_files(root):
        if is_maintained_prose(rel_path):
            text = read_text(root / rel_path)
            yield rel_path, text if is_test(rel_path) else prose_text(rel_path, text)


def position_hits(root: Path, words: set[str]) -> list[str]:
    """維持する対象の人が読む文が、画面の語を置き場で語る所（`パス:行: 語り`）。"""
    if not words:
        return []
    quoted = "|".join(rf"{re.escape(o)}(?:{'|'.join(map(re.escape, sorted(words)))}){re.escape(c)}" for o, c in QUOTES.items())
    pattern = re.compile(rf"[{_SIDES}]の(?:{quoted})|(?:{quoted})の[{_SIDES}]")
    return [f"{rel_path}:{prose.count(chr(10), 0, m.start()) + 1}: {m[0]}"
            for rel_path, prose in _maintained_prose(root) for m in pattern.finditer(prose)]


_PLACEHOLDER = re.compile(r"\{[^{}]*\}")
#: 見出しの語。末尾の括弧書き（`地点（`derive_places.py`）`の括弧）を除いた形で名指される。
_HEADING = re.compile(r"^#+\s+(.+?)(?:（[^（）]*）)?\s*$", re.MULTILINE)
_MESSAGE_LINE = re.compile(r'^\s*"[^"]+"\s*:\s*("(?:[^"\\]|\\.)*")')


def _messages(value: object) -> set[str]:
    if isinstance(value, dict):
        return set().union(*map(_messages, value.values()))
    return {value} if isinstance(value, str) else set()


def removed_words(root: Path, rev_range: str | None) -> set[str]:
    """範囲で辞書から消えた・変わった値のうち、今の辞書に同じ値が無いもの（入れ子の`{}`を持つ値を除く）。"""
    removed = set()
    for patch in _range_output(root, rev_range, ["-p", "-U0", "--format="], ["-U0"], (MESSAGES,)):
        for line in _removed_lines(patch).get(MESSAGES, []):
            if m := _MESSAGE_LINE.match(line):
                removed.add(json.loads(m.group(1)))
    current = read_text(root / MESSAGES)
    alive = _messages(json.loads(current)) if current else set()
    for rel_path in repository_files(root):
        if rel_path.endswith(".md") and is_maintained_prose(rel_path):
            alive |= set(_HEADING.findall(read_text(root / rel_path)))
    return {w for w in removed - alive
            if not re.search(r"\{[^{}]*\{", w) and len(JAPANESE.findall(_PLACEHOLDER.sub("", w))) >= 2}


def _word(names: set[str], words: set[str] = frozenset()) -> re.Pattern[str]:
    """名前は英数字の境で、画面の語は`QUOTES`の開きと閉じの間で当てる（対になるかは`_hits`が見る）。"""
    alternatives = []
    if names:
        idents = "|".join(re.escape(n) for n in sorted(names, key=len, reverse=True))
        alternatives.append(rf"(?<![A-Za-z0-9_$.])(?P<hit>{idents})(?![A-Za-z0-9_$])")
    if words:
        texts = "|".join(re.sub(r"\\\{[^{}]*\\\}", r"[^\\W_]+?", re.escape(w))
                         for w in sorted(words, key=len, reverse=True))
        opening, closing = (re.escape("".join(q)) for q in (QUOTES, QUOTES.values()))
        alternatives.append(rf"(?<=[{opening}])(?P<word>{texts})(?=[{closing}])")
    return re.compile("|".join(alternatives))


def _hits(pattern: re.Pattern[str], text: str) -> Iterator[re.Match[str]]:
    """`_word`の当たりのうち、画面の語は前後の囲みが対になるものだけ（docstringの頭の引用符と、続く名前のバッククォートは対にならない）。"""
    for m in pattern.finditer(text):
        if m.lastgroup != "word" or QUOTES[text[m.start() - 1]] == text[m.end()]:
            yield m


def prose_hits(root: Path, names: set[str], words: set[str] = frozenset()) -> list[str]:
    """維持する対象の人が読む文（テストのファイルは全文）が、消えた名前か画面の語を書いた所（`パス:行: 名前`）。"""
    if not names and not words:
        return []
    word = _word(names, words)
    return [f"{rel_path}:{prose.count(chr(10), 0, m.start()) + 1}: {m[m.lastgroup]}"
            for rel_path, prose in _maintained_prose(root) for m in _hits(word, prose)]


def issue_hits(names: set[str], issues: list[dict], words: set[str] = frozenset()) -> list[str]:
    """開いた issue の題名・本文が、消えた名前か画面の語を書いた所（`#番号 題名: 名前`）。"""
    if not names and not words:
        return []
    word = _word(names, words)
    hits = []
    for issue in issues:
        found = sorted({m[m.lastgroup] for m in _hits(word, f"{issue['title']}\n{issue.get('body') or ''}")})
        hits += [f"#{issue['number']} {issue['title']}: {name}" for name in found]
    return hits


def _open_issues() -> list[dict]:
    out = subprocess.run(
        ["gh", "issue", "list", "-R", TASKS_REPO, "--state", "open", "--limit", "1000", "--json", "number,title,body"],
        capture_output=True, text=True, encoding="utf-8", check=True,
    ).stdout
    return json.loads(out)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("range", nargs="?", help="範囲（A..B）。省くと origin の master との合流点から今の作業ツリーまで")
    parser.add_argument("--no-issues", action="store_true", help="置き場の開いた issue を読まない")
    args = parser.parse_args(argv)

    names = removed_names(ROOT, args.range)
    words = removed_words(ROOT, args.range)
    print(f"## 消えた名前: {len(names)}件・消えた画面の語: {len(words)}件")
    print("## 維持する対象の文に残る名前（今のものとして名指していれば直す）")
    print("\n".join(prose_hits(ROOT, names, words)) or "なし")
    descriptions = removed_descriptions(ROOT, args.range, names)
    print("## 消えた定義の説明（振る舞い・置き場の語で、今の文を引く手がかり）")
    print("\n".join(f"{name}: {text}" for name, text in sorted(descriptions.items())) or "なし")
    print("## 説明が囲んだ画面の語を、置き場で語る文（消えた部品の置き場を語っていれば直す）")
    print("\n".join(position_hits(ROOT, quoted_words(descriptions))) or "なし")
    if not args.no_issues:
        print("## 開いた issue に残る名前（前提に書いていれば、その issue へ知らせる）")
        print("\n".join(issue_hits(names, _open_issues(), words)) or "なし")
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main())

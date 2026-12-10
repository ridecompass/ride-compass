"""文が宣言の事実を手で書いている形の候補を列挙する（.claude/commands/review.md「構造の問い」の、利用者に見える文の母集団）。

    python scripts/prose_copies.py

frontend の文∩宣言の名前は `frontend/scripts/structure-population.mjs` の (b) が持ち、ここは backend の文と、
走行モデル・費用の数え方を述べる文を見る。出すのは候補で、判じない（外の製品の名前・宣言そのものの説明が混ざる）。
どれを直すかは読む人が決める。

backend の文は宣言と応答を作る層（`BACKEND_SOURCES`）の文字列の字句（f 文字列の地の部分を含む。docstring・コメントは除く）のうち
日本語を含むもの。
  (1) 文∩宣言の名前: 生成物が名前として配る値（置き場と取り方は `scripts/repo_population.py` の宣言の鍵）を含む文。
      その名前そのものを宣言する字句（値が名前と同じもの・名前の鍵を引数の名前にした値）は除く。
  (2) 文∩色・形・寸法・時間幅の語: 色の名前・線の描き方・大小の語、模様と印の形の語（縞・山形・帯・丸・白抜き）、
      地図を寄せたときの語、数字と単位（分・時間・日・px・m・km・%）を含む文。
      f 文字列の差し込みのうち、文の中で値を計算するもの（二項演算）は数字に数える（規則を文の中で導き直す形）。
      形の語が地図の絵でなく実物を指す文（道の上の「帯」・土地被覆を数える「帯」等）は、文を持つ鍵（`REAL_SHAPE_KEYS`）ごとに外す。
  (3) 説明∩同じ行の値: 1つの呼び出しの中で、説明の文が、同じ呼び出しのほかの文字列（`values` の並び・位置で
      渡した値を含む）のうち英数字の3字以上のものを含む。
frontend と backend の文:
  (4) 走行モデル・費用の数え方を述べる文: 所要時間の語（所要・走行時間・速度・速さ）と道や天気の条件の語
      （坂・勾配・風・路面）を同じ行に持つ文と、平均・負荷・総量の語と距離・区間の語を同じ行に持つ文。frontend は
      `frontend/src` の .ts・.tsx（テスト・テストの足場・生成物を除く。`frontend/scripts/structure-population.mjs` と同じ母集団）の
      行で、コメントの行（`//`・`*`・`/*`・`{/*` で始まる行）を除いたものと、画面の辞書（`frontend/messages/ja.json`）の値。
backend の文:
  (5) 文∩較正値の id: 較正値の宣言（`TUNING`）が id に使う名前空間（`speed.` 等）で始まる綴りを含む文。id は差し込みで
      引けば地の部分に残らないので、地の部分に書いた id は宣言の綴りを書き写している。
frontend の文:
  (6) 文∩数と単位: (4) と同じ母集団の行のうち、数字と単位（時間幅・寸法・度・方位・段・刻み）を含むもの。画面自身の定数
      （丸めの刻み・段・時間幅）の値を文に書くと、定数を変えたときに文だけが残る。定数を差し込んだ文は数字が地に残らない。
  (7) 辞書の文∩色・形の語: 画面の辞書の値のうち、(2) の色・形・寸法の語を含むもの。地図の絵の色・形・出るズームは宣言が持つ。
拾わない形（性質に当たりうるのに上に入らない。0件でも無いとは言えず、使う人が読んで見る）:
  - 言い換え: 名前を別の語で書いた文（語の表の別名。`frontend-design-system.md`「5-4. 画面の語」）は (1) に当たらない。
  - 数字を語で書いた時間幅・大きさ（「半日」「倍」等）は (2) に当たらない。
  - 説明が値を言い換えて書いた形（値 `grade1` を「1」と書く等）と、説明の補足を別の宣言で書いた形
    （同じ分類の補足を2つの宣言が持つ）は (3) に当たらない。
  - (4) は行で見るので、行をまたいで続く文の後ろの行と、語を別の語で書いた文（「上り」等）は当たらない。
  - (6) は数字を語で書いた形（「8方位」でなく「八方位」）と、数字の無い言い換え（「細かく丸めた向き」）に当たらない。
  - (5) は名前空間を付けずに id の後ろだけを書いた形（「signal_seconds」）と、id を語で言い換えた形（「転がり抵抗の値」）に当たらない。
  - 値を含まない言い換えと否定の事実（「評価には影響しません」のように、宣言の振る舞いを語で言い切る文）は、どれにも
    当たらない。宣言が変わると嘘になる文なので、使う人が読んで見る。
  - タグを `=` を使わずに書いた形（「tunnel タグ」「高架橋等」）は、名前でも値でもないので (1)(3) に当たらない。説明の文の中の
    `[a-z_:]+=[a-z_]+` を grep して、宣言の値と並べて読む。
  - `BACKEND_SOURCES` の外の backend の文（`backend/app/infrastructure`・`backend/app/batch` 等）と、実行時の応答の文
    （費用の軸の一覧・道の区分等、DB から来る文）は、どれにも当たらない。
"""

import ast
import json
import re
import sys
from collections.abc import Iterator
from pathlib import Path

from repo_population import (
    GENERATED,
    GENERATED_WITHOUT_NAMES,
    JAPANESE,
    NAME_KEY,
    NAME_MIN_LENGTH,
    SCAFFOLD_PREFIXES,
)

ROOT = Path(__file__).resolve().parents[1]
#: 利用者に届く文を書く backend の層（宣言・応答を組み立てる処理・API）。
BACKEND_SOURCES = ("backend/app/domain", "backend/app/services", "backend/app/api")
#: 較正値の宣言。ここの id の名前空間を (5) が見る。
TUNING = "backend/app/domain/tuning.py"
TUNING_ID = re.compile(r"^([a-z]+)\.[a-z][a-z0-9_]*$")
TUNING_ID_PREFIX = re.compile(r"^([a-z]+)\.")
FRONTEND_SRC = ROOT / "frontend" / "src"
#: (2) の形の語（模様と印の形・地図を寄せたとき）。
SHAPE = re.compile(r"縞|山形|(?<!時間)(?<!降水)帯|丸[いのを]|白抜き|寄せた(?:とき|ら)")
LOOK = re.compile(
    r"(?:濃い|薄い|明るい|暗い)?(?:紫|水色|灰色|赤|青|緑|黄色|橙|黒|白)|破線|実線|点線|太く|細く|大きく|小さく"
    rf"|{SHAPE.pattern}"
    r"|\d+(?:\.\d+)?\s*(?:分|時間|日|px|m|km|%)"
)
#: 形の語が地図の絵でなく実物（道の上の帯・土地被覆を数える帯・絵の色の除外の理由）を指す文の鍵。ファイルごとに、文を持つ鍵
#: （`holder_key`）を並べる。ここに当たる文は (2) から形の語だけを落とす。
REAL_SHAPE_KEYS: dict[str, frozenset[str]] = {
    "backend/app/domain/display_palette.py": frozenset(
        {"'place_candidate'", "'place_candidate_picked'", "'legal_stripe_gap'", "'one_way_chevron'"}
    ),
    "backend/app/domain/material_catalog.py": frozenset({"_landcover_description", "ONEWAY", "tag.replace(':', '_')"}),
    "backend/app/domain/material_value_labels.py": frozenset({"'concrete:lanes'", "'shared_lane'", "'share_busway'", "'lane'"}),
    "backend/app/domain/tuning.py": frozenset(
        {"LANDCOVER_RING_OUTER_ID", "LANDCOVER_RING_INNER_ID", "LANDCOVER_MIN_VALID_PIXELS_ID",
         "REGULATION_EDGE_SHARE_ID", "REGULATION_MATCH_RADIUS_ID"}
    ),
}
MESSAGES = "frontend/messages/ja.json"
NUMBER_UNIT = re.compile(r"\d+(?:\.\d+)?\s*(?:分|時間|日|px|m|km|%|°|度|方位|段|刻み)")
VALUE_TOKEN = re.compile(r"^[A-Za-z][A-Za-z0-9_]{2,}$")
TRAVEL_TIME = re.compile(r"所要|走行時間|速度|速さ")
TRAVEL_CONDITION = re.compile(r"坂|勾配|風|路面")
DIFFICULTY_TOTAL = re.compile(r"平均|負荷|総量")
DIFFICULTY_SPAN = re.compile(r"距離|区間")
FRONTEND_EXCLUDED = [ROOT / prefix for prefix in (*SCAFFOLD_PREFIXES, GENERATED)]
COMMENT_LINE = ("//", "*", "/*", "{/*")


def generated_names() -> list[str]:
    """生成物が名前として配る値。.ts の生成物は `export const X = <JSON> as const;` の形で書かれる。"""
    names: set[str] = set()

    def visit(value: object, key: str | None) -> None:
        if isinstance(value, str):
            if key == NAME_KEY and JAPANESE.search(value) and len(value) >= NAME_MIN_LENGTH:
                names.add(value)
        elif isinstance(value, list):
            for item in value:
                visit(item, key)
        elif isinstance(value, dict):
            for k, v in value.items():
                visit(v, k)

    for path in sorted((ROOT / GENERATED).iterdir()):
        if path.name in GENERATED_WITHOUT_NAMES:
            continue
        text = path.read_text(encoding="utf-8")
        if path.suffix == ".ts":
            text = text[text.index("= ") + 2 : text.rindex(" as const;")]
        visit(json.loads(text), None)
    return sorted(names, key=lambda name: (-len(name), name))


def docstring_nodes(tree: ast.AST) -> set[int]:
    ids = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)) and node.body:
            first = node.body[0]
            if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant):
                ids.add(id(first.value))
    return ids


def phrase(node: ast.AST) -> str | None:
    """文の字句（f 文字列は地の部分をつないだもの）。文でなければ None。"""
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.JoinedStr):
        return "".join(part.value for part in node.values if isinstance(part, ast.Constant))
    return None


def computed_phrase(node: ast.AST) -> str:
    """(2) が読む字句。f 文字列の差し込みのうち、二項演算で値を計算するものを数字の「0」に置き換えてつなぐ。"""
    if not isinstance(node, ast.JoinedStr):
        return phrase(node) or ""
    return "".join(
        part.value if isinstance(part, ast.Constant)
        else "0" if isinstance(part, ast.FormattedValue) and isinstance(part.value, ast.BinOp)
        else ""
        for part in node.values
    )


def tuning_id_pattern() -> re.Pattern[str] | None:
    """(5) の綴り: 較正値の宣言の文字列（docstring を除く）のうち id の形のものと、id を組み立てる f 文字列の頭から取った名前空間。"""
    path = ROOT / TUNING
    if not path.exists():
        return None
    tree = ast.parse(path.read_text(encoding="utf-8"))
    skip = docstring_nodes(tree)
    namespaces = set()
    for node in ast.walk(tree):
        if id(node) in skip:
            continue
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            match = TUNING_ID.match(node.value)
        elif isinstance(node, ast.JoinedStr) and node.values and isinstance(node.values[0], ast.Constant):
            match = TUNING_ID_PREFIX.match(str(node.values[0].value))
        else:
            continue
        if match:
            namespaces.add(match.group(1))
    if not namespaces:
        return None
    return re.compile(rf"(?<![A-Za-z0-9_.])(?:{'|'.join(sorted(namespaces))})\.[a-z][a-z0-9_]*")


def name_declarations(tree: ast.AST) -> set[int]:
    """名前そのものを宣言する字句（名前の鍵を引数の名前にした値）。"""
    return {
        id(keyword.value)
        for node in ast.walk(tree)
        if isinstance(node, ast.Call)
        for keyword in node.keywords
        if keyword.arg == NAME_KEY
    }


def string_values(node: ast.AST) -> Iterator[str]:
    """呼び出しの引数の中の文字列（並びの要素を含む）。"""
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        yield node.value
    elif isinstance(node, (ast.Tuple, ast.List, ast.Set)):
        for element in node.elts:
            yield from string_values(element)


LABELS = {
    "1": "(1) backend の文∩宣言の名前",
    "2": "(2) backend の文∩色・形・寸法・時間幅の語",
    "3": "(3) backend の説明∩同じ行の値",
    "4": "(4) 走行モデル・費用の数え方を述べる文",
    "5": "(5) backend の文∩較正値の id",
    "6": "(6) frontend の文∩数と単位",
    "7": "(7) 辞書の文∩色・形の語",
}


def describes_model(text: str) -> bool:
    """(4) の文か。"""
    return bool((TRAVEL_TIME.search(text) and TRAVEL_CONDITION.search(text))
                or (DIFFICULTY_TOTAL.search(text) and DIFFICULTY_SPAN.search(text)))


def holder_key(node: ast.AST, parents: dict[int, ast.AST]) -> str | None:
    """文を持つ鍵: 文から外へたどって最初に当たる、辞書の鍵・呼び出しの1つ目の引数（文でなく、文字列か id の名前のとき）・代入の先・関数の名前。"""
    child, parent = node, parents.get(id(node))
    while parent is not None:
        if isinstance(parent, ast.Dict) and child in parent.values:
            key = parent.keys[parent.values.index(child)]
            if key is not None:
                return ast.unparse(key)
        if isinstance(parent, ast.DictComp) and child is parent.value:
            return ast.unparse(parent.key)
        if isinstance(parent, ast.Call) and parent.args and parent.args[0] is not child:
            first = parent.args[0]
            if isinstance(first, ast.Constant) or (isinstance(first, ast.Name) and first.id.endswith("_ID")):
                return ast.unparse(first)
        if isinstance(parent, (ast.Assign, ast.AnnAssign)):
            targets = parent.targets if isinstance(parent, ast.Assign) else [parent.target]
            return ast.unparse(targets[0])
        if isinstance(parent, (ast.FunctionDef, ast.AsyncFunctionDef)):
            return parent.name
        child, parent = parent, parents.get(id(parent))
    return None


def messages() -> list[tuple[str, str]]:
    """画面の辞書の値を、鍵（点でつないだもの）と並べたもの。"""
    found: list[tuple[str, str]] = []

    def visit(value: object, key: str) -> None:
        if isinstance(value, str):
            found.append((key, value))
        elif isinstance(value, dict):
            for k, v in value.items():
                visit(v, f"{key}.{k}" if key else k)

    visit(json.loads((ROOT / MESSAGES).read_text(encoding="utf-8")), "")
    return found


def backend_findings(names: list[str]) -> dict[str, list[str]]:
    found: dict[str, list[str]] = {kind: [] for kind in LABELS}
    tuning_ids = tuning_id_pattern()
    paths = sorted(path for base in BACKEND_SOURCES for path in (ROOT / base).rglob("*.py"))
    for path in paths:
        tree = ast.parse(path.read_text(encoding="utf-8"))
        skip = docstring_nodes(tree)
        declared = name_declarations(tree)
        inner = {id(part) for node in ast.walk(tree) if isinstance(node, ast.JoinedStr) for part in node.values}
        parents = {id(child): node for node in ast.walk(tree) for child in ast.iter_child_nodes(node)}
        rel = path.relative_to(ROOT).as_posix()
        real_shapes = REAL_SHAPE_KEYS.get(rel, frozenset())
        for node in ast.walk(tree):
            if id(node) in skip or id(node) in inner:
                continue
            text = phrase(node)
            if text is None or not JAPANESE.search(text):
                continue
            where = f"{rel}:{node.lineno}"
            shown = text.strip().replace("\n", " ")[:70]
            hits = [] if id(node) in declared else [name for name in names if name in text and name != text]
            if hits:
                found["1"].append(f"{where}\t{'・'.join(hits)}\t{shown}")
            looks = sorted({match.group(0) for match in LOOK.finditer(computed_phrase(node))})
            if real_shapes and holder_key(node, parents) in real_shapes:
                looks = [look for look in looks if not SHAPE.fullmatch(look)]
            if looks:
                found["2"].append(f"{where}\t{'・'.join(looks)}\t{shown}")
            if describes_model(text):
                found["4"].append(f"{where}\t{shown}")
            ids = sorted({match.group(0) for match in tuning_ids.finditer(text)}) if tuning_ids else []
            if ids:
                found["5"].append(f"{where}\t{'・'.join(ids)}\t{shown}")
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            arguments = [*node.args, *(keyword.value for keyword in node.keywords)]
            for argument in arguments:
                text = phrase(argument)
                if text is None or not JAPANESE.search(text):
                    continue
                others = {
                    value
                    for other in arguments
                    if other is not argument
                    for value in string_values(other)
                    if VALUE_TOKEN.match(value)
                }
                hits = sorted(value for value in others if value in text)
                if hits:
                    shown = text.strip().replace("\n", " ")[:70]
                    found["3"].append(f"{rel}:{argument.lineno}\t{'・'.join(hits)}\t{shown}")
    return found


def frontend_findings() -> dict[str, list[str]]:
    """(4)・(6)・(7) の frontend の行と辞書の値。"""
    found: dict[str, list[str]] = {"4": [], "6": [], "7": []}
    for path in sorted(FRONTEND_SRC.rglob("*.ts*")):
        if path.suffix not in (".ts", ".tsx") or re.search(r"\.test\.tsx?$", path.name):
            continue
        if any(path.is_relative_to(excluded) for excluded in FRONTEND_EXCLUDED):
            continue
        rel = path.relative_to(ROOT).as_posix()
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
            text = line.strip()
            if text.startswith(COMMENT_LINE) or not JAPANESE.search(text):
                continue
            if describes_model(text):
                found["4"].append(f"{rel}:{number}\t{text[:70]}")
            units = sorted({match.group(0) for match in NUMBER_UNIT.finditer(text)})
            if units:
                found["6"].append(f"{rel}:{number}\t{'・'.join(units)}\t{text[:70]}")
    for key, text in messages():
        where = f"{MESSAGES}:{key}"
        shown = text.strip().replace("\n", " ")[:70]
        if describes_model(text):
            found["4"].append(f"{where}\t{shown}")
        units = sorted({match.group(0) for match in NUMBER_UNIT.finditer(text)})
        if units:
            found["6"].append(f"{where}\t{'・'.join(units)}\t{shown}")
        looks = sorted({match.group(0) for match in LOOK.finditer(text)} - set(units))
        if looks:
            found["7"].append(f"{where}\t{'・'.join(looks)}\t{shown}")
    return found


def main() -> int:
    # 文に端末の文字コード（Windows の既定は cp932）で出せない文字があると途中で落ち、母集団が黙って欠ける。
    sys.stdout.reconfigure(encoding="utf-8")
    found = backend_findings(generated_names())
    for kind, lines in frontend_findings().items():
        found.setdefault(kind, []).extend(lines)
    for kind, lines in found.items():
        print(f"## {LABELS[kind]}: {len(lines)}件")
        for line in lines:
            print(line)
    return 0


if __name__ == "__main__":
    sys.exit(main())

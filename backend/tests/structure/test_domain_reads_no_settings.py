"""`domain/`がプロセス内の管理データ（較正値・道の区分・費用の軸の定義）の全体を読まないことの検査。

管理APIは全体を計算の途中でも書き換えるので、計算が自分で全体を読むと、入口で検めた写しと別の世代を混ぜる。全体から写す口
（`domain/model_settings.py: current_model_settings`）は1回の要求・生成の入口が呼び、`domain/`は写しを値で受ける
（docs/architecture/directory-layout.md「backend」の`services/`）。

母集団はソースから導く——全体を読む口は、写す口そのものと、写す口の本体が呼ぶ関数。見る対象は`app/domain/`の全`.py`のうち
写す口を定義したモジュールを除くもので、口を名前か属性で指す式（呼び出しも、`asyncio.to_thread`へ渡す参照も）を違反にする。

ここで見ないもの:
- `domain/`が`config.py`の設定を読む → `backend/.importlinter`の層の契約
"""

from __future__ import annotations

import ast
from pathlib import Path

from tests.structure.source_symbols import Scope, SourceTree, write_files

BACKEND_ROOT = Path(__file__).resolve().parents[2]
COPIER_MODULE = "app.domain.model_settings"
COPIER = "current_model_settings"


def _readers(source: SourceTree) -> set[tuple[str, str]]:
    """全体を読む口（`(定義したモジュール, 関数の名前)`）。"""
    copier = source.lookup(COPIER_MODULE, COPIER)
    assert copier is not None and isinstance(copier.node, ast.FunctionDef), f"{COPIER_MODULE}.{COPIER} が無い"
    scope = Scope(source, COPIER_MODULE, source.tree(COPIER_MODULE))  # type: ignore[arg-type]
    called = (scope.resolve(call.func) for call in ast.walk(copier.node) if isinstance(call, ast.Call))
    return {(COPIER_MODULE, COPIER)} | {
        (symbol.module, symbol.node.name)
        for symbol in called
        if symbol is not None and symbol.kind == "function" and isinstance(symbol.node, ast.FunctionDef)
    }


def domain_settings_reads(backend_root: Path) -> list[str]:
    """`domain/`の中で全体を読む口を指す式（`<モジュール>:<行> <口>`）。"""
    source = SourceTree(backend_root)
    readers = _readers(source)
    out: list[str] = []
    for path in sorted((backend_root / "app" / "domain").rglob("*.py")):
        module = source.module_of(path)
        tree = source.tree(module)
        if module == COPIER_MODULE or tree is None:
            continue
        scope = Scope(source, module, tree)
        for node in ast.walk(tree):
            if not isinstance(node, (ast.Name, ast.Attribute)) or not isinstance(node.ctx, ast.Load):
                continue
            symbol = scope.resolve(node)
            if (symbol is not None and symbol.kind == "function" and isinstance(symbol.node, ast.FunctionDef)
                    and (symbol.module, symbol.node.name) in readers):
                out.append(f"{module}:{node.lineno} {symbol.module}.{symbol.node.name}")
    return out


def test_domain_reads_no_process_wide_settings() -> None:
    readers = _readers(SourceTree(BACKEND_ROOT))
    assert len(readers) > 1, f"写す口の本体から全体を読む口が辿れない: {sorted(readers)}"

    violations = domain_settings_reads(BACKEND_ROOT)

    assert violations == [], (
        "domain/ が管理データの全体を読んでいる（入口で写した ModelSettings を引数で受ける）:\n  " + "\n  ".join(violations)
    )


def test_detects_domain_reading_settings(tmp_path: Path) -> None:
    """検査が効いていること（写す口・写す口が呼ぶ口を、呼び出し・属性・参照渡しで指すと捕まえ、写しの型を使うだけ・写す口の
    モジュールの中は通す）。"""
    root = write_files(tmp_path, {
        "app/domain/tuning.py": "def current_tuning(): ...\ndef tuning_value(t): ...\n",
        "app/domain/model_settings.py": (
            "from app.domain.tuning import current_tuning\n"
            "class ModelSettings: ...\n"
            "def current_model_settings():\n"
            "    return ModelSettings(current_tuning())\n"
        ),
        "app/domain/calls.py": (
            "from app.domain.model_settings import current_model_settings\n"
            "def f():\n"
            "    return current_model_settings()\n"
        ),
        "app/domain/attribute.py": "from app.domain import tuning\ndef f():\n    return tuning.current_tuning()\n",
        "app/domain/passed.py": (
            "import asyncio\n"
            "from app.domain.tuning import current_tuning\n"
            "async def f():\n"
            "    return await asyncio.to_thread(current_tuning)\n"
        ),
        "app/domain/takes_copy.py": (
            "from app.domain.model_settings import ModelSettings\n"
            "from app.domain.tuning import tuning_value\n"
            "def f(settings: ModelSettings):\n"
            "    return tuning_value(settings)\n"
        ),
    })

    assert domain_settings_reads(root) == [
        "app.domain.attribute:3 app.domain.tuning.current_tuning",
        "app.domain.calls:3 app.domain.model_settings.current_model_settings",
        "app.domain.passed:4 app.domain.tuning.current_tuning",
    ]

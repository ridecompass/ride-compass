"""材料の欠損率の測り方の宣言（`domain/material_catalog.py: MaterialSpec.coverage`）と、管理画面の欠損率の見出し。

欠損率は母集団（道の生データか区間）と、欠損を評価でどう扱うかで束ねて数え・見せる。
"""

from dataclasses import dataclass
from typing import Literal, NamedTuple, get_args

Population = Literal["way", "edge"]
# "unknown": 欠損はデータの欠けで、値の無さ（NaN/None）として残る。
# "definite": 欠損は確定値（タグ不在=非該当等）を意味し、データの欠けではない。
MissingSemantics = Literal["unknown", "definite"]


def _population_label(population: Population) -> str:
    """母集団の表示名（管理画面の欠損率）。母集団を足して書き漏らすと、mypy が戻り値の無い道として落とす。"""
    match population:
        case "way":
            return "Way"
        case "edge":
            return "Edge"


POPULATION_LABELS: dict[Population, str] = {population: _population_label(population) for population in get_args(Population)}


class _MissingSemanticsDisplay(NamedTuple):
    title: str
    hint: str
    #: 欠損がデータの欠けか。欠けでない扱いの欠損率は参考として、画面は薄く出す。
    affects_evaluation: bool


def _missing_semantics_display(semantics: MissingSemantics) -> _MissingSemanticsDisplay:
    """欠損の扱いの見出しと説明（管理画面の欠損率）。意味が正反対のため、画面は同じ表へ並べず見出しで分ける。
    扱いを足して書き漏らすと、mypy が戻り値の無い道として落とす。"""
    match semantics:
        case "unknown":
            return _MissingSemanticsDisplay(
                "データの欠けになる材料",
                "元データが無い区間は値が分からない。費用はその区間を、取込の範囲全体の分布の平均で埋めて数える。",
                True,
            )
        case "definite":
            return _MissingSemanticsDisplay(
                "タグ不在を「該当なし」と読む材料（参考）", "タグが無いのは「該当なし」で、データの欠けではない。", False
            )


#: 並びが画面の並び順（`MissingSemantics`の並び）。
MISSING_SEMANTICS_DISPLAY: dict[MissingSemantics, _MissingSemanticsDisplay] = {
    semantics: _missing_semantics_display(semantics) for semantics in get_args(MissingSemantics)
}


@dataclass(frozen=True)
class WayMaterialCoverageSpec:
    """道の生データ全行（別名`w`）を母集団とする材料。`missing_condition`はその列・
    JSONB参照のみで構成したSQL真偽式（trueなら欠損）で、外部入力を連結しない。

    欠損は生データの全行について数える。値を埋めるバッチが一部の行しか処理しない材料では、
    **対象外の行まで欠損に数えられ、欠損率が構造的に0へ到達しない**——運用者は「もう一度流せば
    0になるはず」と読むが決してならず、未実行なのか対象外なのかを画面から区別できない。"""

    missing_condition: str
    source: str
    missing_semantics: MissingSemantics
    population: Population = "way"


@dataclass(frozen=True)
class EdgeMaterialCoverageSpec:
    """`road_edges`全行を母集団とする材料。

    `present_condition`は区間の値（別名`em`）が「値を持つ」ときに真になるSQL条件式。
    区間の値は区間1本につき1行に結ばれるため、way母集団と同じく全材料を1回の走査で数えられる。"""

    present_condition: str
    source: str
    missing_semantics: MissingSemantics
    population: Population = "edge"


@dataclass(frozen=True)
class NetworkMaterialCoverageSpec:
    """道路網の配列の区間（区間ごとに一番若い行）を母集団とし、配列の値が無い（NaN）区間を欠損に数える材料。DBに列を持たず、
    配列を作るときに求める材料（`domain/material_catalog.py: MaterialSpec.source`が`profile`）に使う。"""

    source: str
    missing_semantics: MissingSemantics
    population: Population = "edge"


@dataclass(frozen=True)
class CoverageExcluded:
    """欠損率を測らない材料と、その理由。`domain/material_catalog.py: MaterialSpec.coverage`が
    欠損を数える型（`WayMaterialCoverageSpec`・`EdgeMaterialCoverageSpec`・`NetworkMaterialCoverageSpec`）とこの型のいずれかを必ず持つため、
    「どちらの一覧にも載っていない材料」は型として作れない。

    測らない材料も`missing_semantics`は持つ（欠損率を測るかと、値が無いときにどう扱うかは別の問い）。"""

    reason: str
    missing_semantics: MissingSemantics


MaterialCoverage = WayMaterialCoverageSpec | EdgeMaterialCoverageSpec | NetworkMaterialCoverageSpec | CoverageExcluded

"""0次ハードフィルタ（Hard Constraint）。

費用の計算には登場させず、ルーティンググラフから除外する判定だけを担う。
フィルタは法の決まりの通行禁止（`domain/legal_rules.py: PROHIBITED_RULES`）と向きの通行禁止
（`domain/legal_rules.py: DIRECTED_PROHIBITED_RULES`）のうち、交通規制の種類に当たらない決まりで、いつも効き、要求で切れない。
交通規制の種類に当たる決まりは、道路タブの段で効く（`domain/road_classes.py: REGULATION_ZONES`）。地図の縞と一方通行の山形は、
全部の決まりを載せる（`hard_filter_column`・`directed_filter_column`）。
判定（`compute_search_exclusion`）は宣言をループするため、決まりを足しても判定側は無変更で反映される。条件は道の区分と同じ形
（`domain/road_conditions.py`）で事実の列に当てる。道の区分ごとの避け方（`domain/road_avoidance.py`）も同じ判定で、除く区間と
避け方の倍率を掛ける区間に分ける。
"""

from collections.abc import Mapping
from dataclasses import replace
from typing import TYPE_CHECKING

import numpy as np

from app.domain.attributes import CategoricalColumn, MaterialColumn
from app.domain.legal_rules import DIRECTED_PROHIBITED_RULES, PROHIBITED_RULES, LegalRule
from app.domain.road_avoidance import AvoidanceLevel, RoadAvoidanceMasks, road_avoidance_masks
from app.domain.road_conditions import conditions_match

if TYPE_CHECKING:
    # 表を組む側（`domain/search_materials.py`）がこのファイルの判定を使うので、型だけを読む。
    from app.domain.search_materials import SearchMaterials


#: 探索からいつも除く決まり（交通規制の種類に当たらない決まり。名前→決まり）。
ALWAYS_EXCLUDED_RULES: dict[str, LegalRule] = {
    name: rule for name, rule in {**PROHIBITED_RULES, **DIRECTED_PROHIBITED_RULES}.items() if rule.regulation is None}

#: 探索からいつも除く決まりの条件が読む事実の材料のid。
HARD_FILTER_FACT_KEYS: frozenset[str] = frozenset(
    fact for spec in ALWAYS_EXCLUDED_RULES.values() for condition in spec.conditions for fact in condition)


#: 路面タイルが、道の当たる0次ハードフィルタの名前を載せるプロパティ。地図の線の層のid（分け方の鍵。英小文字・数字・`_`の綴り）と
#: 重ならないよう`-`を含める。
HARD_FILTER_PROPERTY = "hard-filter"


#: 0次ハードフィルタの名前の語彙（路面タイルの`HARD_FILTER_PROPERTY`の値）。番号0は当たらない。
HARD_FILTER_VOCAB: tuple[str | None, ...] = (None, *PROHIBITED_RULES, *DIRECTED_PROHIBITED_RULES)


def _first_rule(rules: Mapping[str, LegalRule], columns: Mapping[str, MaterialColumn], n: int) -> CategoricalColumn:
    """区間（の行）ごとに、決まり`rules`のうち当たるもの（いくつも当たれば先のもの）の名前（語彙は`HARD_FILTER_VOCAB`）。"""
    codes = np.zeros(n, dtype=np.int16)
    for name, spec in reversed(list(rules.items())):
        codes[conditions_match(spec.conditions, columns, n)] = HARD_FILTER_VOCAB.index(name)
    return CategoricalColumn(codes, HARD_FILTER_VOCAB)


def hard_filter_column(columns: Mapping[str, MaterialColumn], n: int) -> CategoricalColumn:
    """区間ごとに、当たる0次ハードフィルタの名前（当たらなければ値なし。いくつも当たれば`PROHIBITED_RULES`の先のもの）。"""
    return _first_rule(PROHIBITED_RULES, columns, n)


def directed_filter_column(columns: Mapping[str, MaterialColumn], n: int) -> CategoricalColumn:
    """区間の行ごとに、当たる向きの通行禁止の名前（当たらなければ値なし。いくつも当たれば`DIRECTED_PROHIBITED_RULES`の先のもの）。"""
    return _first_rule(DIRECTED_PROHIBITED_RULES, columns, n)


def directed_filtered(columns: Mapping[str, MaterialColumn], n: int) -> np.ndarray:
    """区間の行ごとに、向きの通行禁止のどれかに当たるか。"""
    return directed_filter_column(columns, n).codes != 0


def hard_filtered(columns: Mapping[str, MaterialColumn], n: int) -> np.ndarray:
    """区間（の行）ごとに、探索からいつも除く決まりのどれかに当たるか。"""
    filtered = np.zeros(n, dtype=bool)
    for rule in ALWAYS_EXCLUDED_RULES.values():
        filtered |= conditions_match(rule.conditions, columns, n)
    return filtered


def compute_routable_nodes(
    edge_from: np.ndarray,
    edge_to: np.ndarray,
    hard_filter_excluded: np.ndarray,
    node_count: int,
) -> np.ndarray:
    """0次ハードフィルタで除外されなかった区間が1本以上あるノード（ノード番号順の真偽）。

    探索用グラフ（`domain/search_graph.py: LazyRoadGraph`）はHard Constraintをグラフ構造では
    なくコスト（`math.inf`）で表現するため、「実際に経路探索可能なNode」はここで別途
    求める必要がある。

    `hard_filter_excluded`は呼び出し元が探索コストを`inf`にするのに使うのと同じ配列を
    そのまま渡す想定で、`edge_from`・`edge_to`と**同じ行順・同じ長さ**。
    """
    kept = ~np.asarray(hard_filter_excluded, dtype=bool)
    routable = np.zeros(node_count, dtype=bool)
    routable[np.asarray(edge_from)[kept]] = True
    routable[np.asarray(edge_to)[kept]] = True
    return routable


def compute_search_exclusion(
    search_materials: "SearchMaterials",
    road_avoidance: Mapping[str, AvoidanceLevel],
    multipliers: Mapping[AvoidanceLevel, float],
) -> RoadAvoidanceMasks:
    """探索の材料の表が持つ0次ハードフィルタ・区分の列から、リクエスト時点の`road_avoidance`（段の倍率は`multipliers`）を
    反映した、探索から除く区間と、区間の費用に掛ける避け方の倍率を求める。"""
    rows = road_avoidance_masks(
        search_materials.road_classes, road_avoidance, multipliers, len(search_materials.distance_m))
    return replace(rows, excluded=rows.excluded | search_materials.hard_filtered)

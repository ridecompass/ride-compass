"""道に当てる条件（項と、項を組んだ条件）と、事実の列に条件を当てる式。道の区分（`domain/road_classes.py`）と法の決まり
（`domain/legal_rules.py`）が同じ形の条件を持ち、同じ式で道に当てる。
"""

from collections.abc import Mapping, Sequence

import numpy as np

from app.domain.attributes import CategoricalColumn, MaterialColumn
from app.domain.strict_model import StrictModel

#: 真偽の事実が「ある」ときの値の綴り。
TRUE_FACT_VALUE = "true"


class ConditionTerm(StrictModel):
    """条件の項1つ。当たる ⇔ (事実あり ∧ (値 ∈ `fact_values`) ≠ `negated`) ∨ (事実なし ∧ `matches_absent`)。値が組なら、
    「値 ∈ `fact_values`」は組のどれかが`fact_values`にあることで、否定は組のどれも無いこと。"""

    fact_values: list[str]
    negated: bool
    matches_absent: bool


#: 条件1つ（事実の材料のid → 項）。項が全部当たる道に当たり、書いていない事実は問わない。
Condition = dict[str, ConditionTerm]


def fact_present(column: MaterialColumn) -> np.ndarray:
    """区間ごとに事実があるか。分類の事実は値があれば「事実あり」。分類でない列は真偽として読み、1.0のときだけ
    （`TRUE_FACT_VALUE`の値で）「事実あり」、ほかの値と値なしは「事実なし」。"""
    return column.codes != 0 if isinstance(column, CategoricalColumn) else column == 1.0


def _term_matches(term: ConditionTerm, column: MaterialColumn, n: int) -> np.ndarray:
    """区間ごとに項が当たるか。"""
    present = fact_present(column)
    if isinstance(column, CategoricalColumn):
        listed = column.matches(term.fact_values)
    else:
        listed = np.full(n, TRUE_FACT_VALUE in term.fact_values)
    return (present & (listed != term.negated)) | (~present & term.matches_absent)


def conditions_match(conditions: Sequence[Condition], columns: Mapping[str, MaterialColumn], n: int) -> np.ndarray:
    """区間ごとに、条件のどれかに当たるか。条件は項が全部当たる道に当たる。条件の事実は材料にあるもの（`domain/road_classes.py: undeclared_references`）で、
    `columns`はその列を全部持つ。無ければ投げる——どの区間にも事実が無いとして続けると、区分が黙って空になる。"""
    matched = np.zeros(n, dtype=bool)
    for condition in conditions:
        within = np.ones(n, dtype=bool)
        for fact_key, term in condition.items():
            within &= _term_matches(term, columns[fact_key], n)
        matched |= within
    return matched

"""`domain/way_value_formula.py`——地図の道の値の式の木を、numpyで評価する。

入口は`evaluate_formula`。
"""


from app.domain.way_value_formula import const, evaluate_formula


def test_a_formula_without_way_materials_gives_a_value_per_way():
    assert evaluate_formula(const(3.0), {}, {}, 2).tolist() == [3.0, 3.0]

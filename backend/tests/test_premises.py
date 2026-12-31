"""`domain/premises.py: takes_area`——取込がどの面を入場料の要る園の敷地として採るか。

ここで見ないもの: 面を PBF から組むこと → `test_osm_pbf.py`。敷地の中の区間を決めること → `test_derive_premises.py`。
"""

import pytest

from app.domain.premises import takes_area


@pytest.mark.parametrize(("tags", "is_relation", "taken"), [
    ({"tourism": "theme_park"}, False, True),
    ({"leisure": "water_park"}, False, True),
    ({"tourism": "attraction"}, False, False),
    # 公園・庭園は料金が書かれたときだけ採る（料金の無い公園の道は通り抜けに使える）。
    ({"leisure": "park", "fee": "yes"}, False, True),
    ({"leisure": "park", "fee": "no"}, False, False),
    ({"leisure": "garden"}, False, False),
    # 関係は面を描くものだけ。
    ({"type": "multipolygon", "tourism": "zoo"}, True, True),
    ({"type": "boundary", "tourism": "zoo"}, True, False),
])
def test_paid_premises_are_taken(tags, is_relation, taken):
    assert takes_area(tags, is_relation) is taken

"""`domain/premises.py: takes_area`——取込がどの面を施設の敷地として採るか。

ここで見ないもの: 面を PBF から組むこと → `test_osm_pbf.py`。採った敷地が通り抜けられるか・敷地の中の区間を決めること → `test_derive_premises.py`。
"""

import pytest

from app.domain.premises import takes_area


@pytest.mark.parametrize(("tags", "is_relation", "taken"), [
    ({"tourism": "theme_park"}, False, True),
    # 数え上げていない種類の施設も採る。
    ({"amenity": "a_kind_nobody_listed"}, False, True),
    ({"landuse": "a_kind_nobody_listed"}, False, True),
    # 通り抜けられる公園も採る（施設の敷地の中にある公園を、施設の側に数えないため）。
    ({"leisure": "park"}, False, True),
    # 料金だけが書かれた面も採る。
    ({"fee": "yes", "name": "植物園"}, False, True),
    # 施設の敷地ではない囲みは、料金が書かれていても採らない。施設の種類も書かれていれば採る。
    ({"amenity": "parking", "fee": "yes"}, False, False),
    ({"landuse": "grass"}, False, False),
    ({"landuse": "grass", "leisure": "golf_course"}, False, True),
    ({"amenity": "school", "building": "yes"}, False, False),
    ({"natural": "wood"}, False, False),
    # 関係は面を描くものだけ。
    ({"type": "multipolygon", "tourism": "zoo"}, True, True),
    ({"type": "boundary", "tourism": "zoo"}, True, False),
])
def test_site_areas_are_taken(tags, is_relation, taken):
    assert takes_area(tags, is_relation) is taken

"""ルートの道の内訳（`domain/road_kinds.py`）。"""

import pytest

from app.domain.road_kinds import road_kind, road_kind_lengths_m


@pytest.mark.parametrize(("highway", "kind"), [
    ("trunk", "main"), ("secondary_link", "main"),
    ("tertiary", "local"), ("residential", "local"), ("track", "local"), (None, "local"),
    ("cycleway", "path"), ("footway", "path"), ("steps", "path"),
])
def test_a_road_is_a_main_road_a_local_road_or_a_path(highway, kind):
    assert road_kind(highway) == kind


def test_only_the_kinds_ridden_are_listed_and_add_up_to_the_route():
    assert road_kind_lengths_m(["cycleway", "trunk", "cycleway"], [100.0, 300.0, 50.0]) == {"main": 300.0, "path": 150.0}

"""OSM の点のタグが、自転車を降りる点か、どの種類か（`domain/hard_spots.py: dismount_point`）。タグは、取り込む側の読み
（`infrastructure/osm_conditional.py: read_conditionals`）を通して渡す。

ここで見ないもの:
- 点がどの区間のどこに乗るか → `test_derive_counts.py`
- ルートの難所の並び → `test_route_generation_segments.py`
"""

import pytest

from app.domain.hard_spots import dismount_point
from app.infrastructure.osm_conditional import read_conditionals

GATE = {"barrier": "gate"}


@pytest.mark.parametrize(("tags", "kind"), [
    ({"highway": "elevator"}, "elevator"),
    (GATE, None),
    (GATE | {"locked": "yes"}, "locked"),
    (GATE | {"locked": "yes", "bicycle": "yes"}, None),
    (GATE | {"access": "private"}, "closed"),
    (GATE | {"access": "no", "bicycle": "yes"}, None),
    (GATE | {"access:conditional": "no @ (22:00-06:00)"}, None),
    ({"barrier": "bollard", "bicycle": "no"}, "closed"),
    ({"barrier": "bollard;cycle_barrier", "bicycle": "no"}, "cycle_barrier"),
    ({"barrier": "kerb", "bicycle": "no"}, None),
    ({"highway": "crossing", "bicycle": "no"}, None),
])
def test_a_point_makes_the_rider_dismount_only_when_it_bars_the_way(tags, kind):
    """ふつうの門や車止めは抜けられるので、鍵・通行止め・自転車止めの柵だけを降りる点にする。時間で閉まるだけの門と、通行を妨げない
    縁石や横断歩道のタグは、降りる点にしない。"""
    assert dismount_point(*read_conditionals(tags)) == kind

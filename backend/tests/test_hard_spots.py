"""OSM の点のタグが、自転車を降りる点か、どの種類か（`domain/hard_spots.py: dismount_points`）。タグは、取り込む側の読み
（`infrastructure/osm_conditional.py: read_conditionals`）を通して渡す。

ここで見ないもの:
- 点がどの区間のどこに乗るか → `test_derive_counts.py`
- ルートの難所の並び → `test_route_generation_segments.py`
"""

import pytest

from app.domain.hard_spots import dismount_points
from app.infrastructure.osm_conditional import read_conditionals

GATE = {"barrier": "gate"}


@pytest.mark.parametrize(("tags", "kinds"), [
    ({"highway": "elevator"}, ["elevator"]),
    (GATE, []),
    (GATE | {"locked": "yes"}, ["locked"]),
    (GATE | {"locked": "yes", "access": "private"}, ["locked", "closed"]),
    (GATE | {"locked": "yes", "bicycle": "yes"}, []),
    (GATE | {"access": "private"}, ["closed"]),
    (GATE | {"access": "no", "bicycle": "yes"}, []),
    (GATE | {"access:conditional": "no @ (22:00-06:00)"}, []),
    ({"barrier": "bollard", "bicycle": "no"}, ["closed"]),
    ({"barrier": "fence"}, ["closed"]),
    ({"barrier": "wall"}, ["closed"]),
    ({"barrier": "fence", "bicycle": "yes"}, []),
    ({"barrier": "fence", "access": "yes"}, []),
    ({"barrier": "fence;stile"}, ["stile"]),
    ({"barrier": "stile"}, ["stile"]),
    ({"barrier": "stile", "bicycle": "no"}, ["closed", "stile"]),
    ({"barrier": "bollard;cycle_barrier", "bicycle": "no"}, ["closed", "cycle_barrier"]),
    ({"highway": "crossing", "bicycle": "no"}, []),
])
def test_a_point_makes_the_rider_dismount_only_when_it_bars_the_way(tags, kinds):
    """ふつうの門や車止めは抜けられるので、鍵・通行止め・道をふさぐ柵と壁・自転車止めの柵・踏み越し段だけを降りる点にする。時間で閉まるだけの門と、柵等でない
    点のタグは、降りる点にしない。いくつも当たれば全部を返す。"""
    assert dismount_points(*read_conditionals(tags)) == kinds

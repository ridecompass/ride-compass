"""曲がる所の禁止の標識（`domain/turn_signs.py: turn_signs`）。

ここで見ないもの:
- 規制の組が時刻に効くかの判断 → `test_traffic_regulation.py`
- 禁止の曲がりを探索に効かせること → `test_route_generation_behavior.py`
- 標識を路面タイルに焼くこと → `test_region_service.py`
"""

import dataclasses
from datetime import datetime

import numpy as np
import pytest

from app.domain.road_network_build import NetworkRegulations
from app.domain.region import DENSE_POINT_MIN_ZOOM
from app.domain.time_zone import JST
from app.domain.traffic_regulation import REGULATION_KINDS, RegulationKind, RegulationSlot
from app.domain.turn_signs import turn_signs
from tests.road_network_fixture import road_network

SOUTH, NORTH, WEST, EAST, NORTH_BY_EAST = 10, 20, 30, 40, 50
#: 毎日8:00〜20:00に効く組。
DAYTIME = RegulationSlot(True, hours_from=8 * 60, hours_to=20 * 60)


def _crossroads(slot: RegulationSlot, *prohibited_exits: int, fifth_way: bool = False):
    """十字路（中心のノード5）で、南の道から北へ入って`prohibited_exits`の道へ曲がるのを、組`slot`の規制1件で禁じた道路網。
    `fifth_way`なら、北の道のすぐ右（入る向きから見て直進の内）へ出る道`NORTH_BY_EAST`も持つ五叉路にする。"""
    fifth = {(NORTH_BY_EAST, 0): (5, 6)} if fifth_way else {}
    regulations = dataclasses.replace(
        NetworkRegulations.none(), regulation_count=1,
        regulation_kind=np.full(1, REGULATION_KINDS.index(RegulationKind.TURN_PROHIBITION)),
        slot_regulation=np.array([0]), slot_values=np.array([slot.as_values()], dtype=np.int16),
        turns=np.array([[SOUTH, 0, 1, way, 0, 0] for way in prohibited_exits]))
    return road_network(
        {1: (34.999, 139.0), 2: (35.001, 139.0), 3: (35.0, 138.999), 4: (35.0, 139.001), 5: (35.0, 139.0), 6: (35.001, 139.0002)},
        {(SOUTH, 0): (1, 5), (NORTH, 0): (5, 2), (WEST, 0): (5, 3), (EAST, 0): (5, 4), **fifth}, regulations=regulations)


def _signs(network, at: datetime | None, z: int = DENSE_POINT_MIN_ZOOM) -> list[tuple[float, float, float, str]]:
    signs = turn_signs(network, z, np.arange(len(network.edge_from)), at)
    return [(round(float(lon), 6), round(float(lat), 6), round(float(bearing)) % 360, arrows)
            for lon, lat, bearing, arrows in zip(signs.lon, signs.lat, signs.bearing_deg, signs.arrows, strict=True)]


@pytest.mark.parametrize(("prohibited", "arrows"), [
    pytest.param((WEST, EAST), "s", id="左右を禁じれば直進だけ"),
    pytest.param((EAST,), "ls", id="右を禁じれば左と直進"),
    pytest.param((NORTH,), "lr", id="直進を禁じれば左と右"),
])
def test_the_sign_stands_at_the_junction_facing_the_entry_and_shows_the_exits_left_open(prohibited, arrows):
    """標識は禁止の曲がりを持つ入る区間ごとに1つで、交差点に入る向きで回し、禁止でない出る向きを出す（入る道への折り返しは出さない）。"""
    assert _signs(_crossroads(RegulationSlot(True), *prohibited), None) == [(139.0, 35.0, 0, arrows)]


@pytest.mark.parametrize(("prohibited", "fifth_way"), [
    pytest.param((NORTH,), True, id="禁止の出口と通れる出口が同じ直進に入る"),
    pytest.param((SOUTH,), False, id="禁止が折り返しだけ"),
])
def test_no_sign_stands_where_left_straight_and_right_cannot_show_the_prohibition(prohibited, fifth_way):
    """左・直進・右の矢印では禁止の出口を通れるように見せてしまう・何も禁じていないように見せる入る区間には、標識を出さない。"""
    assert _signs(_crossroads(RegulationSlot(True), *prohibited, fifth_way=fifth_way), None) == []


def test_exits_sharing_an_allowed_direction_still_show_it():
    """同じ向きに入る出口が両方とも通れるなら、その向きは通れる向きとして出る。"""
    network = _crossroads(RegulationSlot(True), WEST, EAST, fifth_way=True)

    assert _signs(network, None) == [(139.0, 35.0, 0, "s")]


@pytest.mark.parametrize(("slot", "at", "shown"), [
    pytest.param(RegulationSlot(False), None, False, id="自転車を除く規制は探索が効かせないので出さない"),
    pytest.param(DAYTIME, datetime(2026, 11, 24, 12, tzinfo=JST), True, id="時刻に効けば出す"),
    pytest.param(DAYTIME, datetime(2026, 11, 24, 7, tzinfo=JST), False, id="時刻に効かなければ出さない"),
    pytest.param(DAYTIME, None, False, id="時刻が無ければ時刻で変わる規制を出さない"),
])
def test_the_sign_appears_only_while_the_prohibition_binds_bicycles(slot, at, shown):
    assert bool(_signs(_crossroads(slot, WEST, EAST), at)) is shown


def test_the_sign_appears_only_from_the_close_zoom():
    """引いた縮尺では、交差点ごとの標識が道の線より混み合うので出さない。"""
    network = _crossroads(RegulationSlot(True), WEST, EAST)

    assert [bool(_signs(network, None, z)) for z in (DENSE_POINT_MIN_ZOOM - 1, DENSE_POINT_MIN_ZOOM)] == [False, True]

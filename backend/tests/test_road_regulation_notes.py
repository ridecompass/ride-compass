"""`domain/road_regulation_notes.py`——道路網の区間の行に当たった規制を、道と区間の事実の「規制」に出す形で集めること。

ここで見ないもの:
- 規制1件の文 → `test_regulation_notes.py`
- 道路網の配列と切り出し → `test_road_network.py`
"""

import numpy as np
import pytest

from app.domain.road_network import HIT_BOTH_WAYS, edge_row_of
from app.domain.road_network_build import NetworkRegulations, ReferenceRegulations
from app.domain.road_regulation_notes import regulation_notes_along
from app.domain.traffic_regulation import REGULATION_KINDS, RegulationKind, RegulationSlot
from tests.road_network_fixture import road_network


#: 東へ一直線に並ぶ道1（区間0・1）と道2（区間0）と、そこへ当てた台帳の写しの規制。道1区間0の一方通行は道の形の向き（東行き）に
#: 効き、通行止めは両向きに効く。曲がる所の規制は道1区間1から道2区間0へ入るときだけ効く。
_REFERENCE_NOTES = (("一方通行", "いつも", "edge"), ("通行止め", "月〜金 7:30〜9:00", "edge"), ("指定方向外進行禁止", "いつも", "turn"))
_REFERENCES = ReferenceRegulations(
    hit_way=np.array([1, 1, 1, 1]), hit_segment=np.array([0, 0, 1, 1]), hit_forward=np.array([1, HIT_BOTH_WAYS, HIT_BOTH_WAYS, 1]),
    hit_exit_way=np.array([-1, -1, -1, 2]), hit_exit_segment=np.array([-1, -1, -1, 0]), hit_note=np.array([0, 1, 1, 2]),
    notes=_REFERENCE_NOTES)
#: 規制ごとの、地図で指す所（緯度, 経度）と向きと出る向き。一方通行は区間の真ん中で、走れる西向き。通行止めは道の全体に効くので
#: 指す所を持たない。曲がる所の規制は道2へ入る交差点で、東へ入って東へ出る。
_REFERENCE_PLACES = ((35.0, 139.0005, 270.0, None), (None, None, None, None), (35.0, 139.002, 90.0, 90.0))


@pytest.mark.parametrize(("path", "ridden", "pressed"), [
    ([(1, 0, True), (1, 1, True), (2, 0, True)], [(0, 1), (1, 2), ()], [(0, 1), (1, 2), ()]),
    ([(2, 0, False), (1, 1, False), (1, 0, False)], [(), (1,), (1,)], [(), (1, 2), (0, 1)]),
], ids=["一方通行の向きに走り、規制のある曲がる先へ入る", "逆向きに走り、曲がる先へは入らない"])
def test_the_reference_regulations_along_roads_follow_the_way_they_are_ridden(path, ridden, pressed):
    """ルートの区間（`directed`）は、走る向きに効く規制と、ルートが実際に曲がる所の規制だけを数える——正しい向きに走る一方通行や
    曲がらない交差点の規制を出すと、ルートが規制を破るように読める。押した道は、向きが決まらないので全部を数える。同じ規制は1つ。
    指す所と向きは、どちら向きの行から読んでも同じ——地図の印は道のどちら向きの小窓でも、同じ所で同じ向きを指す。"""
    network = road_network({1: (35.0, 139.000), 2: (35.0, 139.001), 3: (35.0, 139.002), 4: (35.0, 139.003)},
                           {(1, 0): (1, 2), (1, 1): (2, 3), (2, 0): (3, 4)}, references=_REFERENCES)
    rows = [edge_row_of(network, way, segment, forward) for way, segment, forward in path]

    for directed, expected in ((True, ridden), (False, pressed)):
        found = regulation_notes_along(network, rows, directed=directed)
        assert [tuple((note.label, note.when, note.place.value) for note in notes) for notes in found] == [
            tuple(_REFERENCE_NOTES[note] for note in notes) for notes in expected]
        for notes, numbers in zip(found, expected, strict=True):
            for note, number in zip(notes, numbers, strict=True):
                latitude, longitude, bearing, exit_bearing = _REFERENCE_PLACES[number]
                assert (note.latitude, note.longitude, note.exit_bearing_deg) == (
                    pytest.approx(latitude), pytest.approx(longitude), exit_bearing)
                assert note.bearing_deg == (None if bearing is None else pytest.approx(bearing, abs=1))


#: `_REFERENCES`と同じ道へ当てた、ルートが従う規制。道1区間0の一方通行は台帳の写しと同じで、道1区間1から道2区間0への
#: 指定方向外進行禁止は台帳の写しと効く時が違う。
_FOLLOWED = NetworkRegulations(
    regulation_count=2, regulation_kind=np.array([REGULATION_KINDS.index(RegulationKind.ONE_WAY),
                                                  REGULATION_KINDS.index(RegulationKind.TURN_PROHIBITION)]),
    hit_way=np.array([1]), hit_segment=np.array([0]), hit_regulation=np.array([0]), hit_forward=np.array([1]),
    slot_regulation=np.array([0, 1]),
    slot_values=np.array([RegulationSlot(True).as_values(), RegulationSlot(True, hours_from=7 * 60, hours_to=9 * 60).as_values()],
                         dtype=np.int16),
    turns=np.array([[1, 1, 1, 2, 0, 1]]))


@pytest.mark.parametrize(("path", "directed", "expected"), [
    ([(1, 0, True), (1, 1, True), (2, 0, True)], True, [
        (("一方通行", "いつも", True), ("一方通行", "いつも", False), ("通行止め", "月〜金 7:30〜9:00", False)),
        (("指定方向外進行禁止", "7:00〜9:00", True), ("通行止め", "月〜金 7:30〜9:00", False),
         ("指定方向外進行禁止", "いつも", False)),
        ()]),
    ([(1, 0, False)], False, [
        (("一方通行", "いつも", True), ("一方通行", "いつも", False), ("通行止め", "月〜金 7:30〜9:00", False))]),
], ids=["ルートの区間", "逆向きの行から押した道"])
def test_the_regulations_the_route_follows_and_the_reference_ones_form_one_list(path, directed, expected):
    """ルートが従う規制は台帳の写しの参考の規制と同じ向き・曲がる先の決まりで1つの並びに入り、ルートが従う側から先に並ぶ。
    台帳の写しと同じ規制は、ルートが従うかのほかが同じ1件になる——指す所や文が違えば、ルートが従う1件にまとめられず、同じ規制が
    参考の札の有り無しで2行に並ぶ。"""
    network = road_network({1: (35.0, 139.000), 2: (35.0, 139.001), 3: (35.0, 139.002), 4: (35.0, 139.003)},
                           {(1, 0): (1, 2), (1, 1): (2, 3), (2, 0): (3, 4)}, regulations=_FOLLOWED, references=_REFERENCES)
    rows = [edge_row_of(network, way, segment, forward) for way, segment, forward in path]

    found = regulation_notes_along(network, rows, directed=directed)

    assert [tuple((note.label, note.when, note.followed) for note in notes) for notes in found] == expected
    one_ways = [note.model_copy(update={"followed": True}) for note in found[0] if note.label == "一方通行"]
    assert one_ways[0] == one_ways[1]

"""警察の台帳の規制（`domain/regulation_reference.py`）の、地図の参考の層が当たりから焼くフィーチャー。

ここで見ないもの:
- 当たりと条件の組を表から読むこと → `test_derive_traffic_regulations.py`（段を流した表の上で読む）
- 規制が通る時刻に効くかの判断 → `test_traffic_regulation.py`
- 道と区間の事実に出す種類と効く時の文 → `test_regulation_notes.py`
"""


from app.domain.regulation_reference import (
    REFERENCE_KIND_PROPERTY,
    ReferenceHit,
    reference_features,
)
from app.domain.road_features import HIGHWAY_PROPERTY, ONE_WAY_AGAINST, ONE_WAY_ALONG, ONE_WAY_PROPERTY
from app.domain.traffic_regulation import RegulationKind, RegulationPlace, RegulationSlot

CLOSURE, ONE_WAY, STOP, TURN = (RegulationKind.TRAFFIC_CLOSURE, RegulationKind.ONE_WAY, RegulationKind.STOP,
                                RegulationKind.TURN_PROHIBITION)


def _hit(regulation_id: str, kind: RegulationKind, place: RegulationPlace, segment: int = 0,
         forward: bool | None = None, highway: str | None = None) -> ReferenceHit:
    return ReferenceHit(regulation_id, kind, place, 7, segment, forward, highway, regulation_id.encode())


def test_the_features_draw_regulations_bicycles_are_bound_by():
    """いつでも自転車を除く規制は描かない。時刻で変わる組を持つ規制も時刻によらず描き、
    一方通行の線には通れる向き（規制が効く向きの逆）を、道の種別の分かる区間にはその種別を載せる。曲がる所の規制は、出る区間ごとの当たりを
    入る区間の1つにまとめる。"""
    timed = RegulationSlot(True, hours_from=8 * 60, hours_to=20 * 60)
    hits = [
        _hit("cars_only", CLOSURE, RegulationPlace.EDGE),
        _hit("timed", CLOSURE, RegulationPlace.EDGE, highway="residential"),
        _hit("one_way_east", ONE_WAY, RegulationPlace.EDGE, forward=False),
        _hit("one_way_west", ONE_WAY, RegulationPlace.EDGE, segment=1, forward=True),
        _hit("stop", STOP, RegulationPlace.EDGE_END, forward=True),
        _hit("turn", TURN, RegulationPlace.TURN, forward=True),
        _hit("turn", TURN, RegulationPlace.TURN, forward=True),
    ]

    keys, shapes, values = reference_features(hits, {"cars_only": [RegulationSlot(False)], "timed": [timed]})

    assert (keys, shapes, values) == (
        ["timed/7/0", "one_way_east/7/0", "one_way_west/7/1", "stop/7/0", "turn/7/0"],
        [b"timed", b"one_way_east", b"one_way_west", b"stop", b"turn"],
        {"timed/7/0": {REFERENCE_KIND_PROPERTY: CLOSURE.value, HIGHWAY_PROPERTY: "residential"},
         "one_way_east/7/0": {REFERENCE_KIND_PROPERTY: ONE_WAY.value, ONE_WAY_PROPERTY: ONE_WAY_ALONG},
         "one_way_west/7/1": {REFERENCE_KIND_PROPERTY: ONE_WAY.value, ONE_WAY_PROPERTY: ONE_WAY_AGAINST},
         "stop/7/0": {REFERENCE_KIND_PROPERTY: STOP.value},
         "turn/7/0": {REFERENCE_KIND_PROPERTY: TURN.value}})

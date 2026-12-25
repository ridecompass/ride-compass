"""道路網の区間の行に当たった、自転車に効く規制を、道と区間の事実の「規制」に出す形（文と、地図で指す所と向き）で集める。

このファイルは道路網の置き場とタイルの焼き直しの署名に入らないので、置き場やタイルの中身を決めるコードを置かない（置くと、それを
変えても置き場とタイルが作り直されず、前の中身を配り続ける）。
"""

from collections.abc import Sequence

import numpy as np

from app.domain.geo import COORDINATE_DECIMALS, to_degrees
from app.domain.regulation_notes import regulation_note
from app.domain.road_network import HIT_BOTH_WAYS, RoadNetwork, edge_key, key_row_ranges
from app.domain.route import ROAD_BEARING_DEG_DECIMALS, RegulationNote
from app.domain.traffic_regulation import (
    REGULATION_KINDS, REGULATION_SPECS, RegulationKind, RegulationPlace, RegulationSlot,
)

def regulation_notes_along(network: RoadNetwork, rows: Sequence[int], *, directed: bool) -> list[tuple[RegulationNote, ...]]:
    """区間の行の並び`rows`の行ごとの、自転車に効く規制（ルートが従う OSM の規制を先に、警察の台帳の写しの参考の規制を後に、同じものは
    1つ）。両方にある規制は両方とも返す（ルートが従う1件にまとめるのは`domain/route.py: merge_section_facts`）。`directed`なら並びを走る
    向きの道筋とみなし、その向きに効く当たりと、次の行へ曲がる所の当たりだけを数える（ルートの区間）。でなければ、区間に当たった
    規制を向きと曲がる先によらず全部数える（地図で押した道）。"""
    keys = edge_key(network.edge_way_id[list(rows)], network.edge_segment[list(rows)]) if len(rows) else np.zeros(0, np.int64)
    hit_keys = network.reference_hit_key
    low, high = np.searchsorted(hit_keys, keys, side="left"), np.searchsorted(hit_keys, keys, side="right")
    turn_entry, turn_exit, turn_regulation = network.turn_hit_rows
    found = []
    for index, (row, start, stop) in enumerate(zip(rows, low.tolist(), high.tolist(), strict=True)):
        next_key = int(keys[index + 1]) if index + 1 < len(rows) else None
        notes: dict[RegulationNote, None] = {}
        for hit_row in ([row] if directed else _segment_rows(network, int(keys[index]))):
            forward = int(network.edge_forward[hit_row])
            for regulation in network.regulation_index[_run(network.edge_regulation_start, network.edge_regulation_count, hit_row)]:
                kind = REGULATION_KINDS[int(network.regulation_kind[regulation])]
                _add_note(notes, network, row, forward if REGULATION_SPECS[kind].directed else HIT_BOTH_WAYS, -1, kind, int(regulation))
            first, last = np.searchsorted(turn_entry, [hit_row, hit_row + 1])
            for exit_row, regulation in zip(turn_exit[first:last].tolist(), turn_regulation[first:last].tolist(), strict=True):
                exit_key = int(edge_key(network.edge_way_id[exit_row], network.edge_segment[exit_row]))
                if not directed or exit_key == next_key:
                    _add_note(notes, network, row, forward, exit_key, REGULATION_KINDS[int(network.regulation_kind[regulation])],
                              regulation)
        for hit in range(start, stop):
            forward = int(network.reference_hit_forward[hit])
            exit_key = int(network.reference_hit_exit_key[hit])
            if directed:
                if forward != HIT_BOTH_WAYS and forward != int(network.edge_forward[row]):
                    continue
                if exit_key >= 0 and exit_key != next_key:
                    continue
            notes[_placed_note(network, row, forward, exit_key,
                               network.reference_notes[int(network.reference_hit_note[hit])], followed=False)] = None
        found.append(tuple(notes))
    return found


def _segment_rows(network: RoadNetwork, key: int) -> range:
    """鍵`key`の区間の、両向きの行。"""
    start, stop = key_row_ranges(network, np.array([key]), np.array([key + 1]))
    return range(int(start[0]), int(stop[0]))


def _run(start: np.ndarray, count: np.ndarray, row: int) -> slice:
    return slice(int(start[row]), int(start[row]) + int(count[row]))


def _add_note(notes: dict[RegulationNote, None], network: RoadNetwork, row: int, forward: int, exit_key: int,
              kind: RegulationKind, regulation: int) -> None:
    """ルートが従う規制の番号`regulation`を、見せる文（`domain/regulation_notes.py: regulation_note`）にして`notes`へ足す。
    普通自転車を対象にしない規制は足さない。"""
    slots = [RegulationSlot.from_values(values) for values in network.regulation_slot_values[
        _run(network.regulation_slot_start, network.regulation_slot_count, regulation)]]
    if (note := regulation_note(kind, slots)) is not None:
        notes[_placed_note(network, row, forward, exit_key, note, followed=True)] = None


def _placed_note(network: RoadNetwork, row: int, forward: int, exit_key: int, note: tuple[str, str, str], *,
                 followed: bool) -> RegulationNote:
    """区間の行`row`の区間に、効く向き`forward`・出る区間の鍵`exit_key`で当たった規制`note`（`regulation_note`の組）の、地図で指す所と向き。"""
    label, when, place_value = note
    place = RegulationPlace(place_value)
    unplaced = RegulationNote(label=label, when=when, place=place, latitude=None, longitude=None, bearing_deg=None,
                              exit_bearing_deg=None, followed=followed)
    if forward == HIT_BOTH_WAYS:
        return unplaced
    # 当たりの向きが行の向きと同じか（違えば、同じ区間の逆向きの行として読む）。
    along = forward == int(network.edge_forward[row])
    if place is RegulationPlace.EDGE:
        # 区間の規制が効く（通れない）のは当たりの向きなので、走れるのはその逆。
        return unplaced.model_copy(update={
            "latitude": _rounded_degrees(network.mid_lat_e7[row]), "longitude": _rounded_degrees(network.mid_lon_e7[row]),
            "bearing_deg": _compass_deg(float(network.bearing_deg[row]) + (180.0 if along else 0.0))})
    node = int(network.edge_to[row] if along else network.edge_from[row])
    arrival = float(network.edge_end_bearing_deg[row]) if along else float(network.edge_start_bearing_deg[row]) + 180.0
    return unplaced.model_copy(update={
        "latitude": _rounded_degrees(network.node_lat_e7[node]), "longitude": _rounded_degrees(network.node_lon_e7[node]),
        "bearing_deg": _compass_deg(arrival), "exit_bearing_deg": None if exit_key < 0 else _leaving_deg(network, exit_key, node)})


def _leaving_deg(network: RoadNetwork, key: int, node: int) -> float | None:
    """鍵`key`の区間を、ノード`node`から出ていく向き（度）。区間がそのノードにつながっていなければNone。"""
    for row in _segment_rows(network, key):
        if int(network.edge_from[row]) == node:
            return _compass_deg(float(network.edge_start_bearing_deg[row]))
        if int(network.edge_to[row]) == node:
            return _compass_deg(float(network.edge_end_bearing_deg[row]) + 180.0)
    return None


def _compass_deg(degrees: float) -> float | None:
    """北から時計回りの`[0, 360)`の度（応答の桁へ丸める）。決まらない向き（NaN）はNone。"""
    return None if np.isnan(degrees) else round(degrees % 360.0, ROAD_BEARING_DEG_DECIMALS) % 360.0


def _rounded_degrees(value_e7: int) -> float:
    return round(float(to_degrees(np.asarray(value_e7))), COORDINATE_DECIMALS)

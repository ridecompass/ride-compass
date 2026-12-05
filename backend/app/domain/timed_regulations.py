"""時刻で変わる交通規制を、地図に描く値へ当てる。

時刻ごとの規制の種類別の材料の値（区間の線の塗り）、曲がる所の規制のうち時刻に効く禁止（地図の標識）、効き方が同じ間をまとめた
路面タイルのコマと、持ちの鍵に入る効き方の印を作る。同じ区間で、普通自転車も対象の規制と除外の規制が両方効くときは、自転車も禁止
とみなす（規制が効く側に倒す）。
"""

import hashlib
from datetime import datetime, timedelta

import numpy as np

from app.domain.search_graph import range_positions
from app.domain.road_network import RoadNetwork, positions_in
from app.domain.time_frames import TimeFrame, frames_from
from app.domain.time_zone import as_jst
from app.domain.traffic_regulation import (
    SLOT_FIELDS,
    RegulationSlot,
    active_between,
    active_slots,
    change_minutes,
    invariant_slots,
    RegulationKind,
    regulation_reach,
    regulation_codes,
)


def turn_rows(network: RoadNetwork, network_rows: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """曲がる所の当たり（`domain/road_network.py: RoadNetwork.turn_hit_rows`）のうち、入る行と出る行が両方とも昇順の`network_rows`に
    あるものの（入る区間の行, 出る区間の行, 規制の番号）。行は切り出した区間の順（`network_rows`の位置）。"""
    entry, exit_, regulation = network.turn_hit_rows
    rows = np.asarray(network_rows, dtype=np.int64)
    start, end = np.searchsorted(entry, rows, side="left"), np.searchsorted(entry, rows, side="right")
    hits = range_positions(start, end - start)
    entry_at = np.repeat(np.arange(len(rows)), end - start)
    exit_at = positions_in(rows, exit_[hits])
    sliced = exit_at >= 0
    return entry_at[sliced], exit_at[sliced], regulation[hits[sliced]]


def prohibited_turns(network: RoadNetwork, regulation: np.ndarray, between: tuple[datetime, datetime] | None) -> np.ndarray:
    """曲がる所の当たりの規制の番号`regulation`（`turn_rows`）ごとに、その曲がりを禁止するか。時間帯`between`（無ければ時刻で
    変わらない組だけ）に自転車も対象の組が効けば禁止する（自転車を除く組だけが効く曲がりは禁止しない）。"""
    regulations, inverse = np.unique(np.asarray(regulation, dtype=np.int64), return_inverse=True)
    slot_count, values = _regulation_slots(network, regulations)
    active = invariant_slots(values) if between is None else active_slots(values, *between)
    bicycle, _ = regulation_reach(slot_count, values, active, slotless_active=True)
    return bicycle[inverse]


def _regulation_slots(network: RoadNetwork, regulations: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """規制の番号`regulations`ごとの組の数と、その順に続けて並べた組の値（組の行ごと）。"""
    slot_count = np.asarray(network.regulation_slot_count, dtype=np.int64)[regulations]
    slot_start = np.asarray(network.regulation_slot_start, dtype=np.int64)[regulations]
    return slot_count, np.asarray(network.regulation_slot_values)[range_positions(slot_start, slot_count)]


def regulation_variant(network: RoadNetwork, rows: np.ndarray, at: datetime, *, turns: bool) -> str:
    """区間の行`rows`（昇順）に当たった規制と、`turns`なら`rows`の中の曲がる所の規制（`turn_rows`）の組のうち、時刻`at`に効いている
    ものの印（同じ印なら、`rows`の区分と、`turns`なら曲がる所の禁止も同じ。持ちの鍵のファイル名に入るので、組の数によらず同じ長さの
    ハッシュにする）。行が無ければ空。"""
    if len(rows) == 0:
        return ""
    counts = np.asarray(network.edge_regulation_count, dtype=np.int64)[rows]
    starts = np.asarray(network.edge_regulation_start, dtype=np.int64)[rows]
    positions = range_positions(starts, counts)
    regulations = np.unique(np.asarray(network.regulation_index, dtype=np.int64)[positions])
    if turns:
        regulations = np.union1d(regulations, turn_rows(network, rows)[2])
    active = active_slots(_regulation_slots(network, regulations)[1], at, at)
    return hashlib.sha256(np.packbits(active).tobytes()).hexdigest()[:16]


def _codes(network: RoadNetwork, rows: np.ndarray, active: np.ndarray, *, slotless_active: bool,
           ) -> dict[RegulationKind, np.ndarray]:
    return regulation_codes(
        np.asarray(rows, dtype=np.int64), network.edge_regulation_start, network.edge_regulation_count,
        network.regulation_index, network.regulation_kind, network.regulation_slot_count, network.regulation_slot_values,
        active, slotless_active=slotless_active)


def regulation_codes_at(network: RoadNetwork, rows: np.ndarray, at: datetime) -> dict[RegulationKind, np.ndarray]:
    """道路網の行`rows`の、時刻`at`の規制の種類ごとの材料の番号（`domain/traffic_regulation.py: REGULATION_VOCABS`）。"""
    return _codes(network, rows, active_slots(network.regulation_slot_values, at, at), slotless_active=True)


def regulation_frames(network: RoadNetwork, start: datetime, end: datetime) -> list[TimeFrame]:
    """`start`〜`end`の路面タイルのコマ。取込範囲の全体で、規制の時刻で変わる組の効き方が同じ間を1つのコマにする（曲がる所の規制も
    タイルに標識で描かれる）。印は道路網の世代と効き方から作るので、効き方が同じなら日をまたいでも同じ印になる（時刻で変わる組が
    無ければ、範囲の全体で1つの印）。組の効き方が変わる時刻（`domain/traffic_regulation.py: change_minutes`）ごとに効き方を求める。"""
    values = np.asarray(network.regulation_slot_values, dtype=np.int16).reshape(-1, len(SLOT_FIELDS))
    slots = [slot for slot in (RegulationSlot.from_values(row) for row in np.unique(values, axis=0))
             if not slot.time_invariant]
    minutes = change_minutes(slots)
    start, end = as_jst(start), as_jst(end)
    day = start.replace(hour=0, minute=0, second=0, microsecond=0)
    instants = [start]
    while day < end:
        instants += [moment for minute in minutes if start < (moment := day + timedelta(minutes=minute)) < end]
        day += timedelta(days=1)
    keys = [f"{network.revision}-" + hashlib.sha256(
        np.packbits(np.array([active_between(slot, moment, moment) for slot in slots], dtype=bool)).tobytes()).hexdigest()[:12]
            for moment in instants]
    return frames_from(instants, keys, end)

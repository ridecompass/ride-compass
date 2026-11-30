"""時刻で変わる交通規制を、探索の範囲の区間へ時間帯ごとに当てる（ルート生成のレグの判定）。

規制が当たった区間について、時間帯（レグの見込みの時間帯を前後に較正値`regulation.margin_minutes`広げた間）に効く組から規制の
種類ごとの区分の材料（`domain/traffic_regulation.py: RegulationKind`）の値を決め直し、その区間だけ区分の列・地図の線の層の値・避け方（探索から除くか・費用の倍率）・0次ハードフィルタを
作り直す。時間帯のどこかで一度でも効く組は、その時間帯の間ずっと効くとみなす（規制が効く側に倒す）。同じ区間で、普通自転車も対象の
規制と除外の規制が両方効くときは、自転車も禁止とみなす（地図と同じ決まり。その道は0次ハードフィルタで除く）。
"""

import hashlib
from collections.abc import Mapping
from dataclasses import dataclass, replace
from datetime import datetime, timedelta

import numpy as np

from app.domain.attributes import CategoricalColumn, MaterialColumn
from app.domain.geo import to_degrees
from app.domain.hard_filters import HARD_FILTER_FACT_KEYS, hard_filtered
from app.domain.road_avoidance import AvoidanceLevel, RoadAvoidanceMasks, road_avoidance_masks
from app.domain.road_classes import RoadClassDefinitions, class_columns, fact_keys, layer_columns
from app.domain.search_graph import range_positions
from app.domain.road_network import RoadNetwork, edge_key, key_row_ranges
from app.domain.time_frames import TimeFrame, frames_from
from app.domain.time_zone import as_jst
from app.domain.traffic_regulation import (
    MINUTES_PER_DAY,
    REGULATION_VOCABS,
    SLOT_FIELDS,
    RegulationSlot,
    active_between,
    active_slots,
    invariant_slots,
    RegulationKind,
    regulation_codes,
)


@dataclass(frozen=True)
class RegulationJudgement:
    """時間帯1つの規制の判定。`key`は効いている組の集まりで、同じ鍵の判定は同じ避け方になる（レグの使い回しの鍵に入る）。
    `masks`は探索の範囲の全区間の避け方。`layers`は規制の当たった区間（切り出した区間の順の行`rows`）の、地図の線の層の値。"""

    key: bytes
    masks: RoadAvoidanceMasks
    rows: np.ndarray
    layers: dict[str, CategoricalColumn]
    #: `rows`ごとに、時刻で変わる規制の組を効くとみなしたか（応答の区間の`regulation_margin`）。
    timed: np.ndarray

    def timed_at(self, row: int) -> bool:
        """切り出した区間の順の行`row`で、時刻で変わる規制の組を効くとみなしたか。"""
        position = int(np.searchsorted(self.rows, row))
        return position < len(self.rows) and self.rows[position] == row and bool(self.timed[position])

    def layer_values_at(self, row: int) -> dict[str, str | None] | None:
        """切り出した区間の順の行`row`の地図の線の層の値。規制の当たらない区間はNone（道路網の値のまま）。"""
        position = int(np.searchsorted(self.rows, row))
        if position >= len(self.rows) or self.rows[position] != row:
            return None
        return {key: column.value_at(position) for key, column in self.layers.items()}


class TimedRegulations:
    """探索の範囲（切り出した区間の順）のうち、規制が当たった区間の判定を時間帯ごとに作る。"""

    def __init__(self, network: RoadNetwork, network_rows: np.ndarray, facts: Mapping[str, MaterialColumn],
                 base_masks: RoadAvoidanceMasks, definitions: RoadClassDefinitions,
                 levels: Mapping[str, AvoidanceLevel], multipliers: Mapping[AvoidanceLevel, float]) -> None:
        """`network_rows`は切り出した区間の道路網の行、`facts`は材料の列（切り出した区間の順。区分の条件と0次ハードフィルタが
        読む事実だけを引く）。"""
        self._network = network
        counts = np.asarray(network.edge_regulation_count, dtype=np.int64)[np.asarray(network_rows, dtype=np.int64)]
        self.rows = np.flatnonzero(counts > 0)
        self._network_rows = np.asarray(network_rows, dtype=np.int64)[self.rows]
        self._facts = {key: column.take(self.rows) if isinstance(column := facts[key], CategoricalColumn)
                       else np.asarray(column)[self.rows] for key in {*fact_keys(definitions), *HARD_FILTER_FACT_KEYS}}
        self._base_masks = base_masks
        self._definitions = definitions
        self._levels = levels
        self._multipliers = multipliers
        self._cache: dict[bytes, RegulationJudgement] = {}

    def judge(self, start: datetime, end: datetime) -> RegulationJudgement | None:
        """`start`〜`end`（広げる幅を足したあとの時間帯）の判定。規制の当たった区間が無ければNone。"""
        if len(self.rows) == 0:
            return None
        active = active_slots(self._network.regulation_slot_values, start, end)
        key = np.packbits(active).tobytes()
        cached = self._cache.get(key)
        if cached is None:
            cached = self._cache[key] = self._judge(key, active)
        return cached

    def _judge(self, key: bytes, active: np.ndarray) -> RegulationJudgement:
        network = self._network
        codes = _codes(network, self._network_rows, active, slotless_active=True)
        n = len(self.rows)
        timed = _codes(network, self._network_rows, active & ~invariant_slots(network.regulation_slot_values),
                       slotless_active=False)
        facts = {**self._facts, **{kind.value: CategoricalColumn(kind_codes, REGULATION_VOCABS[kind])
                                   for kind, kind_codes in codes.items()}}
        classes = class_columns(self._definitions, facts, n)
        masks = road_avoidance_masks(classes, self._levels, self._multipliers, n)
        excluded = masks.excluded | hard_filtered(facts, n)
        base = self._base_masks
        full_excluded, full_scale, full_deciding = base.excluded.copy(), base.cost_scale.copy(), base.deciding_row.copy()
        full_excluded[self.rows] = excluded
        full_scale[self.rows] = np.where(excluded, 1.0, masks.cost_scale)
        full_deciding[self.rows] = masks.deciding_row
        return RegulationJudgement(
            key=key, masks=replace(base, excluded=full_excluded, cost_scale=full_scale, deciding_row=full_deciding),
            rows=self.rows, layers=layer_columns(self._definitions, {**facts, **classes}),
            timed=np.logical_or.reduce([kind_codes != 0 for kind_codes in timed.values()]))


#: 最後に求めた道路網と、その規制の当たった行と、行ごとのその道の全区間の外接矩形（最小の経度・緯度、最大の経度・緯度の度）。道路網は
#: 入れ替えのたびに別のオブジェクトになるので、同じオブジェクトなら求め直さない。
_regulated: tuple[RoadNetwork, np.ndarray, np.ndarray] | None = None


def _regulated_rows(network: RoadNetwork) -> tuple[np.ndarray, np.ndarray]:
    global _regulated
    cached = _regulated
    if cached is not None and cached[0] is network:
        return cached[1], cached[2]
    rows = np.flatnonzero(np.asarray(network.edge_regulation_count) > 0)
    way_of_row = np.asarray(network.edge_way_id)
    ways, owner = np.unique(way_of_row[rows], return_inverse=True)
    start, stop = key_row_ranges(network, edge_key(ways, np.zeros_like(ways)), edge_key(ways + 1, np.zeros_like(ways)))
    counts = stop - start
    members, offsets = range_positions(start, counts), np.cumsum(counts) - counts
    bounds = np.zeros((len(rows), 4))
    if len(rows):
        bounds = to_degrees(np.column_stack([
            np.minimum.reduceat(np.asarray(network.edge_min_lon_e7)[members], offsets),
            np.minimum.reduceat(np.asarray(network.edge_min_lat_e7)[members], offsets),
            np.maximum.reduceat(np.asarray(network.edge_max_lon_e7)[members], offsets),
            np.maximum.reduceat(np.asarray(network.edge_max_lat_e7)[members], offsets),
        ])[owner.reshape(-1)])
    _regulated = (network, rows, bounds)
    return rows, bounds


def regulated_rows_within(network: RoadNetwork, min_lon: float, min_lat: float, max_lon: float, max_lat: float) -> np.ndarray:
    """道の全区間の外接矩形が範囲に交わる道の、規制の当たった全部の区間の行（昇順）。範囲に掛かる道のフィーチャーは範囲の外の
    区間ともつなぐ（`domain/road_features.py: map_edges`）ので、つなぎ方は範囲の外の区間の規制にも依る。"""
    rows, bounds = _regulated_rows(network)
    return rows[(bounds[:, 0] <= max_lon) & (bounds[:, 2] >= min_lon) & (bounds[:, 1] <= max_lat) & (bounds[:, 3] >= min_lat)]


def regulation_variant(network: RoadNetwork, rows: np.ndarray, at: datetime) -> str:
    """区間の行`rows`に当たった規制の組のうち、時刻`at`に効いているものの印（同じ印なら、`rows`の区分は同じ。持ちの鍵のファイル名に
    入るので、組の数によらず同じ長さのハッシュにする）。行が無ければ空。"""
    if len(rows) == 0:
        return ""
    counts = np.asarray(network.edge_regulation_count, dtype=np.int64)[rows]
    starts = np.asarray(network.edge_regulation_start, dtype=np.int64)[rows]
    positions = range_positions(starts, counts)
    regulations = np.unique(np.asarray(network.regulation_index, dtype=np.int64)[positions])
    slot_count = np.asarray(network.regulation_slot_count, dtype=np.int64)[regulations]
    slot_start = np.asarray(network.regulation_slot_start, dtype=np.int64)[regulations]
    slots = range_positions(slot_start, slot_count)
    active = active_slots(np.asarray(network.regulation_slot_values)[slots], at, at)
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
    """`start`〜`end`の路面タイルのコマ。取込範囲の全体で、時刻で変わる規制の組の効き方が同じ間を1つのコマにする。印は道路網の
    世代と効き方から作るので、効き方が同じなら日をまたいでも同じ印になる（時刻で変わる組が無ければ、範囲の全体で1つの印）。
    組の効き方が変わるのは、組の時間の欄の両端と0:00（曜日・期間の変わり目）だけなので、その時刻ごとに効き方を求める。"""
    values = np.asarray(network.regulation_slot_values, dtype=np.int16).reshape(-1, len(SLOT_FIELDS))
    slots = [slot for slot in (RegulationSlot.from_values(row) for row in np.unique(values, axis=0))
             if not slot.time_invariant]
    minutes = sorted({0, *(minute for slot in slots for minute in (slot.hours_from, slot.hours_to, slot.except_hours_from,
                                                                     slot.except_hours_to)
                           if minute is not None and minute < MINUTES_PER_DAY)})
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

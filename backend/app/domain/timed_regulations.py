"""時刻で変わる交通規制を、探索の範囲の区間へ時間帯ごとに当てる（ルート生成のレグの判定）。

規制が当たった区間について、時間帯（レグの見込みの時間帯を前後に較正値`regulation.margin_minutes`広げた間）に効く組から規制の
種類ごとの区分の材料（`domain/traffic_regulation.py: RegulationKind`）の値を決め直し、その区間だけ区分の列・地図の線の層の値・避け方（探索から除くか・費用の倍率）・0次ハードフィルタを
作り直す。曲がる所に当たった規制（`domain/traffic_regulation.py: RegulationPlace.TURN`）は、時間帯に自転車も対象の組が効けば、
入る区間から出る区間への曲がりに、その種類の決まり（`domain/legal_rules.py: TURN_PROHIBITED_RULES`）の行の段を効かせる（自転車を
除く組だけが効く曲がりには効かせない）。時間帯のどこかで一度でも効く組は、その時間帯の間ずっと効くとみなす（規制が効く側に倒す）。同じ区間で、普通自転車も対象の
規制と除外の規制が両方効くときは、自転車も禁止とみなす（地図と同じ決まり。その道は0次ハードフィルタで除く）。
"""

import hashlib
from collections.abc import Mapping
from dataclasses import dataclass, replace
from datetime import datetime, timedelta

import numpy as np

from app.domain.attributes import CategoricalColumn, MaterialColumn
from app.domain.hard_filters import HARD_FILTER_FACT_KEYS, hard_filtered
from app.domain.legal_rules import TURN_PROHIBITED_RULES
from app.domain.road_avoidance import AvoidanceLevel, RoadAvoidanceMasks, road_avoidance_masks
from app.domain.road_classes import RoadClassDefinitions, class_columns, fact_keys, layer_columns, regulation_row_key
from app.domain.search_graph import range_positions
from app.domain.road_network import RoadNetwork, positions_in
from app.domain.time_frames import TimeFrame, frames_from
from app.domain.time_zone import as_jst
from app.domain.traffic_regulation import (
    EDGE_REGULATION_KINDS,
    REGULATION_KINDS,
    REGULATION_VOCABS,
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


@dataclass(frozen=True)
class RegulationJudgement:
    """時間帯1つの規制の判定。`key`は効いている組の集まりで、同じ鍵の判定は同じ判定になる（レグの使い回しの鍵に入る）。`cost_key`は
    そのうち区間に当たる種類の組の集まりで、同じ鍵の判定は同じ避け方になる（曲がる所の禁止だけが違う判定で、区間の費用を組み直さない）。
    `masks`は探索の範囲の全区間の避け方。`layers`は規制の当たった区間（切り出した区間の順の行`rows`）の、地図の線の層の値。"""

    key: bytes
    cost_key: bytes
    masks: RoadAvoidanceMasks
    rows: np.ndarray
    layers: dict[str, CategoricalColumn]
    #: `rows`ごとに、時刻で変わる規制の組を効くとみなしたか（応答の区間の`regulation_margin`）。
    timed: np.ndarray
    #: 段を効かせる禁止の曲がりの（入る区間, 出る区間）の行（切り出した区間の順。形は(曲がり, 2)）。段が「通る」の曲がりは持たない。
    turns: np.ndarray
    #: `turns`ごとの、その曲がりの決まりの段の倍率（1より大きい。「通らない」は無限大）。
    turn_scale: np.ndarray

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
        self._turns = turn_rows(network, network_rows)
        # 規制の種類の番号 → 曲がる所の決まりの段の倍率（曲がる所の決まりの無い種類と、段の無い行は「通る」の1）。
        self._turn_scale_by_kind = np.ones(len(REGULATION_KINDS))
        for name, rule in TURN_PROHIBITED_RULES.items():
            self._turn_scale_by_kind[REGULATION_KINDS.index(rule.regulation)] = multipliers[levels.get(regulation_row_key(name), "pass")]
        self._edge_slots = edge_slots(network)
        self._cache: dict[bytes, RegulationJudgement] = {}

    def judge(self, start: datetime, end: datetime) -> RegulationJudgement | None:
        """`start`〜`end`（広げる幅を足したあとの時間帯）の判定。規制の当たった区間も曲がる所も無ければNone。"""
        if len(self.rows) == 0 and len(self._turns[0]) == 0:
            return None
        active = active_slots(self._network.regulation_slot_values, start, end)
        key = np.packbits(active).tobytes()
        cached = self._cache.get(key)
        if cached is None:
            cached = self._cache[key] = self._judge(key, np.packbits(active & self._edge_slots).tobytes(), active, (start, end))
        return cached

    def _judge(self, key: bytes, cost_key: bytes, active: np.ndarray, between: tuple[datetime, datetime]) -> RegulationJudgement:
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
        entry, exit_, regulation = self._turns
        scale = np.where(prohibited_turns(network, regulation, between), self._turn_scale_by_kind[
            np.asarray(network.regulation_kind, dtype=np.int64)[np.asarray(regulation, dtype=np.int64)]], 1.0)
        prohibited = scale > 1.0
        return RegulationJudgement(
            key=key, cost_key=cost_key, masks=replace(base, excluded=full_excluded, cost_scale=full_scale, deciding_row=full_deciding),
            rows=self.rows, layers=layer_columns(self._definitions, {**facts, **classes}),
            timed=np.logical_or.reduce([kind_codes != 0 for kind_codes in timed.values()]),
            turns=np.stack([entry[prohibited], exit_[prohibited]], axis=1), turn_scale=scale[prohibited])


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


def edge_slots(network: RoadNetwork) -> np.ndarray:
    """組の行ごとに、区間に当たる種類の規制の組か（組の行は規制の順に続けて並ぶ）。"""
    on_edges = np.isin(network.regulation_kind, [REGULATION_KINDS.index(kind) for kind in EDGE_REGULATION_KINDS])
    return np.repeat(on_edges, np.asarray(network.regulation_slot_count, dtype=np.int64))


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

"""時刻で変わる交通規制を、探索の範囲の区間へ当てる。

規制が当たった区間について、効く組から規制の種類ごとの区分の材料（`domain/traffic_regulation.py: RegulationKind`）の値を決め直し、
その区間だけ区分の列・地図の線の層の値・避け方（探索から除くかを含む）を作り直す。曲がる所に当たった規制
（`domain/traffic_regulation.py: RegulationPlace.TURN`）は、出る区間へ着く時に組が効けば、入る区間から出る区間への曲がりを通らない
（決まりは`domain/legal_rules.py: TURN_PROHIBITED_RULES`）。

見方は2つ。道を探す重さは、時間帯の間ずっと効く組だけを当てる（`judge`）。ルートが通れるかは、着く時刻で決める
（`closings`・`along`。着くまでの時間の前後に、安全マージンの割合をみる）。
"""

import hashlib
from collections.abc import Mapping
from dataclasses import dataclass, replace
from datetime import datetime, timedelta

import numpy as np

from app.domain.attributes import CategoricalColumn, MaterialColumn
from app.domain.hard_filters import HARD_FILTER_FACT_KEYS, hard_filtered
from app.domain.road_avoidance import AvoidanceLevel, RoadAvoidanceMasks, road_avoidance_masks
from app.domain.road_classes import RoadClassDefinitions, class_columns, fact_keys, layer_columns
from app.domain.search_graph import range_members, range_positions
from app.domain.road_network import RoadNetwork, positions_in
from app.domain.time_frames import TimeFrame, frames_from
from app.domain.time_zone import as_jst
from app.domain.traffic_regulation import (
    EDGE_REGULATION_KINDS,
    REGULATION_VOCABS,
    SLOT_FIELDS,
    RegulationSlot,
    active_between,
    active_hours,
    active_slots,
    active_slots_during,
    change_minutes,
    codes_of_hits,
    invariant_slots,
    RegulationKind,
    regulation_reach,
    regulation_codes,
)


@dataclass(frozen=True)
class RegulationJudgement:
    """時間帯1つの規制の判定。`key`は効いている規制の当たりの集まりの印で、同じ鍵の判定は同じ判定になる。`masks`は探索の範囲の全区間の避け方。`layers`は規制の当たった区間（切り出した区間の順の行`rows`）の、地図の線の層の値。"""

    key: bytes
    masks: RoadAvoidanceMasks
    #: 通らない禁止の曲がりの（入る区間, 出る区間）の行（切り出した区間の順。形は(曲がり, 2)）。
    turns: np.ndarray


@dataclass(frozen=True)
class RegulationsAlong:
    """ルートの区間ごと（通る順）の、着く時刻に効いている規制の判定。"""

    #: 通れない区間か曲がりを通るか。
    closed: bool
    #: 時刻で変わる規制の組を効くとみなしたか（応答の区間の`regulation_margin`）。
    timed: np.ndarray
    #: 地図の線の層の値。規制の当たらない区間はNone（道路網の値のまま）。
    layers: list[dict[str, str | None] | None]


@dataclass(frozen=True)
class Closings:
    """区間・曲がりごとの、着くと通れない時間（出発からの時間）。`rows`は区間の行（曲がりは入る区間と出る区間の行）で、同じ行が何度も出うる。"""

    rows: np.ndarray
    begin: np.ndarray
    end: np.ndarray
    turns: np.ndarray
    turn_begin: np.ndarray
    turn_end: np.ndarray


class TimedRegulations:
    """探索の範囲（切り出した区間の順）のうち、規制が当たった区間の判定を、通る時刻ごとに作る。"""

    def __init__(self, network: RoadNetwork, network_rows: np.ndarray, facts: Mapping[str, MaterialColumn],
                 base_masks: RoadAvoidanceMasks, definitions: RoadClassDefinitions,
                 levels: Mapping[str, AvoidanceLevel], multipliers: Mapping[AvoidanceLevel, float]) -> None:
        """`network_rows`は切り出した区間の道路網の行、`facts`は材料の列（切り出した区間の順。区分の条件と0次ハードフィルタが
        読む事実だけを引く。区間に当たる規制の種類の材料は、時間帯ごとに決め直すので引かない）。"""
        counts = np.asarray(network.edge_regulation_count, dtype=np.int64)[np.asarray(network_rows, dtype=np.int64)]
        self.rows = np.flatnonzero(counts > 0)
        keys = {*fact_keys(definitions), *HARD_FILTER_FACT_KEYS} - {kind.value for kind in EDGE_REGULATION_KINDS}
        self._facts = {key: column.take(self.rows) if isinstance(column := facts[key], CategoricalColumn)
                       else np.asarray(column)[self.rows] for key in keys}
        self._base_masks = base_masks
        self._definitions = definitions
        self._levels = levels
        self._multipliers = multipliers
        entry, exit_, turn_regulation = turn_rows(network, network_rows)
        self._turns = np.stack([entry, exit_], axis=1)
        first = np.asarray(network.edge_regulation_start, dtype=np.int64)[np.asarray(network_rows, dtype=np.int64)[self.rows]]
        # 規制の当たり: 区間に当たるもの（`_owner`は`rows`の位置）、続けて曲がる所に当たるもの。
        self._owner, hits = range_members(first, counts[self.rows])
        regulation = np.concatenate([np.asarray(network.regulation_index, dtype=np.int64)[hits], turn_regulation]).astype(np.int64)
        self._kind_of_hit = np.asarray(network.regulation_kind, dtype=np.int64)[regulation[:len(self._owner)]]
        self._passed_rows = np.concatenate([self.rows[self._owner], exit_]).astype(np.int64)
        self._hit_count = counts[self.rows]
        self._hit_start = np.cumsum(self._hit_count) - self._hit_count
        self._slot_count, self._slot_values = _regulation_slots(network, regulation)
        self._slot_start = np.cumsum(self._slot_count) - self._slot_count
        self._invariant = invariant_slots(self._slot_values)
        self._cache: dict[bytes, RegulationJudgement] = {}

    def judge(self, start: datetime, between: tuple[float, float] | None) -> RegulationJudgement | None:
        """`start`から`between`時間後（始まりと終わり）の間、ずっと効く組を当てた判定。`between`が無ければ、時刻で変わらない組だけが効く。
        規制の当たった区間も曲がる所も無ければNone。"""
        if len(self._passed_rows) == 0:
            return None
        begin, end = (None, None) if between is None else (np.full(len(self._passed_rows), hours) for hours in between)
        hit_active, _ = self._active(np.arange(len(self._passed_rows)), start, begin, end, throughout=True)
        key = hashlib.sha256(np.packbits(hit_active).tobytes()).digest()
        if key not in self._cache:
            self._cache[key] = self._judge(key, hit_active)
        return self._cache[key]

    def _active(self, hits: np.ndarray, start: datetime, begin: np.ndarray | None, end: np.ndarray | None, *, throughout: bool,
                ) -> tuple[np.ndarray, np.ndarray]:
        """規制の当たり`hits`ごとの、`start`から`begin`〜`end`時間後（`hits`の順）に効くかと、時刻で変わる組が効くか。時間が無ければ、時刻で
        変わらない組だけを見る。"""
        owner, slots = range_members(self._slot_start[hits], self._slot_count[hits])
        invariant = self._invariant[slots]
        active = invariant if begin is None or end is None else active_slots_during(
            self._slot_values[slots], start, begin[owner], end[owner], throughout=throughout)
        hit_active, timed = self._slot_count[hits] == 0, np.zeros(len(hits), dtype=bool)
        np.logical_or.at(hit_active, owner, active)
        np.logical_or.at(timed, owner, active & ~invariant)
        return hit_active, timed

    def _arriving(self, hits: np.ndarray, start: datetime, hours: np.ndarray, margin: float) -> tuple[np.ndarray, np.ndarray]:
        """規制の当たり`hits`ごとの、`start`から`hours`時間後（`hits`の順）に着く時に効くか（`_active`）。着く時刻のずれに備えて、着くまでの時間の前後に
        `margin`の割合をみて、その間のどこかで効けば効くとする。"""
        return self._active(hits, start, hours * (1.0 - margin), hours * (1.0 + margin), throughout=False)

    def closings(self, start: datetime, until: float, margin: float) -> Closings:
        """`start`から`until`時間後までに着くと、時刻で変わる規制のために通れない時間。いつでも通れない所は含まない。"""
        slots, slot_of = np.unique(self._slot_values.reshape(-1, len(SLOT_FIELDS)), axis=0, return_inverse=True)
        changes = {hours / share for slot in map(RegulationSlot.from_values, slots) if not slot.time_invariant
                   for window in active_hours(slot, start, 0.0, until * (1.0 + margin)) for hours, share in zip(window, (1.0 + margin, 1.0 - margin), strict=True)}
        # 効き方は、替わる所の間では同じ。間の真ん中で、組の種類ごとに1度だけ判定する。
        edges = np.array([0.0, *sorted(hours for hours in changes if 0.0 < hours < until), until])
        middle = np.tile((edges[:-1] + edges[1:]) / 2, len(slots))
        slot_active = active_slots_during(np.repeat(slots, len(edges) - 1, axis=0), start, middle * (1.0 - margin), middle * (1.0 + margin),
                                          throughout=False).reshape(len(slots), len(edges) - 1)
        # 見るのは、時刻で変わる組を持つ当たりのある区間（その区間のほかの当たりも合わせて判定する）と曲がりだけ。
        on_edges, always = len(self._owner), self._active(np.arange(len(self._passed_rows)), start, None, None, throughout=False)[0]
        varies = ~always & (self._slot_count > 0)
        at = np.unique(self._owner[varies[:on_edges]])
        owner, edge_hits = range_members(self._hit_start[at], self._hit_count[at])
        hits = np.concatenate([edge_hits, on_edges + np.flatnonzero(varies[on_edges:])])
        hit_of, hit_slots = range_members(self._slot_start[hits], self._slot_count[hits])
        facts, kinds, turns = self._facts_at(at), self._kind_of_hit[edge_hits], self._turns[hits[len(edge_hits):] - on_edges]

        def excluded(active: np.ndarray) -> np.ndarray:
            return self._judged(facts, codes_of_hits(len(at), owner, kinds, active[:len(edge_hits)]), len(at))[3]

        never, found = excluded(always[hits]), []
        for step in range(len(edges) - 1):
            active = always[hits]
            active[hit_of[slot_active[slot_of.reshape(-1)[hit_slots], step]]] = True
            found.append((self.rows[at[excluded(active) & ~never]], turns[active[len(edge_hits):]]))
        begin, end, turn_begin, turn_end = (np.repeat(some, [len(both[side]) for both in found]) for side in (0, 1) for some in (edges[:-1], edges[1:]))
        return Closings(np.concatenate([rows for rows, _ in found]), begin, end, np.concatenate([turns for _, turns in found]), turn_begin, turn_end)

    def _facts_at(self, at: np.ndarray) -> dict[str, MaterialColumn]:
        """`rows`の位置`at`の区間の事実。"""
        return {key: column.take(at) if isinstance(column, CategoricalColumn) else column[at] for key, column in self._facts.items()}

    def along(self, start: datetime, path: np.ndarray, hours: np.ndarray, margin: float) -> RegulationsAlong:
        """区間の行`path`を順に、`hours`時間後（`path`の順）に着くルートの判定。"""
        at, timed = np.searchsorted(self.rows, path), np.zeros(len(path), dtype=bool)
        on, closed = np.flatnonzero(np.isin(path, self.rows)), False
        layers: list[dict[str, str | None] | None] = [None] * len(path)
        if len(on):
            owner, hits = range_members(self._hit_start[at[on]], self._hit_count[at[on]])
            active, by_time = self._arriving(hits, start, hours[on][owner], margin)
            facts, classes, _, excluded = self._judged(self._facts_at(at[on]), codes_of_hits(len(on), owner, self._kind_of_hit[hits], active), len(on))
            columns, closed = layer_columns(self._definitions, {**facts, **classes}), bool(excluded.any())
            timed[on] = np.logical_or.reduce([codes != 0 for codes in codes_of_hits(len(on), owner, self._kind_of_hit[hits], by_time).values()])
            for position, index in enumerate(on.tolist()):
                layers[index] = {key: column.value_at(position) for key, column in columns.items()}
        span = len(self._base_masks.excluded)
        turn, step = np.nonzero((self._turns[:, 0] * span + self._turns[:, 1])[:, None] == (path[:-1] * span + path[1:])[None])
        closed = closed or bool(self._arriving(len(self._owner) + turn, start, hours[1:][step], margin)[0].any())
        return RegulationsAlong(closed, timed, layers)

    def _judged(self, facts: dict[str, MaterialColumn], codes: dict[RegulationKind, np.ndarray], n: int,
                ) -> tuple[dict[str, MaterialColumn], dict[str, CategoricalColumn], RoadAvoidanceMasks, np.ndarray]:
        """規制の種類の材料が`codes`の時の、`n`本の区間の事実・区分・避け方・探索から除くか。"""
        facts = {**facts, **{kind.value: CategoricalColumn(kind_codes, REGULATION_VOCABS[kind]) for kind, kind_codes in codes.items()}}
        classes = class_columns(self._definitions, facts, n)
        masks = road_avoidance_masks(classes, self._levels, self._multipliers, n)
        return facts, classes, masks, masks.excluded | hard_filtered(facts, n)

    def _judge(self, key: bytes, hit_active: np.ndarray) -> RegulationJudgement:
        n, on_edges = len(self.rows), len(self._owner)
        _, _, masks, excluded = self._judged(self._facts, codes_of_hits(n, self._owner, self._kind_of_hit, hit_active[:on_edges]), n)
        base = self._base_masks
        full_excluded, full_scale = base.excluded.copy(), base.cost_scale.copy()
        full_deciding, full_deciding_level = base.deciding_row.copy(), base.deciding_level.copy()
        full_excluded[self.rows] = excluded
        full_scale[self.rows] = np.where(excluded, 1.0, masks.cost_scale)
        full_deciding[self.rows] = masks.deciding_row
        full_deciding_level[self.rows] = masks.deciding_level
        return RegulationJudgement(
            key=key, masks=replace(base, excluded=full_excluded, cost_scale=full_scale, deciding_row=full_deciding,
                                   deciding_level=full_deciding_level),
            turns=self._turns[hit_active[on_edges:]])


def turn_rows(network: RoadNetwork, network_rows: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """曲がる所の当たり（`domain/road_network.py: RoadNetwork.turn_hit_rows`）のうち、入る行と出る行が両方とも昇順の`network_rows`に
    あるものの（入る区間の行, 出る区間の行, 規制の番号）。行は切り出した区間の順（`network_rows`の位置）。"""
    entry, exit_, regulation = network.turn_hit_rows
    rows = np.asarray(network_rows, dtype=np.int64)
    start, end = np.searchsorted(entry, rows, side="left"), np.searchsorted(entry, rows, side="right")
    entry_at, hits = range_members(start, end - start)
    exit_at = positions_in(rows, exit_[hits])
    sliced = exit_at >= 0
    return entry_at[sliced], exit_at[sliced], regulation[hits[sliced]]


def prohibited_turns(network: RoadNetwork, regulation: np.ndarray, between: tuple[datetime, datetime] | None) -> np.ndarray:
    """曲がる所の当たりの規制の番号`regulation`（`turn_rows`）ごとに、その曲がりを禁止するか。時間帯`between`（無ければ時刻で
    変わらない組だけ）に組が効けば禁止する。"""
    regulations, inverse = np.unique(np.asarray(regulation, dtype=np.int64), return_inverse=True)
    slot_count, values = _regulation_slots(network, regulations)
    active = invariant_slots(values) if between is None else active_slots(values, *between)
    return regulation_reach(slot_count, active, slotless_active=True)[inverse]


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
        rows, network.edge_regulation_start, network.edge_regulation_count,
        network.regulation_index, network.regulation_kind, network.regulation_slot_count, active,
        slotless_active=slotless_active)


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

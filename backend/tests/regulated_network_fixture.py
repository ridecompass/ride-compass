"""時刻で変わる交通規制の判定（`domain/timed_regulations.py: TimedRegulations`）へ渡す、規制の列だけを持つ道路網の代役。"""

from collections.abc import Sequence
from types import SimpleNamespace

import numpy as np

from app.domain.traffic_regulation import REGULATION_KINDS, SLOT_FIELDS, RegulationKind, RegulationSlot


def regulated_network(edges: Sequence[Sequence[int]],
                      regulations: Sequence[tuple[RegulationKind, Sequence[RegulationSlot]]] = ()) -> SimpleNamespace:
    """区間ごとに当たる規制の番号（`edges`）と、番号ごとの規制の種類と組（`regulations`）から作る。曲がりに当たる規制は無い。"""
    slots = [slot.as_values() for _, kind_slots in regulations for slot in kind_slots]
    slot_counts = [len(kind_slots) for _, kind_slots in regulations]
    return SimpleNamespace(
        edge_regulation_count=np.array([len(hits) for hits in edges], dtype=np.int64),
        edge_regulation_start=np.cumsum([0, *(len(hits) for hits in edges)])[:-1].astype(np.int64),
        regulation_index=np.array([index for hits in edges for index in hits], dtype=np.int64),
        regulation_slot_start=np.cumsum([0, *slot_counts])[:-1].astype(np.int64),
        regulation_slot_count=np.array(slot_counts, dtype=np.int64),
        regulation_kind=np.array([REGULATION_KINDS.index(kind) for kind, _ in regulations], dtype=np.int64),
        regulation_slot_values=np.array(slots, dtype=np.int16).reshape(len(slots), len(SLOT_FIELDS)),
        turn_hit_rows=(np.zeros(0, dtype=np.int64),) * 3,
    )

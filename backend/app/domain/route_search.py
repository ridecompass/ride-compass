"""経路を区間の順にたどった時刻と費用、費用の下界、応答に出す並びの値。"""

from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np

from app.domain.leg_costs import LegCostArrays, LegCostComposer
from app.domain.lens_total import round_lens_values
from app.domain.route import COST_SECONDS_DECIMALS, CandidateOrder, EvaluatedRoute


@dataclass(frozen=True)
class EdgePassage:
    """経路の1区間を、探索と同じ値でたどった時刻（`route_passages`）。"""

    # 出発から、この区間に入るまでの秒（走行と、曲がる待ちを含む）。到達予想はこれから出す。
    elapsed_seconds: float
    # この区間を走る秒。
    seconds: float
    # この区間の費用。
    cost: float


def transition_values_along(values: np.ndarray, entries: Sequence[int | None]) -> list[float]:
    """経路に沿った遷移ごとの、遷移の値`values`（`domain/turn_structure.py: TurnExpandedStructure.turn_seconds`・
    `TurnExpandedStructure.turn_kickoffs`）。区間の数−1個で、
    遷移が無ければ0。"""
    return [0.0 if entry is None else float(values[entry]) for entry in entries]


def route_cost(passages: Sequence[EdgePassage], turn_seconds: Sequence[float], turn_kickoffs: Sequence[float],
               composer: LegCostComposer) -> float:
    """経路の費用（秒）: 探索と同じ費用の配列から読んだ区間の費用と、曲がる所の費用（`LegCostComposer.transition_costs`）の和。"""
    turns = composer.transition_costs(np.asarray(turn_seconds, dtype=np.float64),
                                      np.asarray(turn_kickoffs, dtype=np.float64))
    return sum(passage.cost for passage in passages) + float(turns.sum())


def route_passages(
    legs: Sequence[LegCostArrays], turn_waits: Sequence[float], path: Sequence[int], leg_of_edge: Sequence[int],
    entries: Sequence[int | None],
) -> list[EdgePassage]:
    """経路の区間ごとの、出発からの秒・走る秒・費用。`path`は区間の番号（探索の行）、`entries`はその遷移の位置
    （`TurnExpandedStructure.entries_along`）、`turn_waits`は遷移ごとの曲がる待ち（`transition_values_along`）。区間の値は、探索が読んだのと
    同じ配列（`LegCostArrays`）から読み、前の区間の勢いで変わる分も、その区間に数える。"""
    passages: list[EdgePassage] = []
    elapsed = 0.0
    for index, leg_index, wait, entry in zip(path, leg_of_edge, [*turn_waits, 0.0], [None, *entries], strict=True):
        leg = legs[leg_index]
        seconds, cost = float(leg.travel_seconds_lazy[index]), float(leg.cost_lazy[index])
        if entry is not None:
            seconds += float(leg.momentum_seconds[entry])
            cost += float(leg.momentum_cost[entry])
        passages.append(EdgePassage(elapsed_seconds=elapsed, seconds=seconds, cost=cost))
        elapsed += seconds + wait
    return passages


#: 並べ方を利用者に言う文（長さの指定がある生成と、無い生成）。
CANDIDATE_ORDER_WORDING = {
    "per_km": "所要時間に、負荷と、好む・避ける道、走りたい所の分を足し引きした値を、1kmあたりにして少ない順です。余計に走った距離は数えません。",
    "total": "所要時間に、負荷と、好む・避ける道、走りたい所の分を足し引きした値の少ない順です。",
}


def order_of_length(unit: float) -> CandidateOrder:
    """目標距離がある生成と、その目標距離を添えたルート編集の、並べた値。`unit`は有効距離1mあたりの費用の秒。"""
    return CandidateOrder(per_km=True, seconds=float(round_lens_values(unit * 1000.0)))


def order_of_total(cost_seconds: float) -> CandidateOrder:
    """目標距離が無い生成と、目標距離を添えないルート編集の、並べた値。`cost_seconds`は費用の合計の秒。"""
    return CandidateOrder(per_km=False, seconds=round(cost_seconds, COST_SECONDS_DECIMALS))


def quickest_route(drafts: list[EvaluatedRoute]) -> EvaluatedRoute | None:
    """最速の印を付ける1本。見積もりの所要時間がいちばん短い候補（同着は並びの先の方）。候補が2本に満たないなら、比べる相手が
    無いのでNone。"""
    if len(drafts) < 2:
        return None
    return min(drafts, key=lambda draft: draft.estimated_duration_seconds)

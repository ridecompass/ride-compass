"""必ず通る道（経由地の道）を、道の区間の並びにする。

道は、押した点（始まり・直した所・終わり）を順に通り、点と点の間は画面に見せた線に沿って、引いた向きに走る。線の上を走れない所（一方通行の逆走・
通行禁止・途切れ）だけを、近くの道でつなぐ。
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from itertools import groupby

import numpy as np

from app.domain.road_costs import RoadCosts, lightest_through

#: 区間の両端がこれより線に近ければ、線の上の区間とする（m）。線は画面に見せた道の形そのものなので、座標の丸めの分だけ取る。
ON_LINE_M = 10.0
#: 線から外れた区間の長さに掛ける倍率。線に沿って行ける所を、外れて近道しないだけ大きく取る。
OFF_LINE_SCALE = 1000.0


@dataclass(frozen=True)
class FixedRoad:
    #: 走る区間の並び。始めの区間は道の始まりの交差点から出て、終わりの区間は道の終わりの交差点へ着く。
    path: np.ndarray
    #: 線から外れた所を、近くの道でつないだ数。
    joins: int


def fixed_road(costs: RoadCosts, pressed: Sequence[int], on_line: np.ndarray) -> FixedRoad | None:
    """押した点を寄せた交差点`pressed`を順に通り、線の上の区間（区間ごとの真偽`on_line`）をできるだけ走る道。どの刻みかで通れれば通れるとし、
    着く時刻に通れない所は、ルートを走り直す時につなぎ直す。着けないか、長さが無ければNone。"""
    legs, _ = lightest_through(costs.by_length().leaned(np.where(on_line, 1.0, OFF_LINE_SCALE)), [node for node, _ in groupby(pressed)])
    path = np.concatenate([np.zeros(0, dtype=np.int64), *legs])
    if not len(path):
        return None
    off = np.concatenate([[False], ~on_line[path]])
    return FixedRoad(path, int(np.count_nonzero(off[1:] & ~off[:-1])))


def spelled_out(costs: RoadCosts, places: Sequence[int], fixed: Mapping[int, np.ndarray]) -> list[int]:
    """`places`（順に通る交差点）の、決まった道の間（間の番号→区間の並び`fixed`）を、その道が通る交差点で埋めたもの。"""
    nodes = [places[0]]
    for k, place in enumerate(places[1:]):
        if k in fixed:
            nodes.extend(costs.edge_to[fixed[k][:-1]].tolist())
        nodes.append(place)
    return nodes

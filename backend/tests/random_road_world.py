"""乱数で作る小さな道路網と、その上の素朴な探し方。探索の部品（`app/domain/routing.py`・`route_joining.py`・`route_rules.py`・
`shortcut_table.py`・`route_halves.py`）の答えを、速くする工夫の無い探し方の答えと比べるために使う。

使う側: `test_routing.py`・`test_route_joining.py`・`test_route_rules.py`・`test_shortcut_table.py`・`test_route_halves.py`。
"""
import heapq
from dataclasses import dataclass
from types import SimpleNamespace
from typing import cast

import numpy as np

from app.domain.geo import KM_PER_DEGREE_LATITUDE, LatLonPoint, km_per_degree_longitude, plane_m, to_coordinate_units
from app.domain.road_network import RoadNetwork
from app.domain.routing import Entries, Transitions
from app.domain.search_graph import SEARCH_INDEX_DTYPE, CsrGraphStructure, row_starts
from app.domain.shortcut_shape import shortcut_columns
from app.domain.shortcut_table import PointLinks, ShortcutTable, links_between

_SIDE = 7


@dataclass(frozen=True)
class RandomWorld:
    """格子から道を抜き、長さ・費用・曲がりの費用を乱数にした道路網（約45の交差点）。一方通行・行き止まり・曲がりの禁止・同じ点へ
    戻る道を含む。"""

    latitude: np.ndarray
    longitude: np.ndarray
    edge_from: np.ndarray
    edge_to: np.ndarray
    reverse_edge: np.ndarray
    length_m: np.ndarray
    cost: np.ndarray
    # 曲がりの全部（禁止は費用が無限大）と、来た道をすぐ戻る曲がりを除いたもの。
    turns: Transitions
    slim: Transitions

    @property
    def node_count(self) -> int:
        return len(self.latitude)

    @property
    def csr(self) -> CsrGraphStructure:
        return CsrGraphStructure(self.node_count, row_starts(self.edge_from, self.node_count).astype(SEARCH_INDEX_DTYPE), self.edge_to)

    def leaving(self, node: int) -> Entries:
        return Entries.of(np.flatnonzero(self.edge_from == node))

    def arriving(self, node: int) -> Entries:
        return Entries.of(np.flatnonzero(self.edge_to == node))


def random_world(seed: int) -> RandomWorld:
    rng = np.random.default_rng(seed)
    nodes = [(row, col) for row in range(_SIDE) for col in range(_SIDE)]
    at = np.array(nodes, dtype=float) + rng.uniform(-0.3, 0.3, (len(nodes), 2))
    latitude = 35.0 + at[:, 0] * 0.1 / KM_PER_DEGREE_LATITUDE
    longitude = 139.0 + at[:, 1] * 0.1 / km_per_degree_longitude(35.0)
    pairs = []
    for row, col in nodes:
        for ahead in ((row, col + 1), (row + 1, col)):
            if max(ahead) < _SIDE and rng.random() > 0.15:
                a, b = row * _SIDE + col, ahead[0] * _SIDE + ahead[1]
                kind = rng.random()
                pairs += [(a, b), (b, a)] if kind > 0.15 else [(a, b)] if kind > 0.07 else [(b, a)]
    edge_from, edge_to = np.array(sorted(pairs), dtype=np.int32).T
    index = {pair: i for i, pair in enumerate(zip(edge_from.tolist(), edge_to.tolist()))}
    reverse = np.array([index.get((b, a), -1) for a, b in zip(edge_from.tolist(), edge_to.tolist())], dtype=np.int64)
    straight = np.hypot(*(at[edge_from] - at[edge_to]).T) * 100.0
    # 向きの違う同じ道は、同じ長さで違う費用。
    low, high = np.minimum(edge_from, edge_to), np.maximum(edge_from, edge_to)
    longer = rng.uniform(1.0, 1.4, (len(nodes), len(nodes)))[low, high]
    length = straight * longer
    cost = (length * rng.uniform(0.6, 2.0, len(length))).astype(np.float32)
    indptr, target, turn = [0], [], []
    for edge, head in enumerate(edge_to.tolist()):
        for nxt in np.flatnonzero(edge_from == head).tolist():
            target.append(nxt)
            turn.append(np.inf if rng.random() < 0.05 else 40.0 if nxt == reverse[edge] else rng.choice([0.0, 5.0, 20.0]))
        indptr.append(len(target))
    turns = Transitions.of(np.array(indptr), np.array(target, dtype=np.int32), np.array(turn))
    slim = turns.without_returning(edge_from, edge_to, reverse, np.ones(len(nodes), dtype=bool))
    return RandomWorld(latitude, longitude, edge_from, edge_to, reverse, length, cost, turns, slim)


def turn_cost(transitions: Transitions, state: int, then: int) -> float:
    for entry in range(transitions.indptr[state], transitions.indptr[state + 1]):
        if transitions.target[entry] == then:
            return float(transitions.cost[entry])
    return np.inf


def plain_costs(transitions: Transitions, cost: np.ndarray, entries: Entries) -> np.ndarray:
    """`entries`から各区間を走り終えるまでの最小の費用（届かなければ無限大）。打ち切りも下界も使わない。"""
    best = np.full(len(cost), np.inf)
    queue = [(float(extra) + float(cost[state]), int(state)) for state, extra in zip(entries.states, entries.cost)]
    heapq.heapify(queue)
    while queue:
        spent, state = heapq.heappop(queue)
        if spent >= best[state]:
            continue
        best[state] = spent
        for entry in range(transitions.indptr[state], transitions.indptr[state + 1]):
            nxt = int(transitions.target[entry])
            total = spent + float(transitions.cost[entry]) + float(cost[nxt])
            if total < best[nxt]:
                heapq.heappush(queue, (total, nxt))
    return best


def path_cost(transitions: Transitions, cost: np.ndarray, path: np.ndarray) -> float:
    """経路を走り終える費用（走り出しへ入る分を除く）。通れない曲がりがあれば無限大。"""
    return float(cost[path].sum()) + sum(turn_cost(transitions, a, b) for a, b in zip(path[:-1].tolist(), path[1:].tolist()))


def table_and_links(world: RandomWorld, points: np.ndarray, usable: np.ndarray, inbound_cost: np.ndarray, link_max_m: float) -> tuple[ShortcutTable, PointLinks]:
    """`usable`の区間だけを使う近道の表と、`points`（Nodeの番号）を結ぶ道。区間までの費用は、届く所を全部持つ。"""
    place = plane_m(world.latitude, world.longitude, LatLonPoint(35.0, 139.0))
    network = cast(RoadNetwork, SimpleNamespace(**shortcut_columns(world.edge_from, world.edge_to, *place)))
    table = ShortcutTable.of(network, np.arange(len(world.cost)), usable, world.slim, world.cost, inbound_cost)
    links = links_between(table, world.slim, points, world.csr, world.edge_from, world.length_m, world.cost, inbound_cost, place,
                          (to_coordinate_units(world.longitude), to_coordinate_units(world.latitude)), link_max_m, 1e9)
    return table, links

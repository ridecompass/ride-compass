"""`app/domain/route_halves.py`——途中の点を結ぶ道を並べた経路が、目標の長さ・遠回り・取り出す順の約束を守る。

ここで見ないもの:
- 結ぶ道が一番軽いか → `test_shortcut_table.py`
- 取り出した経路を候補として採るか → `test_route_generation_behavior.py`
"""
import dataclasses
import itertools

import numpy as np
import pytest
from hypothesis import assume, example, given
from hypothesis import strategies as st

from app.domain.route_halves import Half, LinkCells, LoopQueue, grown_half, joined_halves, link_cells, link_network, onward_links
from app.domain.route_rules import DetourCheck, LegWeights, Piece, RouteRules
from app.domain.route_search import LengthBand
from app.domain.routing import PathSearch
from app.domain.shortcut_table import PointLinks
from tests.random_road_world import RandomWorld, path_cost, random_world, table_and_links

SEEDS = st.integers(0, 2**32 - 1)
#: 格子の真ん中の点。
HOME = 24
TARGET_M, SHORTEST_M, LONGEST_M = 1600.0, 1360.0, 1840.0
_NO_CHECK = 1e9


def _links(seed: int, inbound_ratio: float) -> tuple[RandomWorld, np.ndarray, PointLinks]:
    """道路網・着くレグの費用と、出発の点（0番）を含む25の点を結ぶ道。"""
    world, rng = random_world(seed), np.random.default_rng(seed)
    inbound = (world.cost * rng.uniform(1.0, inbound_ratio, len(world.cost))).astype(np.float32)
    others = rng.choice(np.delete(np.arange(world.node_count), HOME), 24, replace=False)
    return world, inbound, table_and_links(world, np.concatenate([[HOME], np.sort(others)]), np.ones(len(world.cost), dtype=bool), inbound, 300.0)[1]


def _half(world: RandomWorld, inbound: np.ndarray, links: PointLinks, window_m: float, limit: float, *, front: bool) -> Half:
    ends = links.start_point if front else links.end_point
    return grown_half(link_network(links, world.slim, world.cost, inbound, world.length_m, window_m, limit), onward_links(links, world.slim, 0),
                      np.where(ends == 0, 0.0, np.inf), TARGET_M, LONGEST_M, front=front)


def _edges(links: PointLinks, chain: np.ndarray) -> np.ndarray:
    return np.concatenate([links.edges[links.offsets[link]:links.offsets[link + 1]] for link in chain])


def _check(world: RandomWorld, path: np.ndarray, rules: RouteRules) -> DetourCheck:
    return DetourCheck(
        PathSearch(world.latitude, world.longitude, world.edge_to), {0: LegWeights(world.cost, world.slim, 0.5)}, world.turns, world.edge_from,
        world.edge_to, world.length_m, path, np.zeros(len(path), dtype=np.int64), (Piece(0, len(path), lightest=False),), 0,
        world.leaving(int(world.edge_from[path[0]])), rules)


def _queue(world: RandomWorld, inbound: np.ndarray, links: PointLinks, rules: RouteRules) -> LoopQueue:
    # 区間を1つの升目とみなす。向きの違う同じ道は同じ升目。
    road = np.unique(np.sort(np.stack([world.edge_from, world.edge_to], axis=1), axis=1), axis=0, return_inverse=True)[1]
    cells = LinkCells(links.offsets, road[links.edges], 50.0)
    return LoopQueue(links, world.slim, (world.cost, inbound), world.length_m, np.where(world.edge_from == HOME, 0.0, np.inf), 0, cells,
                     LengthBand(TARGET_M, TARGET_M - SHORTEST_M), 0.0, rules, 8, world.edge_from, world.edge_to, new_ground=False)


@given(seed=SEEDS, window_m=st.floats(150.0, 600.0), front=st.booleans())
@example(seed=4111, window_m=537.0, front=True)
def test_only_detours_are_dropped_while_a_half_grows(seed, window_m, front):
    """確かめずに延ばしたときの一番軽い並びが、確かめると別の並びに替わるのは、元の並びが遠回りのときだけ。"""
    world, inbound, links = _links(seed, 1.0)
    unchecked = _half(world, inbound, links, window_m, _NO_CHECK, front=front)
    checked = _half(world, inbound, links, window_m, 0.15, front=front)
    rules = RouteRules(detour_window_m=window_m, detour_max_ratio=0.15, same_place_m=1.0, retrace_max_m=0.0, max_overlap_ratio=1.0, join_m=1.0)
    dropped = np.flatnonzero(checked.cost > unchecked.cost + 0.01)
    for seat in np.random.default_rng(seed).permutation(dropped)[:12].tolist():
        chain = []
        while seat >= 0:
            chain.append(seat % len(links.start_point))
            seat = int(unchecked.previous[seat])
        path = _edges(links, np.array(chain[::-1] if front else chain))
        check = _check(world, path, dataclasses.replace(rules, detour_max_ratio=0.15 - 1e-4))

        assert check.find_detour(check.everywhere, None) is not None


@given(seed=SEEDS)
@example(seed=5831196)
def test_the_loops_come_out_from_the_lightest(seed):
    """鍵はいつも経路の実際の重さで、遠回りの席を入れ直すまでは軽い順に出る。"""
    world, inbound, links = _links(seed, 1.4)
    rng = np.random.default_rng(seed)
    rules = RouteRules(detour_window_m=240.0, detour_max_ratio=0.5, same_place_m=40.0, retrace_max_m=0.15 * TARGET_M, max_overlap_ratio=0.5, join_m=1.0)
    queue = _queue(world, inbound, links, rules)
    lightest, refilled = 0.0, False
    for candidate in itertools.islice(iter(queue.next, None), 10):
        path, joint = candidate.edges, candidate.joint_edge
        length_m = float(world.length_m[path].sum())
        legs_cost = np.where(np.arange(len(path)) < joint, world.cost[path], inbound[path]).sum()
        cost = float(legs_cost) + path_cost(world.slim, np.zeros(len(world.cost)), path)
        assert world.edge_from[path[0]] == world.edge_to[path[-1]] == HOME
        assert SHORTEST_M - 0.1 <= length_m <= LONGEST_M + 0.1
        assert candidate.key == pytest.approx(cost / length_m, rel=1e-3)
        assert refilled or candidate.key >= lightest * (1 - 1e-3)
        lightest = max(lightest, candidate.key)
        if rng.random() < 0.4:
            queue.keep(candidate)
            continue
        queue.drop(candidate)
        # 道`first`の途中から道`last`の途中までが遠回りだったとする。
        first, last = np.sort(rng.integers(0, len(candidate.links), 2)).tolist()
        heads = np.concatenate([[0], np.cumsum(np.diff(links.offsets)[candidate.links])])
        queue.reject(candidate, int(heads[first]) + 1, int(heads[last + 1]) - 1, None)
        refilled = True
    assume(lightest > 0)


@given(seed=SEEDS)
def test_every_partner_of_a_front_half_comes_out(seed):
    """一番軽い相手と組んだ経路が決まりに合わなくても、次の相手と組んだ経路が候補になる。"""
    world, inbound, links = _links(seed, 1.0)
    rules = RouteRules(detour_window_m=240.0, detour_max_ratio=_NO_CHECK, same_place_m=40.0, retrace_max_m=np.inf, max_overlap_ratio=1.0, join_m=1.0)
    queue, found = _queue(world, inbound, links, rules), 0
    front, back = (_half(world, inbound, links, rules.detour_window_m, _NO_CHECK, front=front) for front in (True, False))
    while queue.next() is not None:
        found += 1

    assert found == len(joined_halves(front, back, 0.0, SHORTEST_M, LONGEST_M).key)


@pytest.mark.parametrize(("climb_m", "same"), [(0.0, True), (30.0, False)])
def test_roads_stacked_at_different_heights_are_different_places(climb_m, same):
    """つづら折りや立体交差で真上を通る道は、来た道を戻っているのではない。"""
    links = _links(0, 1.0)[2]._replace(offsets=np.array([0, 1, 2]), edges=np.array([5, 9], dtype=np.int32))
    x, elevations_m = np.array([0.0, 400.0, 400.0, 0.0]), np.array([5.0, 5.0, 5.0 + climb_m, 5.0 + climb_m])
    cells = link_cells(links, np.array([5, 9]), x, np.zeros(4), elevations_m, np.array([2, 2]), 40.0)
    lower, upper = (set(cells.cell[cells.start[link]:cells.start[link + 1]].tolist()) for link in range(2))

    assert (lower == upper) if same else not lower & upper


@given(seed=SEEDS)
def test_a_detour_with_a_known_bypass_never_comes_out_again(seed):
    world, inbound, links = _links(seed, 1.0)
    rules = RouteRules(detour_window_m=240.0, detour_max_ratio=0.15, same_place_m=40.0, retrace_max_m=TARGET_M, max_overlap_ratio=1.0, join_m=1.0)
    queue, known = _queue(world, inbound, links, rules), []
    # 列は、区間へ曲がって入る費用も区間の費用に入れるので、その分だけ遠回りとみなす割合が高い。
    turning = world.turns.cost[np.isfinite(world.turns.cost)].max() / (rules.detour_window_m * (world.cost / world.length_m).min())
    surely = dataclasses.replace(rules, detour_max_ratio=rules.detour_max_ratio * (1 + float(turning)) + 1e-3)
    for candidate in itertools.islice(iter(queue.next, None), 30):
        path = candidate.edges
        assert not any(np.array_equal(path[at:at + len(detour)], detour) for detour in known for at in range(len(path)))
        check = _check(world, path, surely)
        found = check.find_detour(check.everywhere, None)
        if found is None:
            queue.drop(candidate)
            continue
        bypass = check.bypass(*found)
        queue.reject(candidate, *found, bypass)
        if bypass is not None:
            # 手前と先の区間まで同じなら、曲がる費用も同じ。
            known.append(path[found[0] - 1:found[1] + 1])
    assume(known)

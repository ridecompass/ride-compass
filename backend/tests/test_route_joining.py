"""`app/domain/route_joining.py`——出発地からの木と終点への木を、途中の点でつなぐ。

乱数の道路網で、残す点を決まりの文どおりに1つずつ調べた答えと比べる。

ここで見ないもの:
- 木そのもの → `test_routing.py`
"""
import numpy as np
import pytest
from hypothesis import given
from hypothesis import strategies as st

from app.domain.route_joining import join_at_nodes, joined_path
from app.domain.routing import SearchTree, build_tree
from tests.random_road_world import RandomWorld, path_cost, random_world


def _trees(world: RandomWorld, end: int) -> tuple[SearchTree, SearchTree]:
    before = build_tree(world.slim, world.cost, world.length_m, world.leaving(0), world.edge_to, world.node_count)
    after = build_tree(world.slim.reversed, world.cost, world.length_m, world.arriving(end), world.edge_from, world.node_count)
    return before, after


def _onward(after: SearchTree, node: int) -> list[int]:
    """`node`から終点までの一番軽い道。"""
    return after.path_to(int(after.node_best_state[node]))[::-1].tolist()


@given(seed=st.integers(0, 2**32 - 1), join_m=st.floats(1.0, 400.0))
def test_kept_nodes_are_those_the_cheapest_roads_around_them_pass_without_aiming_for_them(seed, join_m):
    """残るのは、点の手前`join_m`の所からの一番軽い道も、先`join_m`の所までの一番軽い道も、点を通る点。"""
    world = random_world(seed)
    end = world.node_count // 2
    before, after = _trees(world, end)
    expected: dict[tuple[int, ...], float] = {}
    for node in range(world.node_count):
        if node == end or before.node_best_state[node] < 0 or after.node_best_state[node] < 0:
            continue
        head, tail = before.path_to(int(before.node_best_state[node])).tolist(), _onward(after, node)
        cost = path_cost(world.slim, world.cost, np.array(head + tail))
        head_m, tail_m = np.cumsum(world.length_m[head[::-1]]), np.cumsum(world.length_m[tail])
        if not np.isfinite(cost) or head_m[-1] < join_m or tail_m[-1] < join_m:
            continue
        start = world.edge_from[head[::-1][int(np.searchsorted(head_m, join_m))]]
        natural = tail[0] in _onward(after, start)
        stop = world.edge_to[tail[int(np.searchsorted(tail_m, join_m))]]
        natural = natural and head[-1] in before.path_to(int(before.node_best_state[stop])).tolist()
        if natural:
            expected[tuple(head + tail)] = cost

    nodes, cost = join_at_nodes(
        np.delete(np.arange(world.node_count), end), world.slim, world.edge_from, world.edge_to, world.length_m, join_m, before, after)

    paths = [joined_path(node, before, after) for node in nodes.tolist()]
    assert {tuple(path.tolist()): total for (path, _), total in zip(paths, cost.tolist(), strict=True)} == pytest.approx(expected)
    for node, (path, joint) in zip(nodes.tolist(), paths, strict=True):
        assert world.edge_to[path[joint - 1]] == node

"""`app/domain/shortcut_table.py`——近道の表から引く費用と道が、表を使わない素朴な探し方の答えと同じになる。

ここで見ないもの:
- 近道の形 → `test_shortcut_shape.py`
"""
import numpy as np
import pytest
from hypothesis import given
from hypothesis import strategies as st

from app.domain.geo import LatLonPoint, plane_m
from app.domain.shortcut_table import REACH_BLOCK_SHIFT, LightestCosts, PointReach
from tests.random_road_world import RandomWorld, path_cost, plain_costs, random_world, table_and_links, turn_cost

SEEDS = st.integers(0, 2**32 - 1)
#: 単精度の足し算の順の違いで生まれる費用の差。
SAME_COST = 0.05


def _world(seed: int) -> tuple[RandomWorld, np.random.Generator, np.ndarray, np.ndarray]:
    """道路網と、使える区間と、着くレグの費用。"""
    world, rng = random_world(seed), np.random.default_rng(seed)
    return world, rng, rng.random(len(world.cost)) > 0.05, (world.cost * rng.uniform(0.7, 1.4, len(world.cost))).astype(np.float32)


def _reached(reach: PointReach, point: int) -> np.ndarray:
    """`point`から区間ごとの、表の費用（無ければ無限大）。"""
    row = np.where(reach.order >= 0, reach.block[point, reach.order >> REACH_BLOCK_SHIFT], -1)
    return np.where(row >= 0, reach.cost[0][row, reach.order & ((1 << REACH_BLOCK_SHIFT) - 1)], np.inf)


@given(seed=SEEDS)
def test_the_points_are_linked_by_the_lightest_paths(seed):
    """区間までの費用・点の組の費用は一番軽い道のもので、結ぶ道は、間にほかの点を通らない一番軽い道。"""
    world, rng, usable, inbound = _world(seed)
    points = np.sort(rng.choice(world.node_count, 12, replace=False))
    x, y = plane_m(world.latitude, world.longitude, LatLonPoint(35.0, 139.0))

    _, links = table_and_links(world, points, usable, inbound, 300.0)

    truth = [plain_costs(world.slim, np.where(usable, world.cost, np.inf), world.leaving(int(point))) for point in points]
    for i, costs in enumerate(truth):
        np.testing.assert_allclose(_reached(links.reach, i), costs, atol=SAME_COST)
    apart_m = np.hypot(*(np.subtract.outer(values[points], values[points]) for values in (x, y)))
    near = np.argwhere((apart_m <= 300.0) & (apart_m > 0)).tolist()
    assert near
    for i, j in near:
        assert links.pairs.cost[0, i, j] == pytest.approx(truth[i][world.edge_to == points[j]].min(initial=np.inf), abs=SAME_COST)
    for k in range(len(links.start_point)):
        path = links.edges[links.offsets[k]:links.offsets[k + 1]]
        assert world.edge_from[path[0]] == points[links.start_point[k]] and world.edge_to[path[-1]] == points[links.end_point[k]]
        assert path_cost(world.slim, world.cost, path) == pytest.approx(truth[links.start_point[k]][path[-1]], abs=SAME_COST)
        assert not np.isin(world.edge_to[path[:-1]], points).any()


@given(seed=SEEDS, inbound=st.booleans(), onward=st.booleans())
def test_the_lightest_cost_between_two_places_needs_no_search(seed, inbound, onward):
    world, rng, usable, inbound_cost = _world(seed)
    table, _ = table_and_links(world, np.array([0, 1]), usable, inbound_cost, 300.0)
    lightest, cost = LightestCosts(table, world.csr), inbound_cost if inbound else world.cost
    # 作業の場所を使い回すので、続けて引いても前の答えが残らないことも見る。
    for start, goal, then in rng.integers(0, [world.node_count, world.node_count, len(cost)], (8, 3)).tolist():
        entries = world.leaving(start)
        whole = plain_costs(world.slim, np.where(usable, cost, np.inf), entries)
        truth = min((whole[edge] + (turn_cost(world.slim, edge, then) if onward else 0.0)
                     for edge in np.flatnonzero(world.edge_to == goal).tolist()), default=np.inf)

        found = lightest.to(entries, goal, (world.slim, then) if onward else None, edge_cost=cost, inbound=inbound)

        assert found == pytest.approx(truth, abs=SAME_COST)

"""近道の表の形（`domain/shortcut_shape.py`）が、どの道路網でも、どの2区間の間の一番軽い道も表せる。"""

import numpy as np
from hypothesis import given
from hypothesis import strategies as st

from app.domain.shortcut_shape import shortcut_columns
from tests.search_graph_world import road_keys

_NODES = 9


def _lightest(count: int, links: dict[tuple[int, int], float]) -> np.ndarray:
    """区間の組ごとの、一番軽い道の費用（つながらなければ無限大）。"""
    cost = np.full((count, count), np.inf)
    np.fill_diagonal(cost, 0.0)
    for (a, b), value in links.items():
        cost[a, b] = min(cost[a, b], value)
    for middle in range(count):
        cost = np.minimum(cost, cost[:, [middle]] + cost[[middle], :])
    return cost


@given(
    roads=st.lists(st.tuples(st.integers(0, _NODES - 1), st.integers(0, _NODES - 1)), min_size=1, max_size=28),
    places=st.lists(st.tuples(st.integers(-50, 50), st.integers(-50, 50)), min_size=_NODES, max_size=_NODES),
    seed=st.integers(0, 2**16),
)
def test_every_lightest_path_climbs_and_then_descends_the_shortcuts(roads, places, seed):
    """近道ごとの費用を、近道が挟む低い順位の区間だけを通る一番軽い道の費用にすると、上ってから下る近道の列の一番軽い費用が、同じ道を
    すぐ戻らない道の一番軽い費用と等しい。離れた道・行き止まり・同じ2点を結ぶ並行の道・輪も、同じ約束に入る。"""
    tail, head = np.array(roads, dtype=np.int64).T
    x, y = np.array(places, dtype=np.float64).T
    keys = road_keys(tail, head)
    columns = shortcut_columns(tail, head, keys, x, y)
    order = columns["shortcut_order"]
    assert sorted(order) == list(range(len(roads)))
    row = {int(order[k]): k for k in range(len(roads))}
    count = len(row)
    random = np.random.default_rng(seed)
    links = {(a, b): float(random.integers(1, 20)) for a in range(count) for b in range(count)
             if a != b and head[row[a]] == tail[row[b]] and keys[row[a]] != keys[row[b]]}
    truth = _lightest(count, links)

    rising, falling = {}, {}
    for low in range(count):
        for start, high_of, into in (("shortcut_up_start", "shortcut_up_to", rising), ("shortcut_down_start", "shortcut_down_from", falling)):
            highs = columns[high_of][columns[start][low]:columns[start][low + 1]].tolist()
            assert highs == sorted(set(highs))
            # どの近道の行き先も、親をたどった先にある。
            above = int(columns["shortcut_parent"][low])
            ancestors = set()
            while above >= 0:
                ancestors.add(above)
                above = int(columns["shortcut_parent"][above])
            assert set(highs) <= ancestors
            for high in highs:
                ends = (low, high) if into is rising else (high, low)
                under = {pair: value for pair, value in links.items() if all(end < low or end in ends for end in pair)}
                into[ends] = _lightest(count, under)[ends]

    up, down = _lightest(count, rising), _lightest(count, falling)
    np.testing.assert_array_equal((up[:, :, None] + down[None, :, :]).min(axis=1), truth)

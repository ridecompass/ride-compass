"""`app/domain/routing.py`——計算済みの費用で道を探す層。

見るもの: 一対全の木・2点間の探索・途中の点から先の木の答えが、打ち切りも下界も作業の場所の使い回しも無い素朴な探し方
（`tests/random_road_world.py`）と同じこと、優先度キュー。

ここで見ないもの:
- 費用の中身（勾配・路面・風がどう秒へ化けるか） → `test_leg_costs.py`
- 探索用グラフ・曲がりの遷移の組み立て → `test_search_graph.py`・`test_turn_structure.py`
- 木どうしをつなぐ → `test_route_joining.py`
- 置いた点を寄せてよいノード → `test_connectivity.py`
- 探索のJITの焼き付け → `test_search_kernels.py`
"""
import numpy as np
import pytest
from hypothesis import given
from hypothesis import strategies as st

from app.domain import routing
from app.domain.routing import Entries, PathSearch, RelayTree, build_tree, shortest_lengths_to
from tests.random_road_world import path_cost, plain_costs, random_world, turn_cost

SEEDS = st.integers(0, 2**32 - 1)


@given(seed=SEEDS)
def test_trees_give_the_cheapest_cost_of_every_edge_and_a_path_of_that_cost(seed):
    world = random_world(seed)
    tree = build_tree(world.turns, world.cost, world.length_m, world.leaving(0), world.edge_to, world.node_count)
    plain = plain_costs(world.turns, world.cost, world.leaving(0))

    np.testing.assert_allclose(tree.state_cost, plain, rtol=1e-6)
    for node in range(world.node_count):
        arriving = plain[world.edge_to == node]
        assert tree.node_cost[node] == pytest.approx(arriving.min(initial=np.inf))
        if np.isfinite(tree.node_cost[node]):
            path = tree.path_to(int(tree.node_best_state[node]))
            assert world.edge_from[path[0]] == 0 and world.edge_to[path[-1]] == node
            assert path_cost(world.turns, world.cost, path) == pytest.approx(tree.node_cost[node])
            assert world.length_m[path].sum() == pytest.approx(tree.node_length_m[node])


@given(seed=SEEDS)
def test_a_tree_grown_backwards_gives_the_cheapest_cost_from_every_edge_to_the_end(seed):
    world = random_world(seed)
    end = world.node_count - 1
    tree = build_tree(world.turns.reversed, world.cost, world.length_m, world.arriving(end), world.edge_from, world.node_count)

    for state in range(0, len(world.cost), 7):
        plain = plain_costs(world.turns, world.cost, Entries.of(np.array([state])))
        assert tree.state_cost[state] == pytest.approx(plain[world.edge_to == end].min(initial=np.inf))


@given(seed=SEEDS, limit_m=st.floats(100.0, 1500.0))
def test_a_tree_stopped_by_length_keeps_the_values_of_the_whole_tree(seed, limit_m):
    """長さの上限で止めた木は、使う範囲（木の道のり＋そこから終点までが上限以内）の区間の値が、最後まで広げた木と同じ。範囲の外の
    届いていない区間は、`settled_cost`を下回る費用では着けない。"""
    world = random_world(seed)
    home_m = shortest_lengths_to(world.edge_from, world.edge_to, world.length_m, np.ones(len(world.cost), dtype=bool),
                                 world.node_count, 0, np.inf)
    whole, stopped = (build_tree(world.turns, world.cost, world.length_m, world.leaving(0), world.edge_to, world.node_count, **limits)
                      for limits in ({}, {"beyond_m": home_m, "limit_m": limit_m}))

    held = np.isfinite(stopped.state_cost)
    np.testing.assert_array_equal(stopped.state_cost[held], whole.state_cost[held])
    np.testing.assert_array_equal(stopped.state_length_m[held], whole.state_length_m[held])
    assert held[whole.state_length_m + home_m[world.edge_to] <= limit_m].all()
    assert (whole.state_cost[~held] >= stopped.settled_cost).all()


@given(seed=SEEDS, cost_limit=st.floats(50.0, 1500.0))
def test_a_tree_stopped_by_cost_holds_exactly_the_edges_within_it(seed, cost_limit):
    world = random_world(seed)
    tree = build_tree(world.turns, world.cost, world.length_m, world.leaving(0), world.edge_to, world.node_count, cost_limit=cost_limit)
    plain = plain_costs(world.turns, world.cost, world.leaving(0))

    np.testing.assert_allclose(tree.state_cost, np.where(plain <= cost_limit, plain, np.inf), rtol=1e-6)


@given(seed=SEEDS)
def test_the_shortest_lengths_ignore_turns_and_the_roads_that_cannot_be_ridden(seed):
    world = random_world(seed)
    passable = np.random.default_rng(seed).random(len(world.cost)) > 0.2
    free = world.turns.of(world.turns.indptr, world.turns.target, np.zeros(len(world.turns.target)))
    lengths = np.where(passable, world.length_m, np.inf)
    got = shortest_lengths_to(world.edge_from, world.edge_to, world.length_m, passable, world.node_count, 0, np.inf)

    for node in range(1, world.node_count, 5):
        plain = plain_costs(free, lengths, world.leaving(node))[world.edge_to == 0].min(initial=np.inf)
        assert got[node] == pytest.approx(plain, rel=1e-6)


# --- 2点間の探索 ---


@given(seed=SEEDS)
def test_searches_between_two_points_return_a_cheapest_path_however_often_the_workspace_is_reused(seed):
    """直線距離と木の下界・費用の上限を渡しても、答えは素朴な探し方と同じ。着いたあとに走る区間を渡すと、そこへ曲がれない着き方・
    曲がりの重い着き方を避ける（`onward`）。1つの作業の場所で続けて探しても、前の探索の値が残らない。"""
    world = random_world(seed)
    rng = np.random.default_rng(seed)
    search = PathSearch(world.latitude, world.longitude, world.edge_to)
    for _ in range(8):
        start, goal, onward = int(rng.integers(world.node_count)), int(rng.integers(1, world.node_count)), None
        entries = world.leaving(start)
        plain = plain_costs(world.slim, world.cost, entries)
        totals = np.where(world.edge_to == goal, plain, np.inf)
        after = np.flatnonzero(world.edge_from == goal)
        if len(after) and rng.random() < 0.6:
            onward = int(rng.choice(after))
            totals += [turn_cost(world.slim, state, onward) if world.edge_to[state] == goal else 0.0 for state in range(len(plain))]
        cheapest = totals.min(initial=np.inf)
        to_goal = build_tree(world.slim.reversed, world.cost, world.length_m, world.arriving(goal), world.edge_from, world.node_count)
        cost_limit = float(rng.choice([np.inf, cheapest + 1e-3, cheapest - 1.0]))

        found = search.shortest(
            world.slim, world.cost, entries, goal, 0.5, cost_limit=cost_limit,
            bound=(to_goal.state_cost - world.cost, 0.0) if rng.random() < 0.5 and np.isfinite(to_goal.state_cost).all() else None,
            onward=None if onward is None else (world.slim, onward))

        if not np.isfinite(cheapest) or cheapest > cost_limit:
            assert found is None
            continue
        path, spent = found
        assert spent == pytest.approx(cheapest)
        assert world.edge_from[path[0]] == start and world.edge_to[path[-1]] == goal
        assert path_cost(world.slim, world.cost, path if onward is None else np.append(path, onward)) == pytest.approx(
            cheapest + (0.0 if onward is None else float(world.cost[onward])))


# --- 途中の点から先の木 ---


@given(seed=SEEDS, join_m=st.floats(1.0, 400.0))
def test_a_tree_from_a_relay_marks_the_roads_that_pass_the_relay_naturally(seed, join_m):
    """使えるのは、途中の点から`join_m`の所まで（区間の途中なら区間の終わりまで）、手前の木でも途中の点を通る道が一番軽いもの。使える道の
    費用は素朴な探し方と同じ。1つの作業の場所で続けて広げても、前の木の値が残らない。"""
    world = random_world(seed)
    tree = build_tree(world.slim, world.cost, world.length_m, world.leaving(0), world.edge_to, world.node_count)
    relay_tree = RelayTree(world.edge_to, world.node_count)
    home_m = np.zeros(len(world.cost))
    for relay in np.flatnonzero(tree.node_best_state >= 0)[1::9].tolist():
        last = int(tree.node_best_state[relay])
        entries = Entries.of(*world.slim.leaving(last))
        relay_tree.grow(world.slim, entries, world.cost, world.length_m, tree, last, home_m, np.inf, join_m)
        plain = plain_costs(world.slim, world.cost, entries)

        whole = build_tree(world.slim, world.cost, world.length_m, entries, world.edge_to, world.node_count)
        paths = {state: whole.path_to(state) for state in np.flatnonzero(np.isfinite(plain)).tolist()}
        reached = {state: np.cumsum(world.length_m[path]) for state, path in paths.items()}
        beyond = [state for state in paths if reached[state][-1] >= join_m]
        joins = {state: world.edge_to[paths[state][int(np.searchsorted(reached[state], join_m))]] for state in beyond}
        natural = [state for state in beyond if last in tree.path_to(int(tree.node_best_state[joins[state]]))]

        assert [state for state in beyond if relay_tree.usable[state] == 1] == natural
        assert relay_tree.state_cost[natural] == pytest.approx(plain[natural])


# --- 優先度キューの伸長 ---


@pytest.mark.parametrize("carries_g", [True, False])
def test_heap_returns_every_entry_in_key_order_across_growth(carries_g):
    """容量1から何度も伸ばしても、積んだエントリを1件も欠かさずキーの昇順で返す。

    `g`の列を持つヒープは積んだ`g`をそのまま、持たないヒープはキーを`g`として返す。
    `g`の列を持つヒープは、伸ばした後も全列が要素数以上の長さを持つ（JITは配列の境界を
    検査しないため、1列だけ伸ばし忘れても出力からは見えないことがある）。
    """
    keys = np.random.default_rng(0).permutation(50).astype(float)
    heap = routing.empty_heap(1, carries_g)
    size = 0
    for state, key in enumerate(keys):
        if carries_g:
            heap, size = routing.heap_push(heap, size, key, state, key * 10.0 + 0.5)
        else:
            heap, size = routing.heap_push(heap, size, key, state)
    columns = heap[:3] if carries_g else heap[:2]
    assert all(column.shape[0] >= size for column in columns)
    popped = []
    while size > 0:
        g, state, size = routing.heap_pop(heap, size)
        popped.append((keys[state], g))
    assert [key for key, _ in popped] == sorted(keys)
    assert [g for _, g in popped] == [key * 10.0 + 0.5 if carries_g else key for key, _ in popped]

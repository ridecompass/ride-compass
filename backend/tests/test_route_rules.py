"""`app/domain/route_rules.py`——候補として出してよい道の決まり（遠回り・往復・重なり）。

遠回りは、乱数の道路網で、経路のどの区間についても一番軽い道を探す素朴な判定と比べる。早めに落とす`FirstRelayCheck`は、落とした道が
本当に遠回りであることを、同じ素朴な判定で見る。同じ所を走る長さは、全部の点どうしを比べる素朴な数えと比べる。

ここで見ないもの:
- 決まりを読んで候補を採る順 → `test_route_generation_behavior.py`
"""
import math
from itertools import pairwise

import numpy as np
import pytest
from hypothesis import given
from hypothesis import strategies as st

from app.domain.geo import KM_PER_DEGREE_LATITUDE, LatLonPoint, km_per_degree_longitude
from app.domain.route_joining import FirstRelayCheck
from app.domain.route_rules import DetourCheck, LegWeights, Piece, RoadUse, RouteRules
from app.domain.routing import Entries, PathSearch, RelayTree, Transitions, build_tree
from tests.random_road_world import RandomWorld, path_cost, plain_costs, random_world, turn_cost

SEEDS = st.integers(0, 2**32 - 1)
ORIGIN = LatLonPoint(35.76, 139.74)


def _rules(window_m: float) -> RouteRules:
    return RouteRules(detour_window_m=window_m, detour_max_ratio=0.15, same_place_m=1.0, retrace_max_m=0.0, max_overlap_ratio=1.0, join_m=1.0)


def _entries_after(world: RandomWorld, path: list[int], start: int, transitions: Transitions) -> Entries:
    return world.leaving(int(world.edge_from[path[0]])) if start == 0 else Entries.of(*transitions.leaving(path[start - 1]))


def _saving(world: RandomWorld, path: list[int], pieces: tuple[Piece, ...], start: int, stop: int) -> float:
    """区間`start`〜`stop`を、置いた点を通ったまま一番軽い道に替えて減る費用。"""
    saved = 0.0
    for piece in pieces:
        a, b = max(start, piece.start), min(stop, piece.stop)
        if piece.lightest or a >= b:
            continue
        after = world.slim if b < piece.stop else world.turns
        old = float(world.cost[path[a:b]].sum()) + sum(turn_cost(world.turns, path[i - 1], path[i])
                                                       for i in range(max(a, 1), min(b + 1, len(path))))
        plain = plain_costs(world.slim, world.cost, _entries_after(world, path, a, world.turns if a == piece.start else world.slim))
        ends = np.flatnonzero(world.edge_to == world.edge_to[path[b - 1]])
        best = min((plain[s] + (turn_cost(after, s, path[b]) if b < len(path) else 0.0) for s in ends.tolist()), default=np.inf)
        if world.edge_from[path[a]] == world.edge_to[path[b - 1]]:  # 走らずに済む
            best = min(best, 0.0 if a == 0 or b == len(path)
                       else turn_cost(world.turns if a == piece.start else after, path[a - 1], path[b]))
        saved += max(old - best, 0.0)
    return saved


def _holds_detour(world: RandomWorld, path: list[int], pieces: tuple[Piece, ...], rules: RouteRules) -> bool:
    at = np.concatenate([[0.0], np.cumsum(world.length_m[path])])
    for start in range(len(path)):
        if start > 0 and at[start] > at[-1] - rules.detour_window_m:
            break
        stop = next((i for i in range(start, len(path)) if at[i] - at[start] >= rules.detour_window_m), len(path))
        if _saving(world, path, pieces, start, stop) >= rules.detour_max_ratio * path_cost(world.turns, world.cost, np.array(path[start:stop])):
            return True
    return False


def _wandering_path(world: RandomWorld, rng: np.random.Generator, hops: int) -> tuple[list[int], list[int]]:
    """いくつかの点を一番軽い道でつないだ経路と、つなぎ目の位置。"""
    path: list[int] = []
    joints: list[int] = []
    for _ in range(hops):
        entries = world.leaving(int(rng.integers(world.node_count))) if not path else Entries.of(*world.slim.leaving(path[-1]))
        tree = build_tree(world.slim, world.cost, world.length_m, entries, world.edge_to, world.node_count)
        reached = np.flatnonzero(tree.node_best_state >= 0)
        if len(reached) == 0:
            break
        path += tree.path_to(int(tree.node_best_state[rng.choice(reached)])).tolist()
        joints.append(len(path))
    return path, joints[:-1]


@given(seed=SEEDS, window_m=st.floats(100.0, 900.0), placed=st.sampled_from([None, "前", "後"]))
def test_a_detour_is_found_exactly_when_some_stretch_has_a_much_cheaper_way(seed, window_m, placed):
    """`placed`は、利用者が置いた点（1つ目のつなぎ目）が、道を選ぶ部分の前にあるか後にあるか。置いた点は通ったまま比べ、そこでは来た道へ
    戻ってもよい。前にあれば、そこまでは一番軽い道だと分かっている。"""
    world, rng, rules = random_world(seed), np.random.default_rng(seed), _rules(window_m)
    path, joints = _wandering_path(world, rng, 3)
    if len(joints) < 2:
        return
    pieces = ((Piece(0, len(path), False),) if placed is None
              else (Piece(0, joints[0], placed == "前"), Piece(joints[0], len(path), False)))
    chosen = 1 if placed == "前" else 0
    search = PathSearch(world.latitude, world.longitude, world.edge_to)

    check = DetourCheck(
        search, {0: LegWeights(world.cost, world.slim, 0.5)}, world.turns, world.edge_from, world.edge_to, world.length_m, np.array(path),
        np.zeros(len(path), dtype=np.int64), pieces, chosen, _entries_after(world, path, pieces[chosen].start, world.turns), rules)

    assert check.finds_detour(check.everywhere, joints) == _holds_detour(world, path, pieces, rules)


@given(seed=SEEDS, window_m=st.floats(150.0, 600.0))
def test_the_early_check_at_the_first_relay_drops_only_detours(seed, window_m):
    world, rules = random_world(seed), _rules(window_m)
    before = build_tree(world.slim, world.cost, world.length_m, world.leaving(0), world.edge_to, world.node_count)
    relay, check = RelayTree(world.edge_to, world.node_count), FirstRelayCheck(world.edge_to)
    for first in np.flatnonzero(before.node_best_state >= 0)[1::11].tolist():
        head = before.path_to(int(before.node_best_state[first]))
        entries = Entries.of(*world.slim.leaving(int(head[-1])))
        nodes = relay.grow(world.slim, entries, world.cost, world.length_m, before, int(head[-1]), np.zeros(len(world.cost)), np.inf, 1.0)
        states = relay.node_best_state[nodes]
        states = states[relay.usable[states] == 1]
        dropped = check.detours(
            states, head, np.concatenate([[0.0], np.cumsum(world.length_m[head])]), window_m, rules.detour_max_ratio, world.slim,
            entries, world.cost, before, relay)

        for state in states[dropped].tolist():
            path = [state]
            while relay.predecessor[path[-1]] >= 0:
                path.append(int(relay.predecessor[path[-1]]))
            whole = head.tolist() + path[::-1]
            assert _holds_detour(world, whole, (Piece(0, len(whole), False),), rules)


def _use(east_north_m: list[tuple[float, float]], rises: list[float]) -> RoadUse:
    """平面での位置（m）の列を、高さ`rises`で通る道の、40m以内を同じ所とみなす数え。"""
    east, north = np.array(east_north_m, dtype=float).T
    return RoadUse.of(ORIGIN.latitude + north / 1000 / KM_PER_DEGREE_LATITUDE,
                      ORIGIN.longitude + east / 1000 / km_per_degree_longitude(ORIGIN.latitude),
                      np.array(rises), ORIGIN, 40.0)


def _near(points: np.ndarray, others: np.ndarray) -> np.ndarray:
    """`points`のどの点が、`others`のどの点と同じ所か（全部の組）。"""
    apart_m = np.hypot(points[:, None, 0] - others[None, :, 0], points[:, None, 1] - others[None, :, 1])
    higher_m = np.abs(points[:, None, 2] - others[None, :, 2])
    return (apart_m <= 40.0) & ((higher_m < 10.0) | np.isnan(higher_m))


@given(seed=SEEDS, known=st.booleans())
def test_the_counts_agree_with_comparing_every_pair_of_points(seed, known):
    """点は道に沿って20mごと。120m（6点）以上手前の点だけを、戻った先とみなす。"""
    random = np.random.default_rng(seed)

    def wander() -> RoadUse:
        turns = random.integers(-1, 2, (60, 2)) * random.integers(20, 200, (60, 1))
        return _use([tuple(point) for point in np.cumsum(turns, axis=0)], list(random.uniform(0, 25, 60)) if known else [np.nan] * 60)

    use, other = wander(), wander()

    before = np.tril(np.ones((len(use.points),) * 2, dtype=bool), -6)
    assert use.repeated_m == pytest.approx(20.0 * (_near(use.points, use.points) & before).any(axis=1).sum())
    assert use.overlap_ratio(other) == pytest.approx(_near(use.points, other.points).any(axis=1).mean())


#: 1段350m・段の間30mのつづら折りを12段登る道。
SWITCHBACKS = [(350 * ((step + 1) // 2 % 2), 30 * (step // 2)) for step in range(24)]


@pytest.mark.parametrize("path, grade, repeated_m", [
    ([(0, 0), (3000, 0), (3000, 35), (0, 35)], 0.0, 3000),
    ([(0, 0), (3000, 0), (3000, 45), (0, 45)], 0.0, 0),
    # 隣の段との高さの差がまだ小さい、折り返しの近くだけを数える。
    (SWITCHBACKS, 0.06, 450),
    (SWITCHBACKS, 0.0, 3700),
], ids=["隣の道を戻る", "幅の外の道を戻る", "つづら折りを登る", "平らな蛇行"])
def test_a_road_right_beside_is_ridden_twice_unless_it_is_higher(path, grade, repeated_m):
    climbed_m = np.cumsum([0.0, *(math.dist(*ends) for ends in pairwise(path))])
    assert _use(path, list(climbed_m * grade)).repeated_m == pytest.approx(repeated_m, abs=150)

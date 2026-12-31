"""出てくるルートが、合意した要件（#2213の「要求とシステム要件」）を満たすこと。生成の入口から、頼み方ごとに見る。

見るもの: テストの名前の頭の番号の要件。頭に番号の無いテストは、続けて探す材料を、どんな時に使わないか。頼み方（周回・目的地と、距離の指定の有無）は、#2213の「どの頼み方で要るか」の表のとおり。

ここで見ないもの: 規制の道を走らないこと → `test_route_generation_behavior.py`。待ち時間（要件11）と、見つける本数（要件12）は、小さな街では分からない。
"""

import contextlib
import itertools
from dataclasses import replace

import numpy as np
import pytest

from app.domain.map_marks import RideBandMark
from app.domain.route import Coordinates, RouteCandidate
from app.domain.route_request import FixedPoints
from app.domain.no_route_reasons import OUT_OF_TIME_REASON, TOO_FAR_FOR_LENGTH_NOTICE
from app.domain.cost_preference import MAX_COST_STRENGTH, CostPreference
from app.domain.errors import SequelExpiredError
from app.services.generation_slots import SEARCH_CUT, SEARCH_SEQUEL, SearchCut, SearchLeft, SearchSequel
from tests.route_world import DEPARTURE, generator_for, lattice_ways, node_point, nodes_of, passes_in_order, road_network, town_coordinates, town_node, ways_of

COUNT = 8
MARGIN = 0.15
_WAYS = lattice_ways(25)
#: 1辺6kmの街。止まる所の多さが道ごとに違うので、軽い道と重い道がある。
TOWN = road_network(_WAYS, town_coordinates(6), stop_density_of=dict(zip(_WAYS, np.random.default_rng(1).uniform(0.0, 12.0, len(_WAYS)).tolist(), strict=True)))
START = (3, 3)

#: 頼み方: 経由地・目的地・目標距離（km）。
FORMS = {
    "周回・距離あり": ([], None, 10.0),
    "周回・距離と経由地あり": ([(4, 4)], None, 10.0),
    "周回・距離なし": ([(4, 4), (4, 2)], None, None),
    "目的地・距離あり": ([], (4, 5), 8.0),
    "目的地・距離と経由地あり": ([(4, 3)], (4, 5), 10.0),
    "目的地・距離なし": ([], (5, 5), None),
}
WITH_LENGTH = [name for name, (_, _, target_km) in FORMS.items() if target_km is not None]


def _at(place: tuple[float, float]) -> Coordinates:
    return node_point(TOWN, town_node(*place))


@pytest.fixture
def routes_of(road_network_root):
    async def generate(form: str, marks: tuple[RideBandMark, ...] = ()) -> list[RouteCandidate]:
        waypoints, destination, target_km = FORMS[form]
        generator = await generator_for(road_network_root, TOWN, map_marks=marks)
        points = FixedPoints(waypoints=[_at(place) for place in waypoints], destination=None if destination is None else _at(destination))
        generated = await generator.generate(_at(START), points, target_km, COUNT, DEPARTURE)
        # 途中で切り上げた時は、まだ1本しか見つかっていないことがある。
        assert len(generated.candidates) >= (2 if SEARCH_CUT.get(None) is None else 1) and generated.notices == []
        return generated.candidates

    return generate


@pytest.mark.parametrize("form", FORMS)
async def test_0_every_route_passes_the_placed_points_in_order_and_reaches_the_end(routes_of, form):
    waypoints, destination, _ = FORMS[form]
    for route in await routes_of(form):
        assert passes_in_order(route.node_ids, town_node(*START), [town_node(*place) for place in waypoints], town_node(*(destination or START)))


async def test_0_a_point_beside_the_one_before_does_not_drop_the_points_after_it(road_network_root):
    """出発地と同じ交差点に寄る経由地と、続けて同じ交差点に寄る2つの経由地。"""
    far = (START[0] + 0.5, START[1] + 0.75)
    found = await (await generator_for(road_network_root, TOWN)).generate(_at(START), FixedPoints(waypoints=[_at(START), _at(far), _at(far)], destination=None), 7.0, COUNT, DEPARTURE)
    assert found.candidates and all(town_node(*far) in nodes_of(route) for route in found.candidates)


@pytest.mark.parametrize("form", WITH_LENGTH)
async def test_1_every_route_is_within_the_margin_of_the_length(routes_of, form):
    target_km = FORMS[form][2]
    for route in await routes_of(form):
        assert abs(route.distance_km - target_km) <= target_km * MARGIN + 0.01


@pytest.mark.parametrize("form", FORMS)
async def test_2_no_route_is_heavy_except_the_best_of_a_purpose_without_a_length(routes_of, form):
    routes = await routes_of(form)
    most = min(route.order.seconds for route in routes) * (1 + MARGIN)
    for route in routes:
        best_without_length = form not in WITH_LENGTH and (route.is_fastest or route.is_least_burden or route.is_shortest)
        assert route.order.seconds <= most * 1.001 or best_without_length


@pytest.mark.parametrize("form", WITH_LENGTH)
async def test_3_no_route_goes_there_and_back(routes_of, form):
    """往復でないルートがいくらでも作れる街なので、往復は1本も出さない。重複距離に数えるのは、一度離れて（240m＝ほぼ1区画を走って）から戻った分だけ。"""
    for route in await routes_of(form):
        ways = ways_of(route)
        again = sum(way in ways[:max(index - 1, 0)] for index, way in enumerate(ways))
        assert len(ways) <= (1 + MARGIN) * (len(ways) - again)


@pytest.mark.parametrize("form", FORMS)
async def test_3_no_route_comes_back_to_a_crossing_between_placed_points(routes_of, form):
    """戻らない結び方がいくらでもある街なので、置いた点から次の置いた点までの間に、同じ交差点は1回しか通らない。経由地へ寄って戻るのは、必要な分。"""
    waypoints, _, _ = FORMS[form]
    for route in await routes_of(form):
        nodes = nodes_of(route)
        for place in [*(town_node(*place) for place in waypoints), nodes[-1]]:
            gap, nodes = nodes[:nodes.index(place, 1) + 1], nodes[nodes.index(place, 1):]
            assert len(gap) - len(set(gap)) == (gap[0] == gap[-1])


@pytest.mark.parametrize("form", FORMS)
async def test_4_routes_differ_and_come_in_the_order_of_lightness(routes_of, form):
    """同じ道を逆に走る周回は、目的別の一番でなければ出さない。"""
    routes = await routes_of(form)
    assert [route.order.seconds for route in routes] == sorted(route.order.seconds for route in routes)
    assert len({tuple(route.edge_ids) for route in routes}) == len(routes)
    for index, route in enumerate(routes):
        for other in routes[:index]:
            named = any((one.is_lightest, one.is_closest, one.is_fastest, one.is_least_burden, one.is_shortest) for one in (route, other))
            assert named or ways_of(route) != ways_of(other)[::-1]


@pytest.mark.parametrize("form", FORMS)
async def test_5_the_best_of_each_purpose_is_shown_with_its_mark(routes_of, form):
    target_km, routes = FORMS[form][2], await routes_of(form)

    def best(mark: str) -> RouteCandidate:
        [route] = [route for route in routes if getattr(route, mark)]
        return route

    assert best("is_lightest").order.seconds == min(route.order.seconds for route in routes)
    assert best("is_fastest").estimated_duration_seconds == min(route.estimated_duration_seconds for route in routes)
    assert best("is_least_burden").penalty.burden_seconds == min(route.penalty.burden_seconds for route in routes)
    if target_km is None:
        assert best("is_shortest").distance_km == min(route.distance_km for route in routes)
        assert not any(route.is_closest for route in routes)
    else:
        assert abs(best("is_closest").distance_km - target_km) == min(abs(route.distance_km - target_km) for route in routes)
        assert not any(route.is_shortest for route in routes)
    assert len(routes) <= COUNT + (3 if target_km is None else 0)


@pytest.mark.parametrize(("form", "east_km"), [("周回・距離と経由地あり", 3.5), ("目的地・距離あり", 3.5), ("目的地・距離なし", 4.5)])
async def test_7_marking_a_road_brings_routes_along_it(routes_of, form, east_km):
    """マーカーが無いと誰も端まで走らない、北へ1kmの道に引く。"""
    marked = [town_node(3.5 + step / 4, east_km) for step in range(5)]
    marks = (RideBandMark(kind="ride_band", width_m=100.0, path=[_at((3.5, east_km)), _at((4.5, east_km))]),)

    def longest_along(routes: list[RouteCandidate]) -> int:
        return max(len(set(itertools.pairwise(marked)) & set(itertools.pairwise(nodes_of(route)))) for route in routes)

    assert longest_along(await routes_of(form, marks)) > longest_along(await routes_of(form))


@pytest.mark.parametrize("form", FORMS)
async def test_8_routes_are_compared_per_km_only_when_a_length_is_given(routes_of, form):
    assert all(route.order.per_km == (FORMS[form][2] is not None) for route in await routes_of(form))


@pytest.mark.parametrize("form", WITH_LENGTH)
async def test_10_a_search_cut_short_shows_only_routes_that_keep_the_requirements(routes_of, form):
    cut = SearchCut()
    cut.ask()
    SEARCH_CUT.set(cut)

    await test_0_every_route_passes_the_placed_points_in_order_and_reaches_the_end(routes_of, form)
    await test_1_every_route_is_within_the_margin_of_the_length(routes_of, form)
    await test_2_no_route_is_heavy_except_the_best_of_a_purpose_without_a_length(routes_of, form)
    await test_3_no_route_goes_there_and_back(routes_of, form)
    await test_5_the_best_of_each_purpose_is_shown_with_its_mark(routes_of, form)


async def test_10_a_search_cut_short_before_it_finds_a_route_says_so(road_network_root):
    """時間が足りないだけなのに、見つからなかったとは言わない。どうしても着けない距離なら、切り上げても、距離の指定が無いものとして出す。"""
    cut = SearchCut()
    cut.ask()
    SEARCH_CUT.set(cut)
    generator = await generator_for(road_network_root, TOWN)
    found = await generator.generate(_at(START), FixedPoints(waypoints=[], destination=None), 0.1, COUNT, DEPARTURE)
    assert (found.candidates, found.no_candidates_reason, found.notices) == ([], OUT_OF_TIME_REASON, [])

    far = FixedPoints(waypoints=[], destination=_at((START[0] + 1, START[1] + 1)))
    found = await generator.generate(_at(START), far, 0.5, COUNT, DEPARTURE)
    assert found.candidates and found.notices == [TOO_FAR_FOR_LENGTH_NOTICE]


async def _left(generator, resume: SearchLeft | None = None, count: int = COUNT):
    """周回・距離ありを、候補数`count`で、前の材料`resume`から探し、続きの材料と見つけたものを返す。"""
    sequel = SearchSequel(resume, resume)
    SEARCH_SEQUEL.set(sequel)
    found = await generator.generate(_at(START), FixedPoints(waypoints=[], destination=None), 10.0, count, DEPARTURE)
    return sequel, found


async def test_10_a_continued_search_cut_short_before_it_finds_a_route_can_be_continued_again(road_network_root):
    """時間が足りないだけなら、続けて探す材料を捨てない（もう一度頼めば、前に出したルートを磨き直し、残りから探す）。"""
    generator = await generator_for(road_network_root, TOWN)
    first, _ = await _left(generator)
    resume = replace(first.left, untried=replace(first.left.untried, kept=()))
    cut = SearchCut()
    cut.ask()
    SEARCH_CUT.set(cut)

    cut_short, found = await _left(generator, resume)

    assert (found.candidates, found.no_candidates_reason) == ([], OUT_OF_TIME_REASON)
    assert cut_short.left.untried.given == resume.untried.given

    SEARCH_CUT.set(SearchCut())
    _, again = await _left(generator, cut_short.left)
    assert again.candidates or again.renewed


async def test_9_a_continued_search_first_makes_the_shown_routes_as_light_as_it_can(road_network_root):
    """続きは、出ているルートを磨き切ってから、ほかのルートを探す。軽くなったルートは、idを変えずに、前より軽い。"""
    generator = await generator_for(road_network_root, TOWN)
    first, shown = await _left(generator, count=2)
    before = {route.id: route.order.seconds for route in shown.candidates}

    second, more = await _left(generator, first.left, count=2)

    assert more.renewed and {route.id for route in more.renewed} <= set(before)
    # わずかな差では替えない（較正値`search.least_gain_ratio`。応答の値は丸めてある）。
    assert all(route.order.seconds < before[route.id] * 0.991 for route in more.renewed)
    assert not {route.id for route in more.candidates} & set(before)
    polished = second.left.untried.given[:len(before)]
    assert all(one.lent for one in polished) and len({one.step for one in polished}) == 1
    lightest = {**before, **{route.id: route.order.seconds for route in [*more.renewed, *more.candidates]}}
    assert min(lightest, key=lightest.__getitem__) == more.best["is_lightest"]


async def test_a_shown_route_made_lighter_halfway_keeps_its_place_in_the_queue(road_network_root):
    """磨く途中で時間が来ても、そこまでに軽くなった分は返し、次はその続きから磨く。"""
    generator = await generator_for(road_network_root, TOWN)
    first, _ = await _left(generator)
    looks = itertools.count()

    class CutSoon(SearchCut):
        """切り上げたかを何度か聞かれたら、切り上げる。"""

        @contextlib.contextmanager
        def listened(self):
            yield lambda: next(looks) > 40

    SEARCH_CUT.set(CutSoon())
    cut_short, _ = await _left(generator, first.left)

    given = cut_short.left.untried.given
    assert not all(one.lent for one in given[:len(first.left.untried.given)])
    assert len(given) >= len(first.left.untried.given)


async def test_a_search_is_not_continued_once_the_weights_of_the_roads_have_changed(road_network_root):
    """前の表の残りは、その時の道の重さで並べてある。同じ道路網でも重さが変われば（較正値・天気・つまみ）、前の残りでは続けない。"""
    first, _ = await _left(await generator_for(road_network_root, TOWN))
    heavier = await generator_for(road_network_root, TOWN, cost_preference=CostPreference(strength=MAX_COST_STRENGTH))
    now, _ = await _left(heavier)

    with pytest.raises(SequelExpiredError):
        await _left(heavier, replace(first.left, revision=now.left.revision))


async def test_10_a_search_tells_how_many_routes_it_would_show_if_cut_short_now(routes_of):
    told = list[int]()

    def on_showable(count: int) -> None:
        told.append(count)
        cut.ask()

    cut = SearchCut(on_showable)
    SEARCH_CUT.set(cut)

    routes = await routes_of("目的地・距離と経由地あり")
    assert told == [len(routes)]

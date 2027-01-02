"""生成した候補が運ぶ区間の表示（到達予想・曲がる所・道のり・標高）と費用の内訳を、公開の入口（`RouteGenerator`）だけから確かめる。

道路網と、それをエンジンへ渡す道具は`tests/route_world.py`が持つ。

ここで見ないもの:
- どの経路を選ぶか（費用の効き・一方通行・周回・経由地と目的地の扱い） → `test_route_generation_behavior.py`
"""

from bisect import bisect_right
from dataclasses import replace
from datetime import datetime, timedelta
from functools import partial
from itertools import accumulate

import numpy as np
import pytest

from app.domain.cost_axes import EFFORT_AXES
from app.domain.cost_preference import CostPreference
from app.domain.geo import bearing_between, haversine_distance_km
from app.domain.gradient import GRADIENT_VALUE_DECIMALS
from app.domain.road_classes import AvoidanceClassification
from app.domain.road_conditions import TRUE_FACT_VALUE
from app.domain.road_network import RoadNetwork
from app.domain.route import COST_SECONDS_DECIMALS, Coordinates
from app.domain.route_request import FixedPoints
from app.domain.stop_events import STOP_EVENT_KINDS, TURN_COUNT_LABEL
from app.domain.traffic import POI_COUNT_KINDS, stop_kind_bit
from app.domain.tuning import BASE_CRR_ID
from tests.cost_axes_fixture import BAD_AXIS, cost_axes, cost_axes_declared
from tests.road_class_fixture import classification, fact_is, map_layer, replaced_road_classes, road_classes
from tests.route_world import (
    covered_by,
    BAD_MATERIAL,
    BASE_LAT,
    BASE_LON,
    CENTER,
    CALM,
    DEPARTURE,
    HIGHWAY,
    LAT_STEP,
    LON_STEP,
    NORTH_EAST,
    SOUTH_EAST,
    SOUTH_WEST,
    TUNNEL,
    WAYS,
    at,
    edges_of,
    fastest_of,
    generator_for,
    grid_network,
    node_point,
    road_network,
)


@pytest.fixture
def engine_over(road_network_root):
    """道路網から、本物のエンジンの上に戦略層（`RouteGenerator`）を組む。"""
    return partial(generator_for, road_network_root)


@pytest.mark.parametrize(
    ("latest_run_end", "expected"), [(datetime(2026, 9, 22, 9), False), (datetime(2026, 9, 22, 8), True)],
    ids=["最新のrunの中で着く", "最新のrunの終わりから先の風を引く"],
)
async def test_a_route_ridden_on_the_wind_of_a_previous_run_is_marked(engine_over, latest_run_end, expected):
    """配信元が新しいrunを出さない間も前に出たrunの風で作り、画面が但し書きを出せるよう候補に印を付ける。08:10に出て
    数分で着くので、08:00の風を引く。"""
    candidates = (await (await engine_over(grid_network(), wind=replace(CALM, latest_run_end=latest_run_end))).generate(
        at(SOUTH_WEST), FixedPoints(waypoints=[], destination=at(SOUTH_EAST)), None, max_routes=3, start_time=DEPARTURE)).candidates

    assert candidates
    assert {candidate.wind_previous_run_from for candidate in candidates} == {latest_run_end if expected else None}


async def test_segment_arrival_times_run_from_the_departure_within_the_duration(engine_over):
    """到達予想は探索と同じ時計で積む。最初の区間は出発時刻に始まり、どの区間も所要時間の内に入る。"""
    generator = await engine_over(grid_network())

    (candidate, *_) = (await generator.generate(
        at(SOUTH_WEST), FixedPoints(waypoints=[], destination=at(NORTH_EAST)), None, max_routes=1, start_time=DEPARTURE)).candidates

    arrivals = [datetime.fromisoformat(s.estimated_arrival_time) for s in candidate.segments]
    assert arrivals[0] == DEPARTURE
    assert arrivals == sorted(set(arrivals))
    assert arrivals[-1] < DEPARTURE + timedelta(seconds=candidate.estimated_duration_seconds)


async def test_the_kickoff_after_a_turn_goes_into_the_segment_of_the_turn_so_the_segments_add_up_to_the_route(engine_over):
    """曲がる所の漕ぎ出しの秒は、曲がる所を含む区間（ビン）の軸の秒と1kmあたりの値に入り、区間の軸の秒を足すと候補の内訳の軸の秒に
    なる。区間に入らないと、区間を塗るグラフの帯と地図のルートの線が候補の合計と合わず、曲がる所の多い道の負荷が出ない。格子の道は
    停止要因を持たないので、停止の軸の秒は漕ぎ出しの分だけになる。"""
    candidates = (await (await engine_over(grid_network())).generate(
        at(SOUTH_WEST), FixedPoints(waypoints=[], destination=at(CENTER)), None, max_routes=3, start_time=DEPARTURE)).candidates

    turned = [candidate for candidate in candidates if candidate.turns]
    assert turned
    for candidate in turned:
        starts_km = [segment.point_distances_m[0] / 1000 for segment in candidate.segments]
        turn_bins = {bisect_right(starts_km, turn.distance_km + 1e-6) - 1 for turn in candidate.turns}
        assert {index for index, segment in enumerate(candidate.segments)
                if segment.penalty.axis_seconds["stopping"] > 0} == turn_bins
        assert all(candidate.segments[index].lens_seconds_per_km["stopping"] > 0 for index in turn_bins)
        # 区間の秒は区間ごとに丸めて配るので、和は区間の数だけ丸めの分ずれうる。
        rounding = len(candidate.segments) * 0.5 * 10 ** -COST_SECONDS_DECIMALS
        for axis_id, seconds in candidate.penalty.axis_seconds.items():
            assert sum(segment.penalty.axis_seconds[axis_id] for segment in candidate.segments) == pytest.approx(
                seconds, abs=rounding), axis_id


async def test_the_waits_at_stops_and_turns_are_the_difference_from_the_same_ride_without_them(engine_over):
    """区間の待ちは、所要時間のうち止まって待つ分。信号等の無い同じ道との所要時間の差は、止まって待つ分と、止まって速さを落とし
    直す分なので、待ちは差を超えない。曲がらず止まる所も無いルートの待ちは0。"""
    async def straight(**attributes):
        candidates = (await (await engine_over(grid_network(**attributes))).generate(
            at(SOUTH_WEST), FixedPoints(waypoints=[], destination=at(SOUTH_EAST)), None, max_routes=3, start_time=DEPARTURE)).candidates
        candidate = next(candidate for candidate in candidates if not candidate.turns)
        return candidate.estimated_duration_seconds, sum(segment.wait_seconds for segment in candidate.segments)

    free, free_wait = await straight()
    stopped, stopped_wait = await straight(stop_density_of=dict.fromkeys(WAYS, 3.0))

    assert free_wait == 0
    assert 0 < stopped_wait <= stopped - free + 0.5


async def test_a_turn_waits_in_the_segment_before_it(engine_over):
    """曲がる所の待ちは、曲がったあとの区間の到着予定より前に過ぎるので、曲がる前の区間が持つ。"""
    candidates = (await (await engine_over(grid_network())).generate(
        at(SOUTH_WEST), FixedPoints(waypoints=[], destination=at(CENTER)), None, max_routes=3, start_time=DEPARTURE)).candidates

    waits = [[segment.wait_seconds for segment in candidate.segments] for candidate in candidates if len(candidate.turns) == 1]
    assert waits
    for first, *rest in waits:
        assert first > 0 and not any(rest)


@pytest.mark.parametrize("starts_inside", [False, True], ids=["start_outside", "start_inside_every_kind"])
async def test_a_segment_counts_the_stops_it_rides_through_and_a_stop_between_two_segments_belongs_to_the_first(
        engine_over, starts_inside):
    """区間は止まる所の数を種類ごとに持つ。区間の境目の信号等は前後の道が半分ずつ持つので、先に通る区間の1か所として数える
    （両方で数えると、1つの信号が2つに見える）。出発点がどの種類の場所の中でも、その場所は数えない（最初の道が出発点の場所の半分も
    持つ）。右左折は、曲がる所の案内の数と同じ。"""
    halves = {100: 2 if starts_inside else 1, 101: 1}
    density = {way: n * 0.5 / haversine_distance_km(*(at(node) for node in WAYS[way])) for way, n in halves.items()}
    every_kind = sum(stop_kind_bit(kind) for kind in POI_COUNT_KINDS)
    network = grid_network(stop_density_of=density, stop_kinds_of={SOUTH_WEST: every_kind} if starts_inside else None)
    candidates = (await (await engine_over(network)).generate(
        at(SOUTH_WEST), FixedPoints(waypoints=[], destination=at(SOUTH_EAST)), None, max_routes=3, start_time=DEPARTURE)).candidates

    straight = [candidate for candidate in candidates if not candidate.turns]
    assert straight
    for candidate in straight:
        first, *rest = [{stop.label: stop.count for stop in segment.stops} for segment in candidate.segments]
        assert first == {kind.count_label: 1 for kind in STOP_EVENT_KINDS if kind.group == "stop"}
        assert rest and not any(rest)
    for candidate in candidates:
        assert sum(stop.count for segment in candidate.segments for stop in segment.stops
                   if stop.label == TURN_COUNT_LABEL) == len(candidate.turns)


@pytest.mark.parametrize("oneway_ways", [(), (3,)], ids=["two_way", "one_way_from_the_west"])
async def test_a_turn_lists_the_other_roads_of_its_crossing_by_the_direction_they_leave_it(engine_over, oneway_ways):
    """曲がる所は、その交差点に集まる道のうち経路が入る道・出る道でないものを、交差点から離れる向きで持つ——画面はこれを
    曲がる所の絵に描き、どの道へ入るかを入らない道と見比べさせる。向こうから来るだけの一方通行（西から交差点へ入る道）も、
    交差点に見える道なので入る。南から来て東へ曲がる十字路で、残りは北西寄りの道と西の道。"""
    south, crossing, east = (BASE_LAT, BASE_LON), (BASE_LAT + LAT_STEP, BASE_LON), (BASE_LAT + LAT_STEP, BASE_LON + LON_STEP)
    west, north_west = (BASE_LAT + LAT_STEP, BASE_LON - LON_STEP), (BASE_LAT + 2 * LAT_STEP, BASE_LON - LON_STEP / 2)
    points = {1: south, 2: crossing, 3: east, 4: west, 5: north_west}
    ways = {1: (1, 2), 2: (2, 3), 3: (4, 2), 4: (2, 5)}
    generator = await engine_over(road_network(ways, points, oneway_ways=oneway_ways))

    (candidate, *_) = (await generator.generate(
        Coordinates(latitude=south[0], longitude=south[1]), FixedPoints(waypoints=[], destination=Coordinates(latitude=east[0], longitude=east[1])), None, max_routes=1, start_time=DEPARTURE)).candidates

    at_crossing = Coordinates(latitude=crossing[0], longitude=crossing[1])
    away = sorted(round(bearing_between(at_crossing, Coordinates(latitude=p[0], longitude=p[1]))) for p in (west, north_west))
    assert [((turn.latitude, turn.longitude), turn.direction, turn.other_road_bearings_deg) for turn in candidate.turns] == [
        (pytest.approx(crossing), "right", away)]


@pytest.mark.parametrize(
    ("walking_ways", "east", "expected"),
    [((), True, ("right", False)), ((2,), True, ("right", True)), ((3,), False, ("left", True))],
    ids=["right_ridden", "right_walked", "left_walked"])
async def test_a_turn_says_which_way_it_turns_and_whether_the_road_after_it_is_walked(engine_over, walking_ways, east, expected):
    """曲がる所は、曲がる向きと、曲がった先の道が押して歩く区分かを持つ——画面はこれで、曲がる向きの矢印と、階段等へ曲がる案内の
    印を出す。南から来て東か西へ曲がる十字路で、曲がった先の道を押して歩く区分（ここではトンネルの事実で分ける）に入れるかを変える。"""
    south, crossing = (BASE_LAT, BASE_LON), (BASE_LAT + LAT_STEP, BASE_LON)
    points = {1: south, 2: crossing, 3: (BASE_LAT + LAT_STEP, BASE_LON + LON_STEP), 4: (BASE_LAT + LAT_STEP, BASE_LON - LON_STEP)}
    ways = {1: (1, 2), 2: (2, 3), 3: (4, 2)}
    end = points[3 if east else 4]
    definitions = road_classes(
        {"tunnel": classification({"yes": [fact_is(TUNNEL, "yes")]})}, walking_classes={"tunnel": ["yes"]})
    with replaced_road_classes(definitions):
        generator = await engine_over(road_network(ways, points, tunnel_ways=walking_ways))
        (candidate, *_) = (await generator.generate(
            Coordinates(latitude=south[0], longitude=south[1]),
            FixedPoints(waypoints=[], destination=Coordinates(latitude=end[0], longitude=end[1])),
            None, max_routes=1, start_time=DEPARTURE)).candidates

    assert [(turn.direction, turn.on_foot) for turn in candidate.turns] == [expected]


async def test_a_segment_and_a_turn_sit_where_the_line_points_say(engine_over):
    """曲がる所の道のりは、その地点の線の点の道のり（`point_distances_m`）に載る——別の物差しだと、同じ地点の距離が
    「km地点」・道のりのグラフ・曲がる所までの残りで食い違う。格子の1辺は区間のまとめる幅より長いので、区間は辺ごとに分かれ、
    曲がる所は線のどれかの点に来る。線の終わりの道のりは経路の全長になる。"""
    generator = await engine_over(grid_network())

    candidates = (await generator.generate(
        at(SOUTH_WEST), FixedPoints(waypoints=[], destination=at(CENTER)), None, max_routes=3, start_time=DEPARTURE)).candidates

    assert any(candidate.turns for candidate in candidates)
    for candidate in candidates:
        distances = candidate.point_distances_m
        assert len(distances) == len(candidate.geometry["coordinates"])
        assert distances[-1] / 1000 == pytest.approx(candidate.distance_km, abs=0.02)
        point_at = {tuple(point[:2]): i for i, point in enumerate(candidate.geometry["coordinates"])}
        for turn in candidate.turns:
            assert turn.distance_km == pytest.approx(distances[point_at[(turn.longitude, turn.latitude)]] / 1000)


async def test_the_distance_along_the_route_is_the_length_of_the_roads_behind(engine_over):
    """区間の始まりの道のりは、手前の道の長さ——違う長さだと「km地点」が地図の上の場所とずれる。道の長さの換算の誤りは
    約1kmの道では応答の桁の丸めに埋もれるので、約20kmの道を通る。"""
    start, far, east = (BASE_LAT, BASE_LON), (BASE_LAT + 20 * LAT_STEP, BASE_LON), (BASE_LAT + 20 * LAT_STEP, BASE_LON + LON_STEP)
    generator = await engine_over(road_network({1: (1, 2), 2: (2, 3)}, {1: start, 2: far, 3: east}))

    (candidate, *_) = (await generator.generate(
        Coordinates(latitude=start[0], longitude=start[1]), FixedPoints(waypoints=[], destination=Coordinates(latitude=east[0], longitude=east[1])), None, max_routes=1, start_time=DEPARTURE)).candidates

    beyond = next(s for s in candidate.segments if (s.start_latitude, s.start_longitude) == pytest.approx(far))
    road_km = haversine_distance_km(Coordinates(latitude=start[0], longitude=start[1]), Coordinates(latitude=far[0], longitude=far[1]))
    assert beyond.point_distances_m[0] / 1000 == pytest.approx(road_km, abs=0.005)


async def test_each_segment_line_carries_the_elevation_of_its_road_in_the_direction_ridden(engine_over):
    """画面は区間の線の点の標高（RFC 7946 の3つ目）を距離に沿って結んで描き、区間の小窓に平均勾配を出す。逆向きに走る道で
    標高の並びと勾配の符号を入れ替えないと、登りが下りに描かれる。南東→南西の最速は道101（標高が無いので点は標高を持たない）と、
    西→東に引いた道100を東→西へ走る区間。"""
    generator = await engine_over(grid_network(elevation_of={100: (10.0, 12.0)}, no_gradient_ways={101}))

    candidates = (await generator.generate(
        at(SOUTH_EAST), FixedPoints(waypoints=[], destination=at(SOUTH_WEST)), None, max_routes=3, start_time=DEPARTURE)).candidates

    first, second = fastest_of(candidates).segments
    # 区間の境目の点は次の道（標高のある道）の始まりと同じ点なので、標高を持つ。
    assert all(len(point) == 2 for point in first.geometry["coordinates"][:-1])
    assert (second.geometry["coordinates"][0][2], second.geometry["coordinates"][-1][2]) == (12.0, 10.0)
    (east_lon, east_lat, _), (west_lon, west_lat, _) = second.geometry["coordinates"][0], second.geometry["coordinates"][-1]
    road_m = haversine_distance_km(Coordinates(latitude=east_lat, longitude=east_lon),
                                   Coordinates(latitude=west_lat, longitude=west_lon)) * 1000
    assert first.average_gradient_percent is None
    assert second.average_gradient_percent == round(-2.0 / road_m * 100, GRADIENT_VALUE_DECIMALS)


@pytest.mark.parametrize(("start", "end", "climbed"), [(SOUTH_WEST, SOUTH_EAST, 2.0), (SOUTH_EAST, SOUTH_WEST, 0.0)],
                         ids=["登る向き", "下る向き"])
async def test_each_segment_carries_the_height_climbed_in_the_direction_ridden_and_the_route_gain_is_their_sum(
    engine_over, start, end, climbed,
):
    """画面は坂の「登り○m」を坂に入る区間の登りの和で出す。区間の登りが走る向きで数えた獲得標高で、候補の獲得標高がその和でないと、
    坂がルート全体のときに2つの数字が食い違う。道100は西→東に2m登り、道101は標高を持たない。"""
    generator = await engine_over(grid_network(elevation_of={100: (10.0, 12.0)}, no_gradient_ways={101}))

    candidate = fastest_of((await generator.generate(
        at(start), FixedPoints(waypoints=[], destination=at(end)), None, max_routes=3, start_time=DEPARTURE)).candidates)

    gains = [segment.elevation_gain_m for segment in candidate.segments]
    assert sorted(gains, key=lambda gain: gain is not None) == [None, climbed]
    assert candidate.elevation_gain_m == climbed


_EVERY_ROAD = {"highway": ["residential"]}


@pytest.mark.parametrize(
    ("ways_m", "marks", "roles", "expected"),
    [([200, 30, 200], {"tunnel_ways": [2], "dismounts_of": {2: [(0.2, "stile"), (0.5, "cycle_barrier"), (0.5, "elevator")]}},
      {"walking_classes": {"tunnel": ["yes"]}}, [("walk", "区分yes", False, 200, 230), ("stile", "踏み越し段", False, 206, 206), ("elevator", "エレベーター", False, 215, 215)]),
     ([200, 30, 200], {"tunnel_ways": [2], "steps_ways": [2]}, {"walking_classes": {"tunnel": ["yes"]}},
      [("carry", "区分yes", False, 200, 230)]),
     ([200, 40, 200], {"tunnel_ways": [2]}, {"slippery_classes": {"tunnel": ["yes"]}}, []),
     ([200, 60, 200], {"tunnel_ways": [2]}, {"tunnel_classes": {"tunnel": ["yes"]}, "arterial_classes": _EVERY_ROAD},
      [("tunnel", "区分yes", False, 200, 260)]),
     ([200, 60, 200], {"tunnel_ways": [2]}, {"tunnel_classes": {"tunnel": ["yes"]}}, []),
     ([200, 40, 200], {"tunnel_ways": [2]}, {"tunnel_classes": {"tunnel": ["yes"]}, "arterial_classes": _EVERY_ROAD}, []),
     ([200, 700, 200], {"dismounts_of": {1: [(0.75, "cycle_barrier")], 2: [(0.0, "cycle_barrier"), (0.2, "cycle_barrier"), (0.2, "elevator"), (0.9, "cycle_barrier")]}}, {},
      [("cycle_barrier", "自転車止めの柵", False, 150, 150), ("elevator", "エレベーター", False, 340, 340), ("cycle_barrier", "自転車止めの柵", False, 830, 830)]),
     ([200, 700, 200], {"dismounts_of": {2: [(0.1, "elevator"), (0.2, "elevator"), (0.9, "cycle_barrier")]}, "against": [2]}, {},
      [("cycle_barrier", "自転車止めの柵", False, 270, 270), ("elevator", "エレベーター", True, 760, 830)]),
     ([200, 30, 90, 30, 200], {"tunnel_ways": [2, 4]}, {"carrying_classes": {"tunnel": ["yes"]}}, [("carry", "区分yes", True, 200, 350)]),
     ([200, 60, 30, 200], {"tunnel_ways": [2], "dismounts_of": {3: [(0.5, "stile")]}}, {"slippery_classes": {"tunnel": ["yes"]}},
      [("slip", "区分yes", False, 200, 260), ("stile", "踏み越し段", False, 275, 275)])],
    ids=["降りて進む道の上の踏み越し段・柵とエレベーター", "押して上がる階段", "短い転びやすい道", "幹線のトンネル", "幹線でないトンネル", "短い幹線のトンネル",
         "道の始まりの点は前の道で数え、離れた点と種類の違う点は分け、重なる種類は1つだけ言う", "道を逆に走り、近い点をまとめる",
         "近い階段はまとめる", "種類の違う難所はまとめない"])
async def test_the_places_a_rider_must_know_about_are_the_hard_spots_of_the_route(engine_over, ways_m, marks, roles, expected):
    """画面は、難所をこの答えのまま並べる。長さ`ways_m`の道を北へ順につないだ1本道で、印を付ける道と、印の持つ役割と、
    形の向きが走る向きの逆の道（`against`）を変える。"""
    against = marks.pop("against", [])
    along_km = [0.0, *(m / 1000 for m in accumulate(ways_m))]
    points = {node: (BASE_LAT + LAT_STEP * km, BASE_LON) for node, km in enumerate(along_km, start=1)}
    definitions = road_classes(
        {"tunnel": classification({"yes": [fact_is(TUNNEL, "yes")]}),
         "highway": classification({"residential": [fact_is(HIGHWAY, "residential")]})},
        map_layers={"tunnel": map_layer(), "highway": map_layer(1)}, **roles)
    start, *_, end = (Coordinates(latitude=lat, longitude=lon) for lat, lon in points.values())
    with replaced_road_classes(definitions):
        generator = await engine_over(road_network(
            {way: (way + 1, way) if way in against else (way, way + 1) for way in range(1, len(points))}, points, **marks))
        (candidate, *_) = (await generator.generate(
            start, FixedPoints(waypoints=[], destination=end), None, max_routes=1, start_time=DEPARTURE)).candidates

    assert [(spot.dismount or spot.kind, spot.name, spot.scattered) for spot in candidate.hard_spots] == [row[:3] for row in expected]
    assert [km * 1000 for spot in candidate.hard_spots for km in (spot.start_km, spot.end_km)] == pytest.approx(
        [m for row in expected for m in row[3:]], abs=3)


def _km_on(candidate, network: RoadNetwork, ways) -> float:
    """候補が道`ways`（どれも1区間の道）を走った距離（km）。"""
    total_m = 0.0
    for way, _, forward in edges_of(candidate):
        if way in ways:
            (row,) = np.flatnonzero((network.edge_way_id == way) & (network.edge_forward == forward))
            total_m += float(network.distance_m[row])
    return total_m / 1000


async def test_the_route_rides_the_forecast_wind_lowered_to_the_rider_by_the_roughness_around_the_road(engine_over):
    """予報は地上10mの風で、乗り手の高さでは道の周りが粗いほど弱い。北風6m/sに向かって北へ1km走る1本道は、同じ予報でも、
    森の中のほうが水辺より速く着く（倍率の値は`test_wind_height.py`が見る）。"""
    wind = replace(CALM, speed_ms=np.full_like(CALM.speed_ms, 6.0))
    south, north = (BASE_LAT, BASE_LON), (BASE_LAT + LAT_STEP, BASE_LON)

    async def ride_north(cover: str):
        network = road_network({1: (1, 2)}, {1: south, 2: north}, landcover_of={1: covered_by(cover)})
        (candidate, *_) = (await (await engine_over(network, wind=wind)).generate(
            Coordinates(latitude=south[0], longitude=south[1]), FixedPoints(waypoints=[], destination=Coordinates(latitude=north[0], longitude=north[1])), None, max_routes=1, start_time=DEPARTURE)).candidates
        return candidate

    forest, waterside = await ride_north("trees_percent"), await ride_north("water_percent")

    assert forest.estimated_duration_seconds < waterside.estimated_duration_seconds


async def test_the_road_after_a_waypoint_is_ridden_on_the_wind_of_the_time_it_is_reached(engine_over):
    """北へ20km走って経由地を通り、東へ10km、南へ20km走って出発地の東で終わる1本道を、時速20kmで走る。10時からの北風は、10時頃から
    走る帰りの南向きの道を押すので、無風より早く着く。帰りを出発からの時刻で見積もると、出発地に近い道なので吹き出す前になり、早くならない。"""
    points = {1: (0, 0), 2: (20, 0), 3: (20, 10), 4: (0, 10)}
    coordinates = {node: (BASE_LAT + row * LAT_STEP, BASE_LON + col * LON_STEP) for node, (row, col) in points.items()}
    network = road_network({1: (1, 2), 2: (2, 3), 3: (3, 4)}, coordinates)
    origin, waypoint, _, end = (Coordinates(latitude=lat, longitude=lon) for lat, lon in coordinates.values())
    from_ten = replace(CALM, speed_ms=np.where(np.array(CALM.times) >= datetime(2026, 9, 22, 10), 6.0, CALM.speed_ms))

    async def duration(wind) -> float:
        generator = await engine_over(network, wind=wind)
        (candidate, *_) = (await generator.generate(
            origin, FixedPoints(waypoints=[waypoint], destination=end), None, max_routes=1, start_time=DEPARTURE)).candidates
        return candidate.estimated_duration_seconds

    assert await duration(from_ten) < await duration(CALM)


async def test_each_segment_carries_the_road_classes_of_the_roads_it_rides(engine_over):
    """道のりのグラフは区間の区分を、地図の線の層ごとに層の値で受ける（呼び名と色は画面の設定の区分から引く）。どの区分にも入らない
    道は値なし。公園・水辺は、区間の最も多いクラスで塗る（同率は宣言の並びの先）。どの候補も、区分ごとの区間の距離の和が、その区分の
    道を走った距離と合う。道100は林と水辺が同じ割合、道101はトンネルで、ほかの道は土地被覆の値を持たない。"""
    landcover = {100: {"built_percent": 20.0, "trees_percent": 40.0, "water_percent": 40.0}}
    definitions = road_classes(
        {
            "kind": classification({"local": [fact_is(HIGHWAY, "residential")]}),
            "tunnel": classification({"yes": [fact_is(TUNNEL, "yes")]}),
        },
        map_layers={"kind": map_layer(0), "tunnel": map_layer(1)},
    )
    network = grid_network(tunnel_ways={101}, landcover_of=landcover)
    with replaced_road_classes(definitions):
        generator = await engine_over(network)
        candidates = (await generator.generate(
            at(SOUTH_WEST), FixedPoints(waypoints=[], destination=at(SOUTH_EAST)), None, max_routes=3, start_time=DEPARTURE)).candidates

    assert candidates
    for candidate in candidates:
        def km_of(layer: str, value: str | None) -> float:
            return sum(s.distance_km for segment in candidate.segments for s in segment.road_classes[layer] if s.value == value)

        rounding = 0.01 * len(candidate.segments)
        assert {key for segment in candidate.segments for key in segment.road_classes} == {"kind", "tunnel", "landcover"}
        assert km_of("kind", "local") == pytest.approx(candidate.distance_km, abs=rounding)
        assert km_of("tunnel", "yes") == pytest.approx(_km_on(candidate, network, {101}), abs=rounding)
        assert km_of("landcover", "trees_percent") == pytest.approx(_km_on(candidate, network, {100}), abs=rounding)
        assert km_of("landcover", None) == pytest.approx(candidate.distance_km - _km_on(candidate, network, {100}), abs=rounding)


#: どの道も土地被覆の割合を持つ（試験の道路網の既定は持たない）。
_COVERED = {way: covered_by("built_percent") for way in WAYS}


@pytest.mark.parametrize(("missing", "missing_ways"), [
    # 勾配の値が無い道は、標高の欠けを埋めて所要時間を出す。
    ({"no_gradient_ways": {100}, "landcover_of": _COVERED}, {100}),
    # 土地被覆の割合が無い道は、割合を埋めて風の高さの倍率を求める。
    ({"landcover_of": {way: cover for way, cover in _COVERED.items() if way != 100}}, {100}),
    # 値の欠けない道路網。
    ({"landcover_of": _COVERED}, set()),
])
async def test_the_share_of_the_route_timed_without_data_is_reported(engine_over, missing, missing_ways):
    """値が欠けて埋めて所要時間を出した道の距離の割合を候補が持ち、画面が利用者へ知らせる。どの候補も、値の無い道を走った
    距離の割合を持つ。"""
    network = grid_network(**missing)
    candidates = (await (await engine_over(network)).generate(
        at(SOUTH_WEST), FixedPoints(waypoints=[], destination=at(SOUTH_EAST)), None, max_routes=3, start_time=DEPARTURE)).candidates

    assert candidates
    for candidate in candidates:
        assert candidate.missing_travel_data_share == pytest.approx(
            _km_on(candidate, network, missing_ways) / candidate.distance_km, abs=0.01)


async def test_the_duration_and_the_penalty_of_each_axis_and_of_the_preferred_and_avoided_roads_add_up_to_the_cost(
    engine_over,
):
    """候補の費用（並べ方の値）は、所要時間と、軸ごとの代償の秒と、好む道で下げた秒と、なるべく避ける道で上乗せした秒の和に
    なる。合わないと、画面の内訳を見ても候補がなぜその順に並んだのかが分からない。区間（ビン）の内訳を足すと候補の内訳になり、
    好む区分だけの区間は秒を下げ、避ける区分だけの区間は秒を上乗せし、どちらも通らない区間は0。東西の一本道で、道1は振動の材料を持って
    なるべく避け、道2を好み、道3はどちらでもない（一本道なので、どの候補も3本とも走る）。"""
    definitions = road_classes(
        {
            "kind": classification({"local": [fact_is(HIGHWAY, "residential")]}),
            "tunnel": classification({"yes": [fact_is(TUNNEL, "yes")]}),
            "bad": classification({"yes": [fact_is(BAD_MATERIAL, TRUE_FACT_VALUE)]}),
        },
        map_layers={"kind": map_layer(0), "tunnel": map_layer(1), "bad": map_layer(2)},
        avoidance_classifications={
            "tunnel": AvoidanceClassification(overrides={}), "bad": AvoidanceClassification(overrides={}),
        },
        rolling_resistance_classification="kind",
        rolling_resistance_classes={"kind": {"local": BASE_CRR_ID}},
    )
    with replaced_road_classes(definitions), cost_axes_declared(cost_axes(BAD_MATERIAL)):
        corridor = road_network({1: (1, 2), 2: (2, 3), 3: (3, 4)},
                                {node: (BASE_LAT, BASE_LON + (node - 1) * LON_STEP) for node in range(1, 5)},
                                bad_ways={1}, stop_density_of={2: 3.0}, tunnel_ways={2})
        candidates = (await (await engine_over(
            corridor, road_avoidance={"tunnel.yes": "prefer", "bad.yes": "avoid"},
        )).generate(node_point(corridor, 1), FixedPoints(waypoints=[], destination=node_point(corridor, 4)), None, max_routes=3, start_time=DEPARTURE)).candidates

    assert candidates
    for candidate in candidates:
        penalty = candidate.penalty
        assert penalty is not None
        assert set(penalty.axis_seconds) == {*EFFORT_AXES, BAD_AXIS}
        assert candidate.estimated_duration_seconds + penalty.total_seconds == pytest.approx(candidate.cost_seconds, abs=0.5)
        # 避ける道1だけが、避けた範囲に入る。
        first_km = haversine_distance_km(node_point(corridor, 1), node_point(corridor, 2))
        assert candidate.avoided_stretches_km == [(0.0, pytest.approx(first_km, abs=0.01))]
        for part in ("preferred_seconds", "avoided_seconds"):
            segments_sum = sum(getattr(segment.penalty, part) for segment in candidate.segments)
            assert segments_sum == pytest.approx(getattr(penalty, part), abs=0.5)
    segments = [segment for candidate in candidates for segment in candidate.segments]
    for layer, part, sign in (("tunnel", "preferred_seconds", -1), ("bad", "avoided_seconds", 1)):
        only_yes = [s for s in segments if {c.value for c in s.road_classes[layer]} == {"yes"}]
        without_yes = [s for s in segments if "yes" not in {c.value for c in s.road_classes[layer]}]
        assert only_yes, layer
        assert without_yes, layer
        for segment in only_yes:
            assert getattr(segment.penalty, part) * sign > 0
        for segment in without_yes:
            assert getattr(segment.penalty, part) == 0


async def test_the_penalty_per_km_of_a_road_does_not_change_with_how_heavily_the_rider_counts_the_burdens(engine_over):
    """候補の帯の色を引く値。負荷を重く見る設定では代償の秒が増えるが、同じ道の1kmあたりの値は標準の設定と同じ。"""
    corridor = road_network({1: (1, 2), 2: (2, 3)}, {node: (BASE_LAT, BASE_LON + (node - 1) * LON_STEP) for node in range(1, 4)},
                            stop_density_of={2: 3.0})

    async def ride(preference: CostPreference):
        return (await (await engine_over(corridor, cost_preference=preference)).generate(
            node_point(corridor, 1), FixedPoints(waypoints=[], destination=node_point(corridor, 3)), None, max_routes=1, start_time=DEPARTURE)).candidates[0]

    standard = await ride(CostPreference())
    heavy = await ride(CostPreference(strength=1.5, multipliers={"stopping": 2.0}))

    assert standard.penalty_seconds_per_km > 0
    assert heavy.penalty.burden_seconds > 2 * standard.penalty.burden_seconds
    assert heavy.penalty_seconds_per_km == pytest.approx(standard.penalty_seconds_per_km, abs=0.1)

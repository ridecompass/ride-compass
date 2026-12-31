"""`domain/cycling_speed.py`——平地・無風の巡航速度から出力を逆算し、区間の断面の点の間ごとに勾配・風・路面から速さを解いて
区間の所要時間と、平地を越えて踏んだ体力の内訳にする走行モデル。空気抵抗の密度は区間の標高と気温から出す。

入口は`RiderProfile`・`wheel_power_w`・`top_speed_kmh`・`SegmentSpeedModel`（`travel_seconds`・`ride`・`leaving_ms`・`ride_joined`）・
`crr_for_surface`。押して歩く・担いで運ぶ区間は、区分の判定（`domain/road_classes.py: class_rows`）を通して渡す。
期待値は走行方程式（公開の物理）と、モデルが約束する性質（平地・無風なら巡航速度に戻る・向かい風で遅くなる・上下限で止まる）から書く。

ここで見ないもの:
- 区間の断面・路面・停止の待ちを走行モデルへ渡し、所要時間を合成すること → `test_leg_costs.py`
- 点の間の勾配と、標高の無い長さ・全体の分布を求めること → `test_elevation_profile.py`
- 風を進行方向の成分と横成分へ分けること → `test_wind.py`
"""

import numpy as np
import pytest
from hypothesis import given
from hypothesis import strategies as st

from app.domain import cycling_speed
from app.domain.attributes import CategoricalColumn
from app.domain.cycling_speed import STANDARD_TEMPERATURE_C, Joins, RiderProfile, SegmentSpeedModel
from app.domain.elevation_profile import GradeDistribution, profile_spans
from app.domain.road_classes import class_rows
from app.domain.route_request import MAX_ASSUMED_SPEED_KMH, MIN_ASSUMED_SPEED_KMH
from tests.profile_fixture import profiles as road_profiles
from tests.road_class_fixture import classification, road_classes
from tests.tuning_fixture import TUNED, TUNING

# 二分法が詰める幅（下限〜上限を12回半分にした幅）より広く、速度の違いとして意味のある差より狭い許容。
SOLVE_TOLERANCE_MS = 0.005


def _kmh(name: str) -> float:
    return TUNING[name] / 3.6


def _standard(rows: int) -> np.ndarray:
    """予報の無いときの気温を、区間の行の数だけ。"""
    return np.full(rows, STANDARD_TEMPERATURE_C)


def _model(profile: RiderProfile, grade: float = 0.0, crr: float | None = None) -> SegmentSpeedModel:
    """1000mを勾配`grade`で一様に登る1区間の走行モデル。標高の平均は海面（0m）。"""
    return SegmentSpeedModel(profile, profile_spans(road_profiles([-grade * 500.0, grade * 500.0]), np.array([1000.0])),
                             np.array([1000.0]),
                             np.array([profile.crr if crr is None else crr]), np.zeros(1), TUNED)


def _speed(profile: RiderProfile, grade: float = 0.0, headwind: float = 0.0, crosswind: float = 0.0,
           crr: float | None = None) -> float:
    return 1000.0 / float(_model(profile, grade, crr).travel_seconds(np.array([headwind]), np.array([crosswind]),
                                                                     _standard(1))[0])


def test_the_power_of_a_rider_cruising_at_20kmh_is_that_of_an_easy_ride():
    """テストの較正値（CdA 0.32m²・Crr 0.005・総質量80kg）で20km/hを保つ出力は、走行方程式で約55W（趣味の自転車の
    ゆっくりした巡航）。"""
    profile = RiderProfile.standard(20.0, TUNED)

    assert cycling_speed.wheel_power_w(profile) == pytest.approx(55.4, abs=0.5)


# ルート生成の要求が受け付ける巡航速度の全範囲（下りの上限より速い巡航を含む）。
profiles = st.floats(min_value=MIN_ASSUMED_SPEED_KMH, max_value=MAX_ASSUMED_SPEED_KMH).map(
    lambda kmh: RiderProfile.standard(kmh, TUNED))
grades = st.floats(min_value=-0.3, max_value=0.3)
winds = st.floats(min_value=-20.0, max_value=20.0)


@given(profile=profiles)
def test_on_the_flat_without_wind_the_rider_rides_at_the_cruise_speed(profile):
    """出力は平地・無風の巡航速度から逆算したものなので、同じ条件へ戻せば巡航速度で走る。"""
    assert _speed(profile) == pytest.approx(profile.cruise_speed_ms, abs=SOLVE_TOLERANCE_MS)


@given(profile=profiles, grade=grades, headwind=winds, crosswind=winds)
def test_the_speed_stays_between_walking_and_the_top_speed(profile, grade, headwind, crosswind):
    """急な登りや強い向かい風でも押して歩く速度より遅くならず、急な下りでも上限を超えない（所要時間が発散しない）。"""
    speed = _speed(profile, grade, headwind, crosswind)
    top_ms = cycling_speed.top_speed_kmh(profile.cruise_speed_kmh, TUNED) / 3.6

    assert _kmh("speed.walking_kmh") - SOLVE_TOLERANCE_MS <= speed <= top_ms + SOLVE_TOLERANCE_MS


RIDER = RiderProfile.standard(20.0, TUNED)


def test_the_same_headwind_takes_a_larger_share_from_a_slower_rider():
    """向かい風5m/sで、巡航20km/hの人は25%、30km/hの人は23.5%落ちる（増えた空気抵抗のぶん踏み増したうえで、向かい風への
    強さの差は巡航速度の差として式から出る）。"""
    for cruise_kmh, share in ((20.0, 0.247), (30.0, 0.235)):
        rider = RiderProfile.standard(cruise_kmh, TUNED)

        assert 1 - _speed(rider, headwind=5.0) / rider.cruise_speed_ms == pytest.approx(share, abs=0.01)


def test_a_crosswind_slows_the_rider_less_than_a_headwind_of_the_same_strength():
    """横風は相対風速の大きさにだけ効く。"""
    calm = _speed(RIDER)
    crosswind = _speed(RIDER, crosswind=5.0)
    headwind = _speed(RIDER, headwind=5.0)

    assert headwind < crosswind < calm


GRAVITY_M_S2 = 9.80665  # 標準重力加速度


def _desired_power(flat_power_w: float, extra_n: float) -> float:
    """管理画面の「抵抗が増えたときの踏み増し」（W/N）のとおりに踏みたい出力。"""
    return flat_power_w + TUNING["speed.extra_power_per_force"] * extra_n


@pytest.mark.parametrize(
    ("cruise_kmh", "grade", "power"),
    [(20.0, -0.01, "flat"), (20.0, 0.02, "desired"), (20.0, 0.06, "ceiling"), (5.0, 0.005, "cruise")],
    ids=["下り", "登り", "上限を越える登り", "巡航が踏み増しの値より遅い人の登り"],
)
def test_more_resistance_adds_the_declared_watts_per_newton_up_to_the_ceiling(cruise_kmh, grade, power):
    """増えた抵抗に比例してWを足し、上限倍率で止まる。平地より楽なら平地の出力のまま。巡航速度（m/s）が1Nあたりの踏み増しより
    小さい人は、その条件で巡航速度を保つ出力で止まる（登りで巡航より速くならない）。解いた速さを走行方程式へ戻すと、
    その出力になる（空気抵抗の係数は、平地・無風の巡航速度と出力から戻す）。"""
    rider = RiderProfile.standard(cruise_kmh, TUNED)
    flat_power_w = cycling_speed.wheel_power_w(rider)
    cruise = rider.cruise_speed_ms
    rolling_n = rider.crr * rider.mass_kg * GRAVITY_M_S2
    drag = (flat_power_w / cruise - rolling_n) / cruise**2
    gravity_n = rider.mass_kg * GRAVITY_M_S2 * grade
    expected = {
        "flat": flat_power_w,
        "desired": _desired_power(flat_power_w, gravity_n),
        "ceiling": flat_power_w * TUNING["speed.max_climb_power_ratio"],
        "cruise": flat_power_w + cruise * gravity_n,
    }[power]

    speed = _speed(rider, grade)

    assert (drag * speed**2 + rolling_n + gravity_n) * speed == pytest.approx(expected, rel=0.01)


def _ride(profile: RiderProfile, grade: float = 0.0, headwind: float = 0.0, crr: float | None = None):
    return _model(profile, grade, crr).ride(np.array([headwind]), np.array([0.0]), _standard(1), 0.0)


@pytest.mark.parametrize(
    ("conditions", "pushing"),
    [
        ({"grade": 0.03}, "gravity_extra_j"),
        ({"headwind": 4.0}, "air_extra_j"),
        ({"crr": 0.015}, "rolling_extra_j"),
    ],
    ids=["坂", "向かい風", "路面"],
)
def test_the_rider_pushes_harder_by_the_same_rule_whatever_resistance_grows(conditions, pushing):
    """坂・向かい風・路面のどれで抵抗が増えても、同じ決まりで踏み増し、越えて踏んだ体力はその抵抗の費目に入る。"""
    ride = _ride(RIDER, **conditions)
    parts = {name: float(getattr(ride, name)[0]) for name in ("gravity_extra_j", "air_extra_j", "rolling_extra_j")}

    others = [value for name, value in parts.items() if name != pushing]
    assert parts[pushing] > 0
    assert others == [0.0, 0.0]


def test_the_pushed_watts_are_shared_by_the_resistances_that_grew_and_add_up_to_the_whole():
    """坂と向かい風が重なったら、越えて踏んだ体力を増えた抵抗の比で配り、和が（実際に踏んだ出力−平地の出力）×走った秒になる。"""
    flat_power_w = cycling_speed.wheel_power_w(RIDER)
    ride = _ride(RIDER, grade=0.02, headwind=3.0)
    gravity, air, seconds = float(ride.gravity_extra_j[0]), float(ride.air_extra_j[0]), float(ride.seconds[0])
    gravity_n = RIDER.mass_kg * GRAVITY_M_S2 * 0.02

    power = _desired_power(flat_power_w, gravity_n * (1 + air / gravity))
    assert gravity + air == pytest.approx((power - flat_power_w) * seconds)
    assert gravity > 0 and air > 0


def test_the_effort_weight_grows_with_the_power_the_rider_wants_over_the_flat_power():
    """体力の重みは、上限で切る前の踏みたい出力と平地の出力の比の指数乗。1乗なら、平地の出力の2倍踏みたい坂の体力は2倍に
    数える（0乗なら事実の量そのもの）。上限を越えて踏みたい急な坂ほど重い。"""
    flat_power_w = cycling_speed.wheel_power_w(RIDER)
    model = _model(RIDER, 0.03)
    facts, weighted = (model.ride(np.zeros(1), np.zeros(1), _standard(1), exponent) for exponent in (0.0, 1.0))
    desired = _desired_power(flat_power_w, RIDER.mass_kg * GRAVITY_M_S2 * 0.03)

    assert float(weighted.gravity_extra_j[0]) == pytest.approx(float(facts.gravity_extra_j[0]) * desired / flat_power_w)
    assert float(weighted.seconds[0]) == pytest.approx(float(facts.seconds[0]))


def test_a_tailwind_takes_from_the_push_on_a_climb():
    """抵抗の増減は符号つきで足す。追い風の登りは、無風の登りより踏み増しが小さい。"""
    calm = _ride(RIDER, grade=0.03)
    tailwind = _ride(RIDER, grade=0.03, headwind=-3.0)

    assert float(tailwind.gravity_extra_j[0]) < float(calm.gravity_extra_j[0])
    assert float(tailwind.air_extra_j[0]) == 0


def test_a_kickoff_pushes_beyond_the_flat_power_the_share_of_the_kinetic_energy_above_the_flat_power():
    """止まった所から巡航速度まで平地の出力の上限倍率で踏んで加速すると、要る運動エネルギー½mv²のうち、平地の出力を
    越えた分（1 − 1/上限倍率）を越えて踏む。テストの較正値の80kg・上限2.5倍で時速20kmなら 0.5 × 80 × (20/3.6)² × 0.6 ≈ 741J。"""
    rider = RiderProfile.standard(20.0, TUNED)

    assert cycling_speed.kickoff_extra_j(rider, TUNED) == pytest.approx(0.5 * 80.0 * (20 / 3.6) ** 2 * 0.6)


def test_the_stops_on_a_road_go_to_the_inertia_item_of_the_effort_ledger():
    """区間の止まる出来事（回数の換算）は、漕ぎ出しの体力を慣性の費目に書く。走行時間には足さない（停止の待ちは
    所要時間の合成が足す）。"""
    model = SegmentSpeedModel(RIDER, profile_spans(road_profiles([0.0, 0.0], [0.0, 0.0]), np.full(2, 500.0)), np.full(2, 500.0), np.full(2, RIDER.crr),
                              np.array([2.5, 0.0]), TUNED)

    ride = model.ride(np.zeros(2), np.zeros(2), _standard(2), 0.0)

    assert ride.inertia_extra_j.tolist() == pytest.approx([2.5 * cycling_speed.kickoff_extra_j(RIDER, TUNED), 0.0])
    assert ride.seconds[0] == pytest.approx(ride.seconds[1])


def _seconds(*rows: list[float | None], distance: float, forward=None, distribution=None) -> list[float]:
    built = road_profiles(*rows, forward=forward) if distribution is None else road_profiles(
        *rows, forward=forward, distribution=distribution)
    n = len(rows)
    model = SegmentSpeedModel(RIDER, profile_spans(built, np.full(n, distance)), np.full(n, distance), np.full(n, RIDER.crr), np.zeros(n), TUNED)
    return model.travel_seconds(np.zeros(n), np.zeros(n), _standard(n)).tolist()


def test_a_backward_row_runs_the_points_of_its_road_the_other_way():
    """両向きの行は同じ点を指し、逆向きの行は点を逆順にたどって勾配の符号を返して読む。平地のあとに登る道を逆向きに走るのは、
    下りのあとに平地を走るのと同じ——点の順を読み違えると平地のあとに下ることになり、下りの勢いを平地へ持ち越さない。"""
    climbing, descending, down_as_read = _seconds([0.0, 0.0, 30.0], [0.0, 0.0, 30.0], [30.0, 0.0, 0.0], distance=600.0,
                                                  forward=[True, False, True])

    assert descending == pytest.approx(down_as_read)
    assert descending < climbing


def test_the_momentum_is_not_carried_over_a_gap_in_the_elevation():
    """標高の無い間（値の無い点）のすぐあとの点の間は、勢いを引き継がずに釣り合いの速さで入る——間の長さは全体の分布で別に
    走るので、前後をつなげると、下りの勢いで間のあとの登りを登ってしまう。下り・標高の無い間・登りの道の登坂の体力は、
    その登りだけを1本の道として走ったのと同じ（どちらも標高の平均は15m）。"""
    gapped = SegmentSpeedModel(RIDER, profile_spans(road_profiles([30.0, 0.0, None, 0.0, 30.0]), np.array([800.0])),
                               np.array([800.0]), np.array([RIDER.crr]), np.zeros(1), TUNED)
    climb = SegmentSpeedModel(RIDER, profile_spans(road_profiles([0.0, 30.0]), np.array([200.0])), np.array([200.0]),
                              np.array([RIDER.crr]), np.zeros(1), TUNED)

    ridden = [model.ride(np.zeros(1), np.zeros(1), _standard(1), 0.0) for model in (gapped, climb)]

    assert float(ridden[0].gravity_extra_j[0]) == pytest.approx(float(ridden[1].gravity_extra_j[0]))


def _integrated_ride(speed: float, power_w: float, grade: float, length_m: float, settled: float) -> tuple[float, float]:
    """勢いを持ったまま、出力`power_w`で勾配`grade`の道を`length_m`走る（走行方程式に運動エネルギーの項を足した式を、5cmの刻みで
    積んだ期待値）。速さが釣り合いの速さ`settled`に着いたら、残りを釣り合いの速さで走る。`(秒, 釣り合いの速さで走った秒)`。"""
    flat_power_w = cycling_speed.wheel_power_w(RIDER)
    cruise = RIDER.cruise_speed_ms
    rolling_n = RIDER.crr * RIDER.mass_kg * GRAVITY_M_S2
    drag = (flat_power_w / cruise - rolling_n) / cruise**2
    step, ridden, seconds = 0.05, 0.0, 0.0
    while ridden < length_m and (speed - settled) * (speed - settled) > 1e-4:
        force = power_w / speed - (drag * speed * speed + rolling_n + RIDER.mass_kg * GRAVITY_M_S2 * grade)
        following = float(np.sqrt(max(speed * speed + 2.0 * force * step / RIDER.mass_kg, 1e-6)))
        following = max(following, settled) if speed > settled else min(following, settled)
        seconds += step * 2.0 / (speed + following)
        ridden += step
        speed = following
    rest = max(length_m - ridden, 0.0) / settled
    return seconds + rest, rest


@pytest.mark.parametrize(
    ("first_grade", "second_grade"),
    [(0.10, 0.0), (-0.08, 0.08)],
    ids=["急な登りのあとの平地で加速する", "急な下りの勢いで登ってから踏み増す"],
)
def test_the_momentum_follows_the_equation_of_motion(first_grade, second_grade):
    """勢いの持ち越しは、走行方程式に運動エネルギーの項 ½m·d(v²)/ds = 出力/速さ − 抵抗 を足した運動に従う。300mの坂を
    釣り合いの速さで走った勢いのまま、次の300mを走る秒と登坂の体力が、その式を細かく積んだ値と合う。速さより遅ければその間の
    出力で加速し、速ければ平地の出力で減速して、釣り合いの速さに着いたら踏み増す（標高の平均は海面）。"""
    rise = 300.0 * first_grade, 300.0 * second_grade
    middle = -(rise[0] + (rise[0] + rise[1])) / 3.0
    elevations = [middle, middle + rise[0], middle + rise[0] + rise[1]]
    model = SegmentSpeedModel(RIDER, profile_spans(road_profiles(elevations), np.array([600.0])), np.array([600.0]),
                              np.array([RIDER.crr]), np.zeros(1), TUNED)
    flat_power_w = cycling_speed.wheel_power_w(RIDER)
    first_power, power = (min(_desired_power(flat_power_w, RIDER.mass_kg * GRAVITY_M_S2 * max(grade, 0.0)),
                              flat_power_w * TUNING["speed.max_climb_power_ratio"]) for grade in (first_grade, second_grade))
    entering, settled = _speed(RIDER, first_grade), _speed(RIDER, second_grade)

    seconds, pushing = _integrated_ride(entering, flat_power_w if entering > settled else power, second_grade, 300.0, settled)
    ride = model.ride(np.zeros(1), np.zeros(1), _standard(1), 0.0)

    assert float(ride.seconds[0]) == pytest.approx(300.0 / entering + seconds, rel=0.005)
    assert float(ride.gravity_extra_j[0]) == pytest.approx(
        (first_power - flat_power_w) * 300.0 / entering + (power - flat_power_w) * pushing, rel=0.02)


#: 走りの内訳の欄。
_RIDE_PARTS = ("seconds", "gravity_extra_j", "air_extra_j", "rolling_extra_j")


def _following(elevations: list[list[float | None]], headwind: float = 0.0, *, joined: bool = True,
               walking: list[bool] | None = None) -> tuple[SegmentSpeedModel, dict[str, list[float]], dict[str, float]]:
    """200mの区間`elevations`を並べた道の`(模型, 区間ごとの走り, 最後の区間が1つ前の区間の勢いで変わる分)`。"""
    n = len(elevations)
    model = SegmentSpeedModel(RIDER, profile_spans(road_profiles(*elevations), np.full(n, 200.0)), np.full(n, 200.0),
                              np.full(n, RIDER.crr), np.zeros(n), TUNED, None if walking is None else np.array(walking))
    joins = Joins(np.minimum(np.arange(n + 1), n - 1), np.arange(1, n), np.full(n - 1, joined), np.arange(n))
    rides, changes = model.ride_joined(np.full(n, headwind), np.zeros(n), _standard(n), 1.0, joins)
    return (model, {name: getattr(rides, name).tolist() for name in _RIDE_PARTS},
            {name: float(getattr(changes, name)[-1]) for name in _RIDE_PARTS})


@pytest.mark.parametrize("headwind", [0.0, 5.0], ids=["無風", "向かい風"])
@pytest.mark.parametrize(
    "road",
    [[0.0, 0.0, 6.0], [6.0, 0.0, 6.0], [-8.0, 6.0, 6.0], [0.0, 0.0, -8.0]],
    ids=["平地から短い坂へ", "下りから登りへ", "登りから平地へ", "平地から下りへ"],
)
def test_a_road_cut_into_two_segments_is_ridden_like_the_uncut_road(road, headwind):
    """1つ前の区間の終わりの速さで次の区間へ入るので、道のデータが1本の道を2つの区間に切っていても、切らない1本の道と同じ秒と体力に
    なる——橋や堤防へ上がる短い坂の手前に区間の切れ目があるだけで、坂の全部を踏んだことにしない。"""
    model, rides, change = _following([road[:2], road[1:]], headwind)
    uncut = SegmentSpeedModel(RIDER, profile_spans(road_profiles(road), np.array([400.0])), np.array([400.0]),
                              np.array([RIDER.crr]), np.zeros(1), TUNED).ride(np.array([headwind]), np.zeros(1), _standard(1), 1.0)
    entering = model.leaving_ms(np.array([headwind]), np.zeros(1), _standard(1), np.array([0]))
    second = model.ride(np.array([headwind]), np.zeros(1), _standard(1), 1.0, np.array([1]), entering)

    assert abs(change["seconds"]) > 0.1
    for name in _RIDE_PARTS:
        assert sum(rides[name]) + change[name] == pytest.approx(float(getattr(uncut, name)[0]), rel=2e-3, abs=1e-3), name
        assert float(getattr(second, name)[0]) == pytest.approx(rides[name][1] + change[name], rel=1e-5, abs=1e-3), name


@pytest.mark.parametrize(
    ("elevations", "options"),
    [
        ([[0.0, 0.0], [0.0, 6.0]], {"joined": False}),
        ([[0.0, 0.0], [0.0, 6.0]], {"walking": [False, True]}),
        ([[0.0, 0.0], [0.0, 6.0]], {"walking": [True, False]}),
        ([[0.0, None, 0.0], [0.0, 6.0]], {}),
        ([[0.0, 0.0], [0.0, None, 6.0]], {}),
    ],
    ids=["その場で折り返す", "押して歩く道へ入る", "押して歩く道から出る", "標高の無い所のある道から", "標高の無い所のある道へ"],
)
def test_the_momentum_stops_where_the_ride_does_not_go_on(elevations, options):
    """向きが逆になる折り返しと、決まった速さで歩く道と、勾配の分からない所のある道の前後では、勢いを引き継がない。"""
    _, _, change = _following(elevations, **options)

    assert set(change.values()) == {0.0}


def test_a_road_without_elevation_runs_the_slopes_of_the_whole_network():
    """標高の無い長さは、道路網全体の勾配の分布どおりの坂を走る（平地とみなすと、標高の無い道が坂の無い速い道に見える）。
    400mの道を、分布の4%の下り25%・2%の登り75%で走るのは、100mの4%の下りと300mの2%の登りを走るのと同じ（標高の無い道の
    空気は海面のものなので、比べる道も標高の平均を海面に置く）。"""
    mixed = GradeDistribution(np.array([-0.04, 0.02]), np.array([0.25, 0.75]))
    (missing,) = _seconds([], distance=400.0, distribution=mixed)
    (down,) = _seconds([2.0, -2.0], distance=100.0)
    (up,) = _seconds([-3.0, 3.0], distance=300.0)

    assert missing == pytest.approx(down + up)


def test_small_rises_and_falls_are_ridden_on_momentum_without_pushing():
    """1本の道の中では勢いを持ち越す。平地から入って、巡航の勢いで越えられる小さな上り下り（約20mおきに0.2m）は踏み増さず、登坂の体力を数えない
    ——持ち越さないと、上りの間の踏み増しだけが積まれて下りで戻らず、標高の小さな揺れが体力に効く。所要は平地とほぼ同じ。"""
    bumps = [0.0, 0.0] + [0.2, 0.0] * 10
    model = SegmentSpeedModel(RIDER, profile_spans(road_profiles(bumps, [0.0] * len(bumps)), np.full(2, 400.0)),
                              np.full(2, 400.0), np.full(2, RIDER.crr), np.zeros(2), TUNED)

    ride = model.ride(np.zeros(2), np.zeros(2), _standard(2), 0.0)

    assert ride.gravity_extra_j.tolist() == [0.0, 0.0]
    assert ride.seconds[0] == pytest.approx(ride.seconds[1], rel=0.01)


def test_riding_only_some_rows_gives_those_rows_of_riding_them_all():
    """経路の行だけを解いた走り（ルートの代償の内訳が読む）は、全部を解いた走り（探索の費用が読む）のその行と同じ。違うと、
    結果の内訳の和が並べ方の費用と合わない。行は重なってよく、標高の無い行（全体の分布で走る）も、行ごとに違う標高と気温も混ぜる。"""
    mixed = GradeDistribution(np.array([-0.04, 0.02]), np.array([0.25, 0.75]))
    model = SegmentSpeedModel(RIDER, profile_spans(road_profiles([0.0, 30.0], [], [12.0, 0.0, 6.0], distribution=mixed),
                                            np.array([600.0, 400.0, 800.0])),
                              np.array([600.0, 400.0, 800.0]), np.array([RIDER.crr, 0.012, RIDER.crr]),
                              np.array([0.0, 1.5, 0.5]), TUNED)
    headwind, crosswind, temperature = np.array([2.0, -1.0, 4.0]), np.array([0.0, 3.0, 1.0]), np.array([30.0, 5.0, 15.0])
    rows = np.array([2, 0, 2])

    whole = model.ride(headwind, crosswind, temperature, 1.0)
    some = model.ride(headwind[rows], crosswind[rows], temperature[rows], 1.0, rows)

    for name in ("seconds", "gravity_extra_j", "air_extra_j", "rolling_extra_j", "inertia_extra_j"):
        assert getattr(some, name).tolist() == getattr(whole, name)[rows].tolist(), name


@pytest.mark.parametrize(
    ("elevation_m", "temperature_c"),
    [(0.0, STANDARD_TEMPERATURE_C), (1000.0, 20.0), (None, 25.0)],
    ids=["海面・標準の気温", "標高1000m", "標高の無い道"],
)
def test_the_air_of_the_road_and_the_forecast_sets_the_drag_of_the_flat_power(elevation_m, temperature_c):
    """空気抵抗の密度は、区間の標高の気圧（NASA Glenn Research Center "Earth Atmosphere Model" の対流圏の式）を気温で
    割ったもの（ρ = p / (0.2869 × (T + 273.1))）。平地の出力は人の側で決まり、空気の濃さで変えないので、薄い所・暑い日は
    平地・無風でも巡航より速く、濃い所・寒い日は遅い。標高の無い道は海面の空気。解いた速さを走行方程式へ戻すと平地の出力になる。"""
    model = SegmentSpeedModel(RIDER, profile_spans(road_profiles([] if elevation_m is None else [elevation_m, elevation_m]),
                                            np.array([1000.0])),
                              np.array([1000.0]), np.array([RIDER.crr]), np.zeros(1), TUNED)
    speed = 1000.0 / float(model.travel_seconds(np.zeros(1), np.zeros(1), np.array([temperature_c]))[0])
    height = 0.0 if elevation_m is None else elevation_m
    pressure_kpa = 101.29 * ((15.04 - 0.00649 * height + 273.1) / 288.08) ** 5.256
    density = pressure_kpa / (0.2869 * (temperature_c + 273.1))
    rolling_n = RIDER.crr * RIDER.mass_kg * GRAVITY_M_S2

    assert (0.5 * density * RIDER.cda_m2 * speed**2 + rolling_n) * speed == pytest.approx(
        cycling_speed.wheel_power_w(RIDER), rel=0.003)


@pytest.mark.parametrize(
    ("grade", "limit"),
    [
        (-0.3, "speed.max_descent_kmh"),  # 急な下りは上限で止まる
        (0.3, "speed.walking_kmh"),  # 急な登りは押して歩く
    ],
)
def test_a_steep_road_stops_at_the_limit_of_the_calibrated_value(grade, limit):
    assert _speed(RIDER, grade=grade) == pytest.approx(_kmh(limit), abs=SOLVE_TOLERANCE_MS)


@pytest.mark.parametrize(
    "call",
    [
        lambda: SegmentSpeedModel(RIDER, profile_spans(road_profiles([0.0, 0.0], [0.0, 0.0], [0.0, 0.0]), np.ones(3)), np.ones(3), np.zeros(1),
                                  np.zeros(3), TUNED),
        lambda: SegmentSpeedModel(RIDER, profile_spans(road_profiles([0.0, 0.0], [0.0, 0.0], [0.0, 0.0]), np.ones(3)), np.ones(3), np.zeros(3),
                                  np.zeros(3), TUNED).travel_seconds(np.zeros(1), np.zeros(3), _standard(3)),
    ],
)
def test_arrays_of_different_lengths_are_refused_instead_of_spread_over_every_segment(call):
    """長さの違う配列は区間の番号で読み違える。1区間の値が別の区間に効く前に断る。"""
    with pytest.raises(ValueError):
        call()


def test_the_rolling_resistance_of_a_road_follows_the_value_of_its_class_and_the_base_value_elsewhere():
    """区分の道は、区分に結んだ較正値の転がり抵抗で走る。区分の外の道・表に無い区分は、走れないとせず基準の転がり抵抗で走る
    （区分を足し替えるたびに経路が作れなくなると困る）。2つの区分に当たる道は、大きい方の転がり抵抗で走る。"""
    gravel = TUNING["speed.crr_gravel"]
    definitions = road_classes(
        {"surface": classification({"rough": [], "smooth": [], "paved": []})},
        rolling_resistance_classification="surface",
        rolling_resistance_classes={"surface": {"rough": "speed.crr_gravel", "paved": "speed.crr_paving_stones"}},
    )
    base = TUNING[cycling_speed.BASE_CRR_ID]

    crr = cycling_speed.crr_for_surface(CategoricalColumn.encode(["rough", "smooth", None, "paved;rough"]), definitions, TUNED)

    assert crr.tolist() == [gravel, base, base, gravel]


def test_a_road_of_a_walking_or_carrying_class_is_walked_at_its_speed_with_the_effort_of_its_climb():
    """押して歩く区分の道は較正値「押して歩く速度」で、担いで運ぶ区分の道は較正値「担いで運ぶ速度」で、坂と向かい風によらず進み、
    止まる出来事の漕ぎ出しを数えない。担いで運ぶ区分に当たる道は、押して歩く区分にも当たっても担いで運ぶ速さで進む。上った高さの
    体力は自転車で上ったのと同じだけ数え、向かい風・路面の分は数えない。区分は分け方ごとに持ち、どれかの分け方で当たれば当たる。
    区間の行を選んで解いても、全部を解いたその行と同じ。"""
    definitions = road_classes(
        {"kind": classification({"steps": [], "carried_steps": [], "road": []}),
         "access": classification({"push": [], "ride": []})},
        walking_classes={"kind": ["steps"], "access": ["push"]},
        carrying_classes={"kind": ["carried_steps"]},
    )
    columns = {"class:kind": CategoricalColumn.encode(["steps", "road", "road", "carried_steps", "carried_steps"]),
               "class:access": CategoricalColumn.encode([None, "push", "ride", None, "push"])}
    walking = class_rows(columns, definitions.walking_classes, 5)
    carrying = class_rows(columns, definitions.carrying_classes, 5)
    model = SegmentSpeedModel(RIDER, profile_spans(road_profiles(*[[0.0, 40.0]] * 5), np.full(5, 500.0)), np.full(5, 500.0),
                              np.full(5, RIDER.crr), np.ones(5), TUNED, walking, carrying)
    headwind = np.full(5, 5.0)

    ride = model.ride(headwind, np.zeros(5), _standard(5), 1.0)
    picked = model.ride(headwind[3:4], np.zeros(1), _standard(1), 1.0, rows=np.array([3]))

    assert ride.seconds.tolist() == pytest.approx([500.0 / _kmh("speed.walking_kmh")] * 2 + [ride.seconds[2]]
                                                  + [500.0 / _kmh("speed.carrying_kmh")] * 2)
    assert ride.gravity_extra_j[2] > 0
    assert ride.gravity_extra_j[[0, 1, 3, 4]].tolist() == pytest.approx([float(ride.gravity_extra_j[2])] * 4)
    on_foot = [0, 1, 3, 4]
    assert [ride.air_extra_j[on_foot].tolist(), ride.rolling_extra_j[on_foot].tolist(),
            ride.inertia_extra_j[on_foot].tolist()] == [[0.0] * 4] * 3
    assert ride.inertia_extra_j[2] > 0
    assert model.kickoffs.tolist() == [0.0, 0.0, 1.0, 0.0, 0.0]
    assert picked.seconds[0] == pytest.approx(ride.seconds[3])

"""自転車の走行モデル（所要時間の物理）。

区間ごとの速度は走行方程式で決まる:

    ホイール出力 P = ( 空気抵抗 + 転がり抵抗 + 重力 ) × 速度
    空気抵抗 = ½ × ρ × CdA × (速度 + 向かい風)²   （ρ は区間の標高と予報の気温の空気密度）
    転がり抵抗 = Crr × 質量 × g
    重力     = 質量 × g × 勾配

利用者から取る入力は**平地・無風の巡航速度**だけで、そこからホイール出力を逆算する
（`wheel_power_w`）。体重・出力・ケイデンスは一般の利用者が答えられないため、CdA・Crr・質量は
全員に共通の較正値（`domain/tuning.py`の宣言。走ってみて決める値）を使う。坂・向かい風・路面で抵抗が増えると、同じ決まりで踏み増す（`_pushed_power`）。「向かい風に強い／弱い」の差の
多くは巡航速度の違いとして式から出る。

**駆動系の伝達効率は掛けない**。巡航速度から逆算するのはホイールでの出力で、他の条件でも
同じ量を使うため相殺される。

速度の逆算は`v`の3次方程式になるため二分法で解く（`SegmentSpeedModel`、区間の断面の点の間ごとのループをnumbaでJITする）。
探索中には呼ばず、コスト配列を合成するときに区間ごと（風はレグごと）へ事前計算する。

**勢いを持ち越す**（Martin ら 1998 の運動エネルギーの変化の項 ½m(v_f² − v_i²)）。点の間を走る順に速さを
進め（`_carried_spans`）、今の速さがその点の間の釣り合いの速さ（上の式で解いた、坂・風・路面で踏み増したときの速さ）より速い
間は平地の出力のまま踏み増さず、釣り合いの速さまで落ちたら踏み増してその速さを保つ——長い坂は釣り合いの速さと体力のまま、
区間の中の短い上り下りは勢いで越えて踏み増さない。持ち越さないと、上りの点の間の踏み増しだけが体力に積まれ、下りでは戻らない
ので、標高の小さな揺れや区間の中の短い上り下りを重く数える。
勢いを引き継がない点の間（`ProfileSpans.carries`が偽。どれがそうかは`domain/elevation_profile.py: flatten_spans`が決める）は、
釣り合いの速さで走り、そこから先の勢いをその速さで始める。

**区間をまたぐ勢いは、1つ前の区間の終わりの速さだけを引き継ぐ**。区間ごとの値（`SegmentSpeedModel.ride`）は、釣り合いの速さで入ったときの
もので、1つ前の区間の終わりの速さ（その区間に釣り合いの速さで入ったときのもの）で入ったときとの差を、遷移ごとに足す
（`SegmentSpeedModel.ride_joined`）——橋や堤防へ上がる短い坂は1本の区間なので、区間の中だけで持ち越すと、坂に入る勢いが消えて坂の全部を
踏んだことになる。2つ前より手前の勢いまで持つには、状態を速さごとに分けることになる。止まる所と曲がる所も、勢いが続くとして
入る。失う勢いは、漕ぎ出しの体力（`kickoff_extra_j`）が、止まった所から巡航の速さまでの加速として数えているので、坂へ入る速さからも引くと二重になる。

**押して歩く区間**（道の区分の押して歩く区分に当たる区間）は、方程式を解かずに較正値「押して歩く速度」で歩き、止まる出来事の
漕ぎ出しを数えない。**担いで運ぶ区間**（担いで運ぶ区分に当たる区間。押して歩く区分に当たっても）は、同じく較正値「担いで運ぶ速度」で
進む——押せない階段を押して歩く速さで数えると、短い階段は回り道より安く数えられて選ばれる。以下、押して歩くは担いで運ぶも含む。体力は、上った高さの分（重力の分）だけを、同じ点の間を自転車で上ったときと同じ量で数え、向かい風・路面の分は
数えない——上りを0にすると、自転車で上がれる坂より、同じ高さを担いで上る階段が楽に数えられる。
"""

from dataclasses import dataclass
from functools import cached_property

import numpy as np
from numba import njit

from app.domain.attributes import CategoricalColumn
from app.domain.elevation_profile import ProfileSpans
from app.domain.road_classes import RoadClassDefinitions, class_material_id
from app.domain.search_graph import SEARCH_INDEX_DTYPE, kernel_array, range_members
from app.domain.traffic import stop_count_material_ids
from app.domain.tuning import BASE_CRR_ID, Tuning, require_tuning
from app.domain.wind import drag_increases_m2_s2, kmh_to_ms

_GRAVITY_M_S2 = 9.80665

#: 予報を使わない計算で解く気温（℃）。標準大気の海面の気温で、平地の出力の逆算もこの気温・標高0mの空気で行う。
STANDARD_TEMPERATURE_C = 15.0


def _air_pressure_kpa(elevation_m):
    """標高（m）の気圧（kPa）。NASA Glenn Research Center "Earth Atmosphere Model" の対流圏（11,000m 未満）の式で、標準の
    気温の減り方から出す。"""
    return 101.29 * ((15.04 - 0.00649 * elevation_m + 273.1) / 288.08) ** 5.256


def _air_density_kg_m3(pressure_kpa, temperature_c):
    """気圧（kPa）と気温（℃）の空気密度（kg/m³）。同じ文書の ρ = p / (0.2869 × (T + 273.1))。"""
    return pressure_kpa / (0.2869 * (temperature_c + 273.1))


#: 平地の出力を逆算する空気（標高0m・`STANDARD_TEMPERATURE_C`）の密度。乗り手の出力は人の側で決まり、空気の濃さでは
#: 変えない——同じ出力で、空気が薄い所・暑い日は速く、濃い所・寒い日は遅く走る。
_STANDARD_AIR_DENSITY_KG_M3 = _air_density_kg_m3(_air_pressure_kpa(0.0), STANDARD_TEMPERATURE_C)

# 走ってみて決める値（CdA・Crr・質量・速度の上下限・登りの出力の増え方等）は
# `domain/tuning.py`が宣言し、ここでは読むだけにする。定数として持つと、宣言と二重に
# なったうえ管理画面からの変更が効かない。

# 速度を挟み込む二分法の反復回数。初期区間は押して歩く速度〜速度の上限（`top_speed_kmh`。巡航速度の上限は
# `domain/route_request.py: MAX_ASSUMED_SPEED_KMH`）で、12回で幅は初期区間の4096分の1（巡航速度が上限でも0.01km/h程度）まで縮む。粗くすると平地・無風で巡航速度に一致しなくなる。
_SPEED_SOLVE_ITERATIONS = 12

#: 利用者が入れる巡航速度が何の速さかを、利用者に言う名前（出力を逆算する条件、`wheel_power_w`）。
CRUISE_SPEED_LABEL = "平地・無風で巡航する速さ"


#: 巡航速度から区間の速度を決める決まりを、利用者に言う文。較正値とその根拠は利用者が読むものでないので出さない。
TRAVEL_MODEL_WORDING = "坂や風の分は所要時間で見込みます。"


def rolling_resistance_material_id(road_classes: RoadClassDefinitions) -> str | None:
    """走行モデルが転がり抵抗に読む区分の列の材料id（転がり抵抗の表が指す分け方。指していなければNone）。"""
    key = road_classes.rolling_resistance_classification
    return class_material_id(key) if key is not None else None


def travel_model_material_ids(road_classes: RoadClassDefinitions) -> tuple[str, ...]:
    """所要時間（走行方程式の路面と、押して歩く・担いで運ぶ区分と、停止の待ち）が区間ごとに読む材料id。勾配は材料ではなく区間の断面の点から読む
    （`domain/elevation_profile.py`）。

    探索の材料の表はこれらを**費用の軸の構成と無関係に**列として運び、欠けた表は組み立てで断る
    （`search_materials.py: build_search_materials`）。軸が分解した材料だけを運ぶ既定に任せると、その軸を
    非公開にした瞬間に所要時間から路面・停止の待ちが静かに消える。
    """
    rolling = rolling_resistance_material_id(road_classes)
    on_foot = tuple(class_material_id(key) for key in (*road_classes.walking_classes, *road_classes.carrying_classes))
    return (*((rolling,) if rolling is not None else ()), *on_foot, *stop_count_material_ids())


def crr_for_surface(rolling_classes: CategoricalColumn, road_classes: RoadClassDefinitions, tuning: Tuning) -> np.ndarray:
    """路面の見込み（転がり抵抗の表が指す分け方の区分）から、区間ごとの転がり抵抗を返す。

    区分の外の道・表に無い区分は、基準の転がり抵抗（`RiderProfile.crr`）にする。
    """
    table = {key: tuning.value(tuning_id) for key, tuning_id in road_classes.rolling_resistance_tuning_ids().items()}
    crr = rolling_classes.lookup(table)
    return np.where(np.isnan(crr), tuning.value(BASE_CRR_ID), crr)


@dataclass(frozen=True)
class RiderProfile:
    """走行モデルの個人パラメータ。利用者が入力するのは巡航速度だけで、残りは全員に共通の較正値。"""

    cruise_speed_kmh: float
    cda_m2: float
    crr: float
    mass_kg: float

    @classmethod
    def standard(cls, cruise_speed_kmh: float, tuning: Tuning) -> "RiderProfile":
        """巡航速度`cruise_speed_kmh`の人。体格と機材は較正値。"""
        return cls(cruise_speed_kmh=cruise_speed_kmh, cda_m2=tuning.value("speed.cda_m2"), crr=tuning.value(BASE_CRR_ID),
                   mass_kg=tuning.value("speed.mass_kg"))

    @property
    def cruise_speed_ms(self) -> float:
        return kmh_to_ms(self.cruise_speed_kmh)


def wheel_power_w(profile: RiderProfile) -> float:
    """平地・無風・標準の空気（`_STANDARD_AIR_DENSITY_KG_M3`）の巡航速度からホイール出力（W）を逆算する。"""
    speed = profile.cruise_speed_ms
    drag = 0.5 * _STANDARD_AIR_DENSITY_KG_M3 * profile.cda_m2 * speed * speed
    rolling = profile.crr * profile.mass_kg * _GRAVITY_M_S2
    return (drag + rolling) * speed


@njit(cache=True, nogil=True)
def _pushed_power(flat_power_w: float, power_per_force: float, max_ratio: float,
                  extra_force_n: float) -> tuple[float, float]:
    """抵抗が平地より`extra_force_n`（N。負なら平地より楽）増えたときに、踏みたい出力と実際に踏む出力（W）。JITのループから
    呼ぶので、増えた抵抗1Nあたりの踏み増し`power_per_force`（W/N）と上限倍率`max_ratio`は呼び手が決めて渡す。

    踏みたい出力は、増えた抵抗1Nごとに`power_per_force`のWを平地の出力へ足したもの。坂の重力も
    向かい風の空気抵抗も路面の転がり抵抗も、同じ決まりで踏み増す。抵抗が平地より減る区間（下り・追い風）は平地の出力のまま
    （減らさない）。実際に踏む出力は、踏みたい出力を平地の出力の上限倍率で止めたもの。

    一定出力で計算すると平地20km/hの人が勾配5%で時速4.6km＝押して歩く速度になり現実と合わないため、抵抗に比例して
    踏む量を増やす。足す量を平地の出力に比例させない——比例させると巡航が速い人ほど登りで踏み増し、坂でも平地並みの
    速度を保って所要時間が短く出る。
    """
    desired = flat_power_w + power_per_force * max(extra_force_n, 0.0)
    return desired, min(desired, flat_power_w * max_ratio)


def kickoff_extra_j(profile: RiderProfile, tuning: Tuning) -> float:
    """止まる出来事1回の漕ぎ出しで、平地の出力を越えて踏む体力（J）。止まった所から巡航速度まで、平地の出力の上限倍率
    （`speed.max_climb_power_ratio`）で踏んで加速する前提で、要る運動エネルギー½mv²のうち平地の出力を越えた分
    （1 − 1/上限倍率）。"""
    speed = profile.cruise_speed_ms
    return 0.5 * profile.mass_kg * speed * speed * (1.0 - 1.0 / tuning.value("speed.max_climb_power_ratio"))


def top_speed_kmh(cruise_speed_kmh: float, tuning: Tuning) -> float:
    """区間の速度の上限。下りの上限か、それより速ければ巡航速度。

    下りの上限だけで止めると、それより速い巡航速度を入れた人が平地・無風でも上限で頭打ちになり、
    入れた速度が所要時間に効かない。
    """
    return max(tuning.value("speed.max_descent_kmh"), cruise_speed_kmh)


#: `SegmentSpeedModel`がJITへ渡す、乗り手と較正値の数の並び（1本のfloat32の配列で渡す）。
_RIDER_WEIGHT, _RIDER_FLAT_POWER, _RIDER_BASE_CRR, _RIDER_POWER_PER_FORCE, _RIDER_MAX_RATIO, _RIDER_HALF_CDA, _RIDER_LOWEST, \
    _RIDER_HIGHEST, _RIDER_CRUISE = range(9)


@njit(cache=True, nogil=True)
def _span_static(span_row: np.ndarray, span_grade: np.ndarray, crr: np.ndarray,
                 rider: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """点の間ごとの、風に依らない`(速度に依らない抵抗（転がり＋重力、N）, 平地・基準の路面より増えた重力と転がり抵抗（N）)`。"""
    weight = rider[_RIDER_WEIGHT]
    base_crr = rider[_RIDER_BASE_CRR]
    constant_force = np.empty(len(span_row), dtype=np.float32)
    static_extra = np.empty(len(span_row), dtype=np.float32)
    for i in range(len(span_row)):
        crr_here = crr[span_row[i]]
        gravity = weight * span_grade[i]
        constant_force[i] = crr_here * weight + gravity
        static_extra[i] = gravity + (crr_here - base_crr) * weight
    return constant_force, static_extra


@njit(cache=True, nogil=True)
def _resistance_n(speed: float, constant_force: float, headwind: float, cross_squared: float, drag: float) -> float:
    """速さ`speed`で走るときの抵抗力（N）。空気抵抗は相対風速の大きさ×進行方向の相対風速に比例し（横風は大きさにだけ効く）、
    `constant_force`は速さに依らない抵抗（転がり＋重力）。釣り合いの速さを解くfloat32と、勢いを解くfloat64の両方から呼ぶ。"""
    along = speed + headwind
    return np.sqrt(along * along + cross_squared) * along * drag + constant_force


@njit(cache=True, nogil=True)
def _span_speeds(span_row: np.ndarray, constant_force: np.ndarray, static_extra: np.ndarray, air_extra_n: np.ndarray,
                 headwind_ms: np.ndarray, crosswind_ms: np.ndarray, drag: np.ndarray,
                 rider: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """点の間ごとの`(速度（m/s）, 実際に踏む出力（W）)`。踏む出力は`_pushed_power`の決まり、速度は走行方程式
    `P = 抵抗力(v) × v`を二分法で解いたもの（3次方程式。ニュートン法は抵抗力が0を跨ぐ下り坂で発散しうるため、区間を
    確実に狭める方を採る）。`drag`は区間の行ごとの空気抵抗の係数 ½ρCdA。

    **演算はすべてfloat32で、1つずつ丸める**（numbaは`fastmath`を立てなければ演算をまとめない）。float32の有効桁は
    7桁で、二分法が詰める幅（0.003m/s）より4桁細かい。"""
    flat_power = rider[_RIDER_FLAT_POWER]
    per_force = rider[_RIDER_POWER_PER_FORCE]
    max_ratio = rider[_RIDER_MAX_RATIO]
    lowest = rider[_RIDER_LOWEST]
    highest = rider[_RIDER_HIGHEST]
    half = np.float32(0.5)
    spans = len(span_row)
    # 区間の行の風を点の間へ配るループと、解くループを分ける——解くループが並びを順に読むだけになり、CPUが複数の点の間を
    # まとめて計算できる（行を引いて読むと、まとめられず数倍遅い）。
    powers = np.empty(spans, dtype=np.float32)
    headwind = np.empty(spans, dtype=np.float32)
    cross_squared = np.empty(spans, dtype=np.float32)
    span_drag = np.empty(spans, dtype=np.float32)
    for i in range(spans):
        row = span_row[i]
        powers[i] = _pushed_power(flat_power, per_force, max_ratio, static_extra[i] + air_extra_n[row])[1]
        headwind[i] = headwind_ms[row]
        cross_squared[i] = crosswind_ms[row] * crosswind_ms[row]
        span_drag[i] = drag[row]
    speeds = np.empty(spans, dtype=np.float32)
    for i in range(spans):
        low = lowest
        high = highest
        for _ in range(_SPEED_SOLVE_ITERATIONS):
            middle = (low + high) * half
            required = _resistance_n(middle, constant_force[i], headwind[i], cross_squared[i], span_drag[i]) * middle
            # 必要な出力が持っている出力を超えるなら、その速度は出せない（上限を下げる）。NaNは超えない側へ倒す。
            if required > powers[i]:
                high = middle
            else:
                low = middle
        speeds[i] = (low + high) * half
    return speeds, powers


#: 釣り合いの速さに着いたとみなす差（m/s）。速さが釣り合いの速さへ近づくのは漸近なので、この差まで近づいたら着いたとし、
#: 点の間の残りを釣り合いの速さで走る。二分法が詰める幅（約0.003m/s）より広くとり、着く手前で力の符号が変わらないようにする。
_CARRY_SETTLED_MS = 0.01
#: 力を運動エネルギーの1次式とみなして解く1つの刻みで、速さを変える幅の上限（m/s）。出力÷速さの項は速さの変わり方が大きいほど
#: 1次式から外れるので、速さの差が大きい所（急な下りから登りへ・押して歩く速さからの加速）はこの幅ずつに刻んで解く。
_CARRY_SPEED_STEP_MS = 1.0


@njit(cache=True, nogil=True)
def _net_force(speed: float, power: float, constant_force: float, headwind: float, cross_squared: float,
               drag: float) -> float:
    """速さ`speed`で出力`power`を出したときの、進む向きの正味の力（N）。正なら加速し、負なら減速する。"""
    return power / speed - _resistance_n(speed, constant_force, headwind, cross_squared, drag)


@njit(cache=True, nogil=True)
def _carry_piece(speed: float, target: float, length: float, power: float, constant_force: float, headwind: float,
                 cross_squared: float, drag: float, mass_kg: float) -> tuple[float, float, float]:
    """出力`power`で、速さ`speed`から`target`へ向かって最長`length`進む。`(進んだ道のり, かかった秒, 終わりの速さ)`。

    運動エネルギー e = ½v² の道のりあたりの変化 m·de/ds = 正味の力 を、2つの速さで力を e の1次式とみなして解く。1次式なら力は
    道のりに沿って指数で変わり（f(s) = f0·exp(k·s/m)）、`target`に着く道のりは対数で出る。秒は、始まり・中ほど・終わりの速さの
    逆数をシンプソンの式で積む（中ほどの指数は、終わりの指数の平方根）。ライブラリの数値積分（scipy の`solve_ivp`等）は JIT の
    ループの中で点の間ごとに呼べないので、閉じた形で解く。"""
    e0 = 0.5 * speed * speed
    et = 0.5 * target * target
    f0 = _net_force(speed, power, constant_force, headwind, cross_squared, drag)
    ft = _net_force(target, power, constant_force, headwind, cross_squared, drag)
    ratio = ft / f0
    slope = (ft - f0) / (et - e0)
    if 0.0 < ratio < 1.0:
        growth = np.exp(slope * length / mass_kg)
        if growth <= ratio:  # `length`の中で`target`に着く
            run = mass_kg / slope * np.log(ratio)
            growth = ratio
            end = target
        else:
            run = length
            end = np.sqrt(max(2.0 * (e0 + f0 * (growth - 1.0) / slope), 1e-6))
        middle = np.sqrt(max(2.0 * (e0 + f0 * (np.sqrt(growth) - 1.0) / slope), 1e-6))
    else:
        # 2つの速さで力の大きさが減らない（1次式の指数が減る向きにならない）ときは、始まりの力のまま等加速で進む。
        run = min(length, mass_kg * (et - e0) / f0)
        end = target if run < length else np.sqrt(max(2.0 * (e0 + f0 * run / mass_kg), 1e-6))
        middle = np.sqrt(max(2.0 * (e0 + f0 * 0.5 * run / mass_kg), 1e-6))
    return run, run / 6.0 * (1.0 / speed + 4.0 / middle + 1.0 / end), end


# 遷移の数だけ呼ばれるので、呼び出す側へ展開させる。
@njit(cache=True, nogil=True, inline="always")
def _cross_span(speed: float, settled: float, length: float, power: float, flat_power: float, constant_force: float,
                headwind: float, cross_squared: float, drag: float, mass_kg: float) -> tuple[float, float, float]:
    """速さ`speed`で入った点の間`length`を走る。`(走った秒, 踏み増して走った秒, 終わりの速さ)`（float64）。

    今の速さが釣り合いの速さ`settled`より速ければ平地の出力で、遅ければその点の間の出力`power`で、釣り合いの速さへ向かって速さの幅
    `_CARRY_SPEED_STEP_MS`ずつ進み（`_carry_piece`）、着いたら残りを釣り合いの速さで走る。踏み増して走った秒は、その点の間の出力で
    走った秒（平地の出力より踏むのは、出力が平地の出力を越える点の間だけ）。"""
    if abs(speed - settled) <= _CARRY_SETTLED_MS:
        return length / settled, length / settled, settled
    coasting = speed > settled
    final = settled + _CARRY_SETTLED_MS if coasting else settled - _CARRY_SETTLED_MS
    left = length
    moving = 0.0
    while True:
        target = final if abs(speed - final) <= _CARRY_SPEED_STEP_MS else (
            speed - _CARRY_SPEED_STEP_MS if coasting else speed + _CARRY_SPEED_STEP_MS)
        run, spent, speed = _carry_piece(speed, target, left, flat_power if coasting else power, constant_force, headwind,
                                         cross_squared, drag, mass_kg)
        moving += spent
        left -= run
        if left <= 0.0 or target == final and speed == final:
            break
    rest = 0.0
    if left > 0.0:  # 釣り合いの速さに着いた。残りを釣り合いの速さで走る
        speed = settled
        rest = left / settled
    return moving + rest, rest if coasting else moving + rest, speed


@njit(cache=True, nogil=True)
def _carried_spans(start: np.ndarray, span_length: np.ndarray, carries: np.ndarray, constant_force: np.ndarray,
                   speeds: np.ndarray, powers: np.ndarray, headwind_ms: np.ndarray, crosswind_ms: np.ndarray,
                   drag: np.ndarray, rider: np.ndarray, entering_ms: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """点の間ごとの`(走った秒, 踏み増して走った秒, 終わりの速さ)`（秒はfloat64、速さはfloat32）。

    勢いを引き継がない点の間（`carries`が偽）は釣り合いの速さ`speeds`で走り、そこから先の勢いをその速さで始める。`entering_ms`は区間の
    行ごとの、最初の点の間へ入る速さ（NaNなら釣り合いの速さ）。"""
    spans = len(span_length)
    seconds, pushed, leaving = np.empty(spans), np.empty(spans), np.empty(spans, dtype=np.float32)
    mass = np.float64(rider[_RIDER_WEIGHT]) / _GRAVITY_M_S2
    flat_power = np.float64(rider[_RIDER_FLAT_POWER])
    for row in range(len(start) - 1):
        speed: float = np.float64(entering_ms[row])
        for i in range(start[row], start[row + 1]):
            settled = np.float64(speeds[i])
            if not carries[i] and (i > start[row] or np.isnan(speed)):
                speed = settled
            seconds[i], pushed[i], speed = _cross_span(
                speed, settled, np.float64(span_length[i]), np.float64(powers[i]), flat_power, np.float64(constant_force[i]),
                np.float64(headwind_ms[row]), np.float64(crosswind_ms[row]) ** 2, np.float64(drag[row]), mass)
            leaving[i] = speed
    return seconds, pushed, leaving


@njit(cache=True, nogil=True)
def _extra_powers(grade: float, power: float, static_extra: float, crr: float, air_extra_n: float, rider: np.ndarray,
                  weight_exponent: float) -> tuple[float, float, float]:
    """点の間を踏み増して走る1秒に、平地の出力を越えて踏む出力（W）の、重力・空気・転がりの分。

    （その点の間の出力−平地の出力）を、平地より増えた抵抗のうち正のものの比で配る——上限で頭打ちになったときも同じ比。上限で切る前の
    踏みたい出力と平地の出力の比の`weight_exponent`乗を重みとして掛ける（0なら重みを掛けない事実の量）——上限を越えて踏みたい坂ほど重い。"""
    weight = np.float64(rider[_RIDER_WEIGHT])
    flat_power = np.float64(rider[_RIDER_FLAT_POWER])
    gravity = max(weight * grade, 0.0)
    air = max(air_extra_n, 0.0)
    rolling = max((crr - rider[_RIDER_BASE_CRR]) * weight, 0.0)
    total = gravity + air + rolling
    if total <= 0.0:
        return 0.0, 0.0, 0.0
    excess = power - flat_power
    if weight_exponent != 0.0:
        ratio = _pushed_power(flat_power, np.float64(rider[_RIDER_POWER_PER_FORCE]), np.float64(rider[_RIDER_MAX_RATIO]),
                              static_extra + air_extra_n)[0] / flat_power
        # 既定の1乗は累乗を呼ばない（点の間ごとに呼ぶので、累乗の分だけ遅い）。
        excess *= ratio if weight_exponent == 1.0 else ratio ** weight_exponent
    share = excess / total
    return share * gravity, share * air, share * rolling


@njit(cache=True, nogil=True)
def _span_extras(span_row: np.ndarray, span_grade: np.ndarray, powers: np.ndarray, static_extra: np.ndarray, crr: np.ndarray,
                 air_extra_n: np.ndarray, rider: np.ndarray, weight_exponent: float, walking: np.ndarray) -> np.ndarray:
    """点の間ごとの、踏み増して走る1秒の、重力・空気・転がりの分の体力（J。`(点の間の数, 3)`、float64。`_extra_powers`）。

    押して歩く点の間（`walking`が真）は重力の分だけを数える。"""
    extras = np.empty((len(span_row), 3))
    for i in range(len(span_row)):
        row = span_row[i]
        extras[i, 0], extras[i, 1], extras[i, 2] = _extra_powers(
            np.float64(span_grade[i]), np.float64(powers[i]), np.float64(static_extra[i]), np.float64(crr[row]),
            np.float64(air_extra_n[row]), rider, weight_exponent)
        if walking[i]:
            extras[i, 1] = extras[i, 2] = 0.0
    return extras


@njit(cache=True, nogil=True)
def _span_work(span_row: np.ndarray, pushed_seconds: np.ndarray, extras: np.ndarray, rows: int) -> np.ndarray:
    """平地の出力を越えて踏んだ体力（J）を、区間の行ごとに重力・空気・転がりの分へ足す（`(3, 行数)`、float64）。

    点の間ごとの体力は、踏み増して走る1秒の体力（`_span_extras`）× 踏み増して走った秒（`_carried_spans`）。"""
    work = np.zeros((3, rows))
    for i in range(len(span_row)):
        for part in range(3):
            work[part, span_row[i]] += extras[i, part] * pushed_seconds[i]
    return work


@njit(cache=True, nogil=True)
def _joined_changes(indptr: np.ndarray, target_state: np.ndarray, joined: np.ndarray, row_of_state: np.ndarray,
                    leaving_ms: np.ndarray, start: np.ndarray, joins: np.ndarray, span_length: np.ndarray,
                    constant_force: np.ndarray, speeds: np.ndarray, powers: np.ndarray, headwind_ms: np.ndarray,
                    crosswind_ms: np.ndarray, drag: np.ndarray, rider: np.ndarray, extras: np.ndarray, seconds: np.ndarray,
                    pushed: np.ndarray, leaving: np.ndarray) -> np.ndarray:
    """遷移ごとの、遷移先の区間へ遷移元の終わりの速さ`leaving_ms`で入ったときの、釣り合いの速さで入ったとき（点の間ごとの`seconds`・
    `pushed`・`leaving`）との差: `(走った秒, 重力・空気・転がりの体力)`（`(4, 遷移の数)`、float32）。体力は、踏み増して走る1秒の体力
    `extras`（`_span_extras`）× 踏み増して走った秒の差。

    終わりの速さが同じになった点の間から先は、同じ走りになるので解かない。"""
    changes = np.zeros((4, len(target_state)), dtype=np.float32)
    mass = np.float64(rider[_RIDER_WEIGHT]) / _GRAVITY_M_S2
    flat_power = np.float64(rider[_RIDER_FLAT_POWER])
    for state in range(len(indptr) - 1):
        entering = np.float64(leaving_ms[row_of_state[state]])
        if np.isnan(entering):
            continue
        for turn in range(indptr[state], indptr[state + 1]):
            row = row_of_state[target_state[turn]]
            if not joined[turn] or not joins[row]:
                continue
            speed: float = entering
            moved, gravity, air, rolling = 0.0, 0.0, 0.0, 0.0
            for i in range(start[row], start[row + 1]):
                spent, pushing, speed = _cross_span(
                    speed, np.float64(speeds[i]), np.float64(span_length[i]), np.float64(powers[i]), flat_power,
                    np.float64(constant_force[i]), np.float64(headwind_ms[row]), np.float64(crosswind_ms[row]) ** 2,
                    np.float64(drag[row]), mass)
                moved += spent - seconds[i]
                more = pushing - pushed[i]
                gravity += extras[i, 0] * more
                air += extras[i, 1] * more
                rolling += extras[i, 2] * more
                if np.float32(speed) == leaving[i]:
                    break
            changes[0, turn], changes[1, turn], changes[2, turn], changes[3, turn] = moved, gravity, air, rolling
    return changes


@dataclass(frozen=True)
class SegmentRide:
    """区間ごとの走行時間（秒）と、平地の出力を越えて踏んだ体力（J）の費目ごとの内訳（重力・空気・転がりと、止まる出来事の
    漕ぎ出しの慣性。4つの和が越えて踏んだ体力の全部）。"""

    seconds: np.ndarray  # float64
    gravity_extra_j: np.ndarray
    air_extra_j: np.ndarray
    rolling_extra_j: np.ndarray
    inertia_extra_j: np.ndarray


@dataclass(frozen=True)
class Joins:
    """区間から次の区間への遷移の並び。状態`s`の遷移は`indptr[s]:indptr[s + 1]`で、`target_state`が遷移先の状態、`row_of_state`が状態の
    区間の行。`joined`が偽の遷移（その場の折り返し）は、向きが逆になるので勢いを引き継がない。"""

    indptr: np.ndarray
    target_state: np.ndarray
    joined: np.ndarray
    row_of_state: np.ndarray


class SegmentSpeedModel:
    """区間ごとの走行モデルのうち、天気に依らない部分（断面の点の間・区間の標高の気圧・路面・乗り手と較正値）を先に1回だけ
    揃えたもの。風の成分と気温を渡すたびに、点の間ごとに速さを解いて区間の秒へ足す。

    レグごとに変わるのは風と気温だけなので、ルート生成は探索範囲に1回作ってレグの数だけ解く。
    較正値は作るときに渡す。**配列はすべて区間の行の数で渡す**——長さの違う配列を区間の番号で
    読み違えないよう、揃っていることをここで確かめる。
    """

    def __init__(self, profile: RiderProfile, spans: ProfileSpans, distance_m: np.ndarray,
                 crr: np.ndarray, kickoffs: np.ndarray, tuning: Tuning, walking: np.ndarray | None = None,
                 carrying: np.ndarray | None = None) -> None:
        """`spans`は区間の行ごとの点の間（`domain/elevation_profile.py: profile_spans`）、`distance_m`は区間の長さ、`crr`は
        区間ごとの転がり抵抗（`crr_for_surface`）、`kickoffs`は区間の止まる出来事の漕ぎ出しの回数（`domain/traffic.py: StopEvent.kickoffs`の和）、
        `walking`・`carrying`は区間ごとの押して歩くか・担いで運ぶか（Noneならどの区間も当たらない）。"""
        shape = np.shape(distance_m)
        walking_rows, carrying_rows = (np.zeros(shape, dtype=np.bool_) if rows is None else np.asarray(rows, dtype=np.bool_)
                                       for rows in (walking, carrying))
        mismatched = {name: np.shape(array) for name, array in (
            ("crr", crr), ("kickoffs", kickoffs), ("walking", walking_rows), ("carrying", carrying_rows),
            ("spans.start", spans.start), ("spans.count", spans.count), ("spans.unknown_m", spans.unknown_m),
        ) if np.shape(array) != shape}
        if mismatched:
            raise ValueError(f"区間の配列の長さが揃っていません distance_m={shape} {mismatched}")
        distance = kernel_array(distance_m, np.float64)
        #: 区間の行ごとの長さ（m、float64）。
        self.distance_m = distance
        #: 区間の行ごとの標高の無い長さ（m）。全体の分布で埋めて走る（所要時間の欠けの割合が読む）。
        self.unknown_m = np.asarray(spans.unknown_m, dtype=np.float64)
        span_row, span_length, span_grade, carries = spans.flat()
        start = np.append(0, np.cumsum(spans.count, dtype=np.int64))
        crr = kernel_array(crr, np.float32)
        # 区間の行の気圧は、断面の値のある点の標高の平均から出す。値のある点が無い行は海面（0m）とする。
        row_elevation = np.asarray(spans.mean_elevation_m, dtype=np.float64)
        pressure_kpa = _air_pressure_kpa(np.where(np.isnan(row_elevation), 0.0, row_elevation))
        # 体力と漕ぎ出しが負・無限大にならない値だけで解く（上限倍率が1未満だと平地の出力を越えた分が負になる）。
        require_tuning({"speed.mass_kg": profile.mass_kg}, profile.mass_kg > 0, "0より大きい")
        power_per_force = tuning.checked("speed.extra_power_per_force", lambda v: v >= 0, "0以上")
        max_ratio = tuning.checked("speed.max_climb_power_ratio", lambda v: v >= 1, "1以上")
        walking_kmh = tuning.checked("speed.walking_kmh", lambda v: v > 0, "0より大きい")
        carrying_kmh = tuning.checked("speed.carrying_kmh", lambda v: v > 0, "0より大きい")
        self._kickoff_extra_j = kickoff_extra_j(profile, tuning)
        #: 平地・無風の巡航速度のホイール出力（W）。体力を秒へ換算する基準（`domain/ledger_costs.py`）。
        self.flat_power_w = wheel_power_w(profile)
        require_tuning({"speed.cda_m2": profile.cda_m2, BASE_CRR_ID: profile.crr, "speed.mass_kg": profile.mass_kg},
                       self.flat_power_w > 0, "巡航速度で平地の出力が0より大きくなる組")
        rider = np.empty(9, dtype=np.float32)
        rider[_RIDER_WEIGHT] = profile.mass_kg * _GRAVITY_M_S2
        rider[_RIDER_FLAT_POWER] = self.flat_power_w
        rider[_RIDER_BASE_CRR] = profile.crr
        # 1Nあたりの踏み増しを巡航速度（m/s）で止める。踏みたい出力が、その条件で巡航速度を保つ出力（平地の出力＋巡航速度×
        # 増えた抵抗）を越えない——越えると、巡航の遅い人が登りや向かい風で巡航より速く走る。
        rider[_RIDER_POWER_PER_FORCE] = min(power_per_force, profile.cruise_speed_ms)
        rider[_RIDER_MAX_RATIO] = max_ratio
        rider[_RIDER_HALF_CDA] = 0.5 * profile.cda_m2
        rider[_RIDER_LOWEST] = kmh_to_ms(walking_kmh)
        rider[_RIDER_HIGHEST] = kmh_to_ms(top_speed_kmh(profile.cruise_speed_kmh, tuning))
        rider[_RIDER_CRUISE] = profile.cruise_speed_ms
        self._rider = rider
        constant_force, static_extra = _span_static(span_row, span_grade, crr, rider)
        # 区間の行ごとの、押して歩く速さ（m/s。走る行は0）。
        foot_speed_rows = np.where(carrying_rows, np.float32(kmh_to_ms(carrying_kmh)),
                                   np.where(walking_rows, rider[_RIDER_LOWEST], np.float32(0.0)))
        #: 区間の行ごとの、自転車を降りて進む（押して歩く・担いで運ぶ）か。
        self.on_foot = foot_speed_rows > 0
        #: 区間の行ごとの、数える止まる出来事の漕ぎ出しの回数（押して歩く区間は0）。
        self.kickoffs = np.where(self.on_foot, 0.0, np.asarray(kickoffs, dtype=np.float64))
        foot_speed = foot_speed_rows[span_row]
        # 標高の無い所のある区間は、前後の区間とも勢いをつながない（標高の無い長さは、道の上の位置を持たない坂で別に走る）。降りて進む区間も
        # つながない（決まった速さで進み、乗り直しは、降りて乗る出来事の漕ぎ出しが数える）。
        self._spans = _Spans(start, span_row, span_length, span_grade, carries & (foot_speed == 0), constant_force, static_extra,
                             crr, self.kickoffs, pressure_kpa, (self.unknown_m == 0) & (np.asarray(spans.count) > 0) & ~self.on_foot, foot_speed)

    def travel_seconds(self, headwind_ms: np.ndarray, crosswind_ms: np.ndarray, temperature_c: np.ndarray) -> np.ndarray:
        """区間ごとの走行時間（秒、float64）。`headwind_ms`は進行方向への向かい風成分（正が向かい風）、`crosswind_ms`は横成分、
        `temperature_c`は気温（℃。予報を使わない計算は`STANDARD_TEMPERATURE_C`）。"""
        return self._solve(self._spans, headwind_ms, crosswind_ms, temperature_c).row_seconds(self._spans)

    def ride(self, headwind_ms: np.ndarray, crosswind_ms: np.ndarray, temperature_c: np.ndarray, weight_exponent: float,
             rows: np.ndarray | None = None, entering_ms: np.ndarray | None = None) -> SegmentRide:
        """区間ごとの走行時間と、平地の出力を越えて踏んだ体力の費目ごとの内訳。体力には、点の間ごとに踏みたい出力（上限で切る前）
        と平地の出力の比の`weight_exponent`乗の重みを掛ける（0なら事実の量そのもの。重みを掛けると内訳はJではなく重みを掛けた
        量）。漕ぎ出しは上限の出力で踏むので、重みは上限の比の`weight_exponent`乗（`kickoff_effort_j`）。

        `rows`（区間の行。重なってよい）を渡すとその行の点の間だけを解き、風の成分と気温も返す配列も`rows`の並びになる——経路の
        数百行を読むのに道路網の全部を解かない。`entering_ms`は区間へ入る速さ（`leaving_ms`。NaNなら釣り合いの速さで、省けば全部がそう）。"""
        spans = self._spans if rows is None else self._spans_of(np.asarray(rows, dtype=np.int64))
        solved = self._solve(spans, headwind_ms, crosswind_ms, temperature_c, entering_ms)
        return self._ridden(spans, solved, self._extras(spans, solved, weight_exponent), weight_exponent)

    def leaving_ms(self, headwind_ms: np.ndarray, crosswind_ms: np.ndarray, temperature_c: np.ndarray, rows: np.ndarray) -> np.ndarray:
        """区間の行`rows`へ釣り合いの速さで入って、走り終えたときの速さ（m/s）。次の区間へ勢いをつながない区間はNaN。"""
        spans = self._spans_of(np.asarray(rows, dtype=np.int64))
        return self._solve(spans, headwind_ms, crosswind_ms, temperature_c).leaving_ms(spans)

    def ride_joined(self, headwind_ms: np.ndarray, crosswind_ms: np.ndarray, temperature_c: np.ndarray, weight_exponent: float,
                    joins: Joins) -> tuple[SegmentRide, SegmentRide]:
        """全区間を釣り合いの速さで入って走ったもの（`ride`）と、遷移ごとの、遷移元の区間の終わりの速さ（`leaving_ms`）で遷移先の区間へ入った
        ときの差（足すと、`ride`へその速さを`entering_ms`で渡したものになる）。"""
        spans = self._spans
        solved = self._solve(spans, headwind_ms, crosswind_ms, temperature_c)
        extras = self._extras(spans, solved, weight_exponent)
        changes = _joined_changes(
            kernel_array(joins.indptr, np.int64), kernel_array(joins.target_state, SEARCH_INDEX_DTYPE),
            kernel_array(joins.joined, np.bool_), kernel_array(joins.row_of_state, np.int64), solved.leaving_ms(spans), spans.start,
            spans.joins, spans.length, spans.constant_force, solved.speeds, solved.powers, solved.headwind, solved.cross, solved.drag,
            self._rider, extras, solved.seconds, solved.pushed, solved.leaving)
        return (self._ridden(spans, solved, extras, weight_exponent),
                SegmentRide(seconds=changes[0], gravity_extra_j=changes[1], air_extra_j=changes[2], rolling_extra_j=changes[3],
                            inertia_extra_j=np.broadcast_to(np.float32(0.0), changes.shape[1:])))

    def _extras(self, spans: "_Spans", solved: "_Solved", weight_exponent: float) -> np.ndarray:
        return _span_extras(spans.row, spans.grade, solved.powers, spans.static_extra, spans.crr, solved.air_extra_n, self._rider,
                            float(weight_exponent), spans.walking)

    def _ridden(self, spans: "_Spans", solved: "_Solved", extras: np.ndarray, weight_exponent: float) -> SegmentRide:
        work = _span_work(spans.row, solved.pushed, extras, spans.rows)
        return SegmentRide(seconds=solved.row_seconds(spans),
                           gravity_extra_j=work[0], air_extra_j=work[1], rolling_extra_j=work[2],
                           inertia_extra_j=spans.kickoffs * self.kickoff_effort_j(weight_exponent))

    def _spans_of(self, rows: np.ndarray) -> "_Spans":
        """行`rows`の点の間だけを抜き出し、点の間の行を`rows`の中の位置へ付け替えたもの。"""
        spans = self._spans
        counts = spans.start[rows + 1] - spans.start[rows]
        position, taken = range_members(spans.start[rows], counts)
        return _Spans(np.append(0, np.cumsum(counts)), position.astype(np.int32), spans.length[taken], spans.grade[taken],
                      spans.carries[taken], spans.constant_force[taken], spans.static_extra[taken], spans.crr[rows],
                      spans.kickoffs[rows], spans.pressure_kpa[rows], spans.joins[rows], spans.foot_speed[taken])

    def kickoff_effort_j(self, weight_exponent: float) -> float:
        """止まる出来事1回の漕ぎ出しの体力（J）に、上限の出力と平地の出力の比の`weight_exponent`乗の重みを掛けたもの（曲がる所の
        漕ぎ出しも同じ換算）。"""
        return self._kickoff_extra_j * float(self._rider[_RIDER_MAX_RATIO]) ** weight_exponent

    def _solve(self, spans: "_Spans", headwind_ms: np.ndarray, crosswind_ms: np.ndarray, temperature_c: np.ndarray,
               entering_ms: np.ndarray | None = None) -> "_Solved":
        """`spans`の点の間を、区間の行ごとの風の成分・気温と、入る速さ`entering_ms`（`ride`）で解く。"""
        headwind = kernel_array(headwind_ms, np.float32)
        cross = kernel_array(crosswind_ms, np.float32)
        temperature = np.asarray(temperature_c, dtype=np.float64)
        entering = np.full(spans.rows, np.nan, dtype=np.float32) if entering_ms is None else kernel_array(entering_ms, np.float32)
        mismatched = {name: array.shape for name, array in (
            ("headwind_ms", headwind), ("crosswind_ms", cross), ("temperature_c", temperature), ("entering_ms", entering))
            if array.shape != (spans.rows,)}
        if mismatched:
            raise ValueError(f"区間の配列の長さが揃っていません 区間={spans.rows} {mismatched}")
        drag = kernel_array(self._rider[_RIDER_HALF_CDA] * _air_density_kg_m3(spans.pressure_kpa, temperature), np.float32)
        # 向かい風で増えた空気抵抗（N）は、風の材料と同じ式を巡航速度で測る——速さに依らない基準で測り、踏む出力が解く
        # 速さに依らないようにする。
        air_extra_n = kernel_array(drag * drag_increases_m2_s2(headwind, cross, self._rider[_RIDER_CRUISE]), np.float32)
        speeds, powers = _span_speeds(spans.row, spans.constant_force, spans.static_extra, air_extra_n, headwind, cross,
                                      drag, self._rider)
        # 押して歩く点の間は、勢いを引き継がずに（`carries`が偽）押して歩く速さで進む。
        walking = spans.walking
        ridden = speeds[walking]
        speeds[walking] = spans.foot_speed[walking]
        seconds, pushed, leaving = _carried_spans(
            spans.start, spans.length, spans.carries, spans.constant_force, speeds, powers, headwind, cross, drag, self._rider,
            np.where(spans.joins, entering, np.float32(np.nan)))
        pushed[walking] = spans.length[walking] / ridden
        return _Solved(seconds, pushed, leaving, speeds, powers, air_extra_n, headwind, cross, drag)


@dataclass(frozen=True)
class _Solved:
    """解いた走り。点の間ごとの、走った秒・踏み増して走った秒・終わりの速さ・釣り合いの速さ・踏む出力と、区間の行ごとの、向かい風で増えた
    空気抵抗（N）・風の成分・空気抵抗の係数。押して歩く点の間の踏み増して走った秒と踏む出力は、その点の間を自転車で上ったときのもの
    （体力を数えるためで、秒は歩く速さ）。"""

    seconds: np.ndarray
    pushed: np.ndarray
    leaving: np.ndarray
    speeds: np.ndarray
    powers: np.ndarray
    air_extra_n: np.ndarray
    headwind: np.ndarray
    cross: np.ndarray
    drag: np.ndarray

    def row_seconds(self, spans: "_Spans") -> np.ndarray:
        return np.bincount(spans.row, weights=self.seconds, minlength=spans.rows)

    def leaving_ms(self, spans: "_Spans") -> np.ndarray:
        """区間の行ごとの終わりの速さ。次の区間へ勢いをつながない区間はNaN。"""
        found = np.full(spans.rows, np.nan, dtype=np.float32)
        found[spans.joins] = self.leaving[spans.start[1:][spans.joins] - 1]
        return found


@dataclass(frozen=True)
class _Spans:
    """解く点の間の並び（区間の行`r`の点の間は`start[r]:start[r + 1]`。`row`は点の間ごとの行）と、区間の行ごとの路面・漕ぎ出しの回数・気圧
    （kPa）・前後の区間と勢いをつなぐかと、点の間ごとの押して歩く速さ。"""

    start: np.ndarray  # int64、行の数＋1
    row: np.ndarray
    length: np.ndarray
    grade: np.ndarray
    carries: np.ndarray  # bool、前の点の間から勢いを引き継ぐか（`ProfileSpans.carries`。押して歩く点の間は偽）
    constant_force: np.ndarray
    static_extra: np.ndarray
    crr: np.ndarray
    kickoffs: np.ndarray
    pressure_kpa: np.ndarray
    joins: np.ndarray  # bool
    foot_speed: np.ndarray  # float32、点の間ごとの押して歩く速さ（m/s。走る点の間は0）

    @property
    def rows(self) -> int:
        return len(self.crr)

    @cached_property
    def walking(self) -> np.ndarray:
        """点の間ごとの押して歩くか（風・気温を変えて解くたびに読むので、1回だけ求める）。"""
        return self.foot_speed > 0

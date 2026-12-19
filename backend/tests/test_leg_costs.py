"""`domain/leg_costs.py`——探索範囲の材料の表・費用の軸の定義・0次フィルタ・風から、レグ（時刻・向き）ごとに区間の所要時間と
探索のコスト、区間の表示が読む値を合成する`LegCostComposer`。

入口は`LegCostComposer`（`compose`・`values_at_rows`・`missing_travel_data_share`・`to_full_row_order`・
`lazy_rows`）。材料の表は架空の材料で組む。

ここで見ないもの:
- 勾配・風・路面から速度を解く走行モデルそのもの → `test_cycling_speed.py`
- 費目ごとの代償の秒の式 → `test_ledger_costs.py`
- 風を進行方向の成分へ分けることと、予報の格子点の引き当て → `test_wind.py`
- 合成した配列で探索し、経路の区間を組み立てること → `test_route_generation_behavior.py`
"""

import dataclasses
from datetime import datetime

import numpy as np
import pytest
from numba.core import event

from app.domain.elevation_profile import profile_spans
from app.domain import leg_costs, traffic
from app.domain.attributes import CategoricalColumn
from app.domain.search_materials import SearchMaterials
from app.domain.cost_axes import CostAxisDefinitions
from app.domain.cost_preference import CostPreference
from app.domain.ledger_costs import LedgerParameters
from app.domain.leg_costs import LegCostArrays, LegCostComposer, LegValues, axis_facts
from app.domain.model_settings import ModelSettings
from app.domain.road_network import MaterialFills
from app.domain.map_marks import RideBandRows, ride_band_cost_multiplier
from app.domain.road_avoidance import AvoidanceLevel, level_multipliers, road_avoidance_masks
from app.domain.road_classes import EMPTY_ROAD_CLASSES, class_labels, class_material_id
from app.domain.wind_height import WindHeights
from app.domain.material_catalog import MATERIAL_CATALOG
from app.domain.route import AxisFact
from tests.weather_forecast import weather_forecast
from tests.cost_axes_fixture import BAD_AXIS, GRAVEL_BURDEN, cost_axes
from tests.route_world import BAD_MATERIAL
from tests.road_class_fixture import classification, road_classes
from tests.profile_fixture import grade_spans, profiles
from tests.tuning_fixture import TUNED

START = datetime(2026, 10, 3, 9, 0)
CRUISE_KMH = 20.0
#: 段→避け方の倍率と、走りたい帯の倍率（テストの較正値から本番の関数で導く）。
MULTIPLIERS = level_multipliers(TUNED)
AVOID, PREFER = MULTIPLIERS["avoid"], MULTIPLIERS["prefer"]
RIDE_BAND = ride_band_cost_multiplier(TUNED)
SURFACE = "class:rolling"
STOP_DENSITY = dict(zip(leg_costs.POI_COUNT_KINDS, leg_costs.stop_count_material_ids(), strict=True))
NORTH, SOUTH = 0.0, 180.0
#: 費目の帳簿の式の係数。`strength`は代償の全体に掛ける強さ。つまみを無効にすると、どの軸も数えず費用は所要時間そのもの。
STRENGTH = LedgerParameters(strength=0.5, multipliers={}, effort_alpha=1.0, burden_seconds_per_km=100.0,
                            effort_weight_exponent=0.0, counts=CostPreference().counts)
NO_PENALTY = dataclasses.replace(STRENGTH, strength=0.0, counts=CostPreference(strength=0.0).counts)

#: 取込の範囲全体の分布を持たない（欠けた材料は今までどおり0の扱い）。
NO_FILLS = MaterialFills(numeric_means={})
#: 道のストレスの軸の材料の欠けを埋める重さ（`VIBRATION_AXES`の軸。材料の無い道は無い）。
NO_BURDEN_FILLS = {"vibration": 0.0}

VIBRATION_AXES = cost_axes(burden={"vibration": GRAVEL_BURDEN})

def _column(values, n: int) -> np.ndarray:
    return np.asarray(values if isinstance(values, (list, tuple, np.ndarray)) else [values] * n, dtype=float)


def _matrix(n: int, *, distance=1000.0, gradient=0.0, bearing=NORTH, surface="paved",
            materials: dict | None = None, categories: dict | None = None, mid_lat=35.0,
            landcover_filled=False) -> SearchMaterials:
    """`n`区間の材料の表。引数は全区間に同じ値か、区間ごとの並び。停止の密度は`materials`で渡さなければ0。
    `landcover_filled`は、土地被覆の割合が欠けて埋めた値で風の高さの倍率を求めた区間。"""
    materials = {**dict.fromkeys(STOP_DENSITY.values(), 0.0), **(materials or {})}
    categories = {SURFACE: [surface] * n if isinstance(surface, str) else surface, **(categories or {})}
    return SearchMaterials(
        distance_m=_column(distance, n), bearing_deg=_column(bearing, n), hard_filtered=np.zeros(n, dtype=bool), road_classes={},
        mid_lat=_column(mid_lat, n), mid_lon=np.full(n, 139.0),
        material_ids=list(materials), material_values=np.stack([_column(v, n) for v in materials.values()]),
        categorical_material_ids=list(categories),
        categorical_material_columns=[CategoricalColumn.encode(v) for v in categories.values()],
        elevation_spans=grade_spans(_column(gradient, n), _column(distance, n)),
        # 予報の風をそのまま乗り手の風として解く（高さの換算は`test_wind_height.py`）。
        wind_heights=WindHeights(lambda _grid: np.ones((n, 2)), np.arange(n),
                                 lambda: _column(landcover_filled, n).astype(bool)),
    )


#: 無風の予報（格子点1つ・2時刻）。
CALM_SERIES = weather_forecast(START, [0.0, 0.0])


def _composer(matrix: SearchMaterials, *, levels: list[AvoidanceLevel] | None = None, series=CALM_SERIES, lazy=None,
              fills=NO_FILLS, burden_fills=NO_BURDEN_FILLS, axes: CostAxisDefinitions | None = None,
              parameters=NO_PENALTY, on_band: list[bool] | None = None) -> LegCostComposer:
    """`levels`は区間ごとの避け方の段（区間ごとに、その段の行に当たる区分を置く）、`on_band`は区間ごとに走りたい帯に当たるか。"""
    n = len(matrix.distance_m)
    levels = ["pass"] * n if levels is None else levels
    masks = road_avoidance_masks({class_material_id("kind"): CategoricalColumn.encode(levels)},
                                 {f"kind.{level}": level for level in levels}, MULTIPLIERS, n)
    return LegCostComposer(
        matrix, masks, series, START, CRUISE_KMH,
        np.arange(n) if lazy is None else np.asarray(lazy), material_fills=fills, burden_fills=burden_fills,
        settings=ModelSettings(TUNED, EMPTY_ROAD_CLASSES, cost_axes() if axes is None else axes), parameters=parameters,
        ride_bands=RideBandRows(hits=np.array([[False] * n if on_band is None else on_band]), multiplier=RIDE_BAND),
    )


def _snapshot(matrix, **kwargs):
    return _composer(matrix, **kwargs).compose("leg", 0.0, +1)


def _shown(matrix, **kwargs) -> tuple[LegCostArrays, LegValues]:
    """`_snapshot`のレグと、その全区間の表示の値（区間の表示と同じく、レグのビンの時刻で合成し直したもの）。"""
    composer = _composer(matrix, **kwargs)
    leg = composer.compose("leg", 0.0, +1)
    return leg, composer.values_at_rows(np.arange(len(matrix.distance_m)), leg.bin_times[0], None)


# --- 所要時間 -------------------------------------------------------------


def test_the_travel_time_runs_the_points_of_the_road_profile_not_its_average_grade():
    """所要時間は行列の区間の断面を点の間ごとに走る。600mで18m登って18m下る道は、平均勾配は平地と同じ0%でも、
    平地より時間がかかる（勾配の材料の平均を読むと同じ時間になる）。"""
    matrix = dataclasses.replace(_matrix(2, distance=600.0), elevation_spans=profile_spans(
        profiles([0.0, 18.0, 0.0], [0.0, 0.0, 0.0]), np.full(2, 600.0)))

    up_and_down, flat = _snapshot(matrix).travel_seconds_lazy

    assert up_and_down > flat * 1.1


def test_the_ledger_formula_adds_the_penalty_of_each_road_to_its_travel_time():
    """費用 ＝ 所要時間 ＋ つまみ × 代償（平らな舗装の道は代償0、砂利の道は道のストレスの分だけ高い）。所要時間は強さに
    依らない。"""
    matrix = _matrix(2, distance=1000.0, categories={"class:surface_estimate": ["paved", "gravel"]})

    leg = _snapshot(matrix, axes=VIBRATION_AXES, parameters=STRENGTH)
    plain = _snapshot(matrix, axes=VIBRATION_AXES)

    assert leg.travel_seconds_lazy.tolist() == pytest.approx(plain.travel_seconds_lazy.tolist())
    assert (leg.cost_lazy - leg.travel_seconds_lazy).tolist() == pytest.approx([0.0, 0.5 * 100.0 * 1.0 * 1.0])


def test_a_segment_without_a_stop_count_waits_the_mean_of_the_whole_network():
    """停止要因の数の無い区間は、取込の範囲全体の平均の密度で待つ（0とみなすと、数の無い道が止まらない速い道に見える）。"""
    fills = MaterialFills(numeric_means={STOP_DENSITY["signal"]: 2.0})
    leg = _snapshot(_matrix(3, distance=500.0, materials={STOP_DENSITY["signal"]: [2.0, np.nan, 0.0]}), fills=fills)

    assert leg.travel_seconds_lazy[1] == pytest.approx(leg.travel_seconds_lazy[0])
    assert leg.travel_seconds_lazy[1] > leg.travel_seconds_lazy[2]


def test_each_stop_on_a_segment_adds_its_share_of_the_wait():
    """2回/kmの信号がある500mの区間は、信号1回ぶん、止まる割合 × 止まったときの待ちを足す。密度の値が無い区間は待たない。"""
    leg = _snapshot(_matrix(3, distance=500.0, materials={STOP_DENSITY["signal"]: [2.0, 0.0, np.nan]}))

    assert leg.travel_seconds_lazy[0] - leg.travel_seconds_lazy[1] == pytest.approx(
        traffic.stop_event("stop", "signal", TUNED).expected_seconds)
    assert leg.travel_seconds_lazy[2] == leg.travel_seconds_lazy[1]


def test_an_excluded_segment_cannot_be_passed():
    leg = _snapshot(_matrix(2), parameters=STRENGTH, levels=["exclude", "pass"])

    assert np.isinf(leg.travel_seconds_lazy[0]) and np.isinf(leg.cost_lazy[0])
    assert np.isfinite(leg.cost_lazy[1])


def test_the_avoidance_multiplier_scales_only_the_travel_time_in_the_cost():
    """避け方の倍率は費用の中の所要時間にだけ掛かり、代償（道のストレス）にも予想の所要時間にも掛からない。代償に掛かると、
    負荷の大きい道ほど「好む」で大きく割り引かれ、避ける・好むの強さが道の負荷で変わる。所要時間に混ざると、避けた道・好む道を
    通った候補の所要時間と到着の予想が延び縮みする。区間の内訳の避け方の秒も、所要時間に倍率を掛けた分だけ。"""
    matrix = _matrix(3, categories={"class:surface_estimate": ["gravel"] * 3})
    scales = [AVOID, 1.0, PREFER]

    leg, shown = _shown(matrix, levels=["avoid", "pass", "prefer"], axes=VIBRATION_AXES, parameters=STRENGTH)

    travel = leg.travel_seconds_lazy[1]
    penalty = 0.5 * 100.0 * 1.0  # つまみ × β × 重さ × km
    assert leg.travel_seconds_lazy.tolist() == pytest.approx([travel] * 3)
    assert leg.cost_lazy.tolist() == pytest.approx([scale * travel + penalty for scale in scales])
    assert shown.avoided_seconds.tolist() == pytest.approx([(AVOID - 1.0) * travel, 0.0, 0.0])
    assert shown.preferred_seconds.tolist() == pytest.approx([0.0, 0.0, (PREFER - 1.0) * travel])


def test_the_ride_band_multiplier_scales_the_whole_cost_but_not_the_travel_time():
    """走りたい帯の倍率は、避け方の倍率を掛けた所要時間と代償の和（区間の費用）に掛かり、予想の所要時間には掛からない。区間の内訳の
    帯の秒は、避け方の秒とは別に、その和を帯で下げた分で、所要時間と内訳の和が費用になる。"""
    matrix = _matrix(2, categories={"class:surface_estimate": ["gravel"] * 2})
    leg, shown = _shown(matrix, levels=["avoid", "pass"], on_band=[True, True], axes=VIBRATION_AXES,
                        parameters=STRENGTH)

    travel = leg.travel_seconds_lazy[1]
    penalty = 0.5 * 100.0 * 1.0  # つまみ × β × 重さ × km
    assert leg.travel_seconds_lazy.tolist() == pytest.approx([travel] * 2)
    assert leg.cost_lazy.tolist() == pytest.approx([RIDE_BAND * (AVOID * travel + penalty), RIDE_BAND * (travel + penalty)])
    assert shown.avoided_seconds.tolist() == pytest.approx([(AVOID - 1.0) * travel, 0.0])
    assert shown.ride_band_seconds.tolist() == pytest.approx(
        [(RIDE_BAND - 1.0) * (AVOID * travel + penalty), (RIDE_BAND - 1.0) * (travel + penalty)])


@pytest.mark.parametrize(("values", "expected"), [([np.nan, 0.5], 0.5), ([np.nan, 0.0], None)])
def test_the_fact_of_a_numeric_axis_is_the_value_of_the_road_that_has_it_and_weighs_most(values, expected):
    """数の材料の軸の事実は、材料の値のある区間のうち、その軸の秒に一番効いた区間の値。材料の無い区間の秒は取込の範囲全体の重さの
    平均から出て、その区間に値が無いので、事実にすると負荷の秒を説明しない値（材料の値の平均等）を見せる。値のある区間の秒が
    どれも0なら、事実を出さない。"""
    settings = ModelSettings(TUNED, EMPTY_ROAD_CLASSES, cost_axes(BAD_MATERIAL))
    rows = np.arange(2)
    # 材料の無い区間のほうが重く、値のある区間の秒はその値に比べる（値が0なら秒も0）。
    seconds = np.array([2.0, 2.0 * values[1]])
    facts = axis_facts(settings, {BAD_MATERIAL: np.asarray(values)}, rows, np.full(2, 1000.0), {BAD_AXIS: seconds}, None, 0.0)

    bad = MATERIAL_CATALOG[BAD_MATERIAL]
    assert facts.get(BAD_AXIS) == (None if expected is None else AxisFact(label=bad.label, value=expected, unit=bad.unit))



@pytest.mark.parametrize(("seconds", "distance", "expected"), [
    ([1.0, 2.0], [1000.0, 1000.0], "gravel"), ([1.0, 1.0], [2000.0, 1000.0], "paved")])
def test_the_fact_of_a_class_axis_is_the_class_that_weighs_most_and_on_a_tie_the_longer(seconds, distance, expected):
    """区分で数える軸の事実は、その軸の秒の合計が一番大きい区分の名前で、秒が同じなら長い区分。"""
    surface = road_classes({"surface_estimate": classification({"paved": [], "gravel": []})})
    settings = ModelSettings(TUNED, surface, VIBRATION_AXES)
    column = CategoricalColumn.encode(["paved", "gravel"])
    facts = axis_facts(settings, {"class:surface_estimate": column}, np.arange(2), np.asarray(distance),
                       {"vibration": np.asarray(seconds)}, None, 0.0)

    labels = class_labels(surface.classifications["surface_estimate"])
    assert facts["vibration"] == AxisFact(label=labels[expected], value=None, unit="")


def test_the_facts_of_the_effort_axes_counted_by_number_are_the_ascent_and_the_stops():
    """数で言う体力の軸の事実は、登りと止まる回数。向かい風は事実を出さない。"""
    settings = ModelSettings(TUNED, EMPTY_ROAD_CLASSES, cost_axes())
    seconds = np.ones(1)
    facts = axis_facts(settings, {}, np.arange(1), np.full(1, 1000.0),
                       {"ascent": seconds, "headwind": seconds, "stopping": seconds}, 120.0, 3.0)

    assert {axis_id: fact.value for axis_id, fact in facts.items()} == {"ascent": 120.0, "stopping": 3.0}

# --- 探索の行順 ---------------------------------------------------------------


def test_the_search_order_holds_only_the_segments_on_the_search_graph():
    """同じ2点を結ぶ区間が2本あると、探索のグラフには1本しか載らない（載らない区間は-1・NaN）。"""
    matrix = _matrix(3, distance=[1000.0, 2000.0, 3000.0])
    composer = _composer(matrix, lazy=[2, 0])
    full = _snapshot(matrix).travel_seconds_lazy

    leg = composer.compose("leg", 0.0, +1)

    assert leg.travel_seconds_lazy.tolist() == full[[2, 0]].tolist()
    assert composer.lazy_rows(np.arange(3)).tolist() == [1, -1, 0]
    restored = composer.to_full_row_order(leg.travel_seconds_lazy)
    assert restored[[0, 2]].tolist() == full[[0, 2]].tolist()
    assert np.isnan(restored[1])


# --- 時刻ビン -----------------------------------------------------------------

@pytest.mark.parametrize(
    ("offset", "direction", "duration_hours", "bin_starts"),
    [
        (1.0, +1, None, (1.0,)),  # 見込み時間が無ければ、レグ全体を開始時刻で1本
        (1.0, +1, 0.0, (1.0,)),
        (1.0, +1, 2.5, (1.0, 2.0, 3.0)),
        (1.0, +1, 10.0, tuple(1.0 + k for k in range(leg_costs.MAX_TIME_BINS))),  # 上限で打ち切る
        (5.0, -1, 2.0, (3.0, 4.0)),  # 起点へ向かうレグは、その時刻で終わる
    ],
)
def test_a_leg_is_cut_into_hourly_bins_over_its_expected_duration(offset, direction, duration_hours, bin_starts):
    composer = _composer(_matrix(1), series=weather_forecast(START, [0.0] * 12))

    leg = composer.compose("leg", offset, direction, duration_hours=duration_hours)

    assert leg.bin_times == tuple(composer.bin_time(start) for start in bin_starts)
    assert len(leg.cost_bins_lazy) == len(leg.travel_bins_lazy) == len(bin_starts)
    assert leg.bin_seconds == (np.inf if len(bin_starts) == 1 else leg_costs.TIME_BIN_HOURS * 3600.0)


def test_legs_with_the_same_bins_but_a_different_middle_are_not_mixed_up():
    """同じ開始時刻・同じ本数でも、見込み時間が違えば代表のビンは変わる。"""
    composer = _composer(_matrix(1), series=weather_forecast(START, [float(h) for h in range(12)]))

    shorter = composer.compose("a", 0.0, +1, duration_hours=4.0)
    longer = composer.compose("b", 0.0, +1, duration_hours=7.0)

    assert shorter.cost_lazy.tolist() == shorter.cost_bins_lazy[2].tolist()
    assert longer.cost_lazy.tolist() == longer.cost_bins_lazy[3].tolist()


@pytest.mark.parametrize(
    "speeds_by_hour",
    [
        [float(h) for h in range(12)],  # 予報の時刻ごとに風が変わる（終盤は予報の端へ寄せる）
        [6.0, 6.0],  # どのビンも予報の端の時刻を引く
    ],
)
def test_a_leg_sharing_hours_with_an_earlier_leg_gets_the_bins_of_its_own_hours(speeds_by_hour):
    """レグのどのビンも、その時刻だけを新しく合成したものと同じ（取り違えると、別の時刻の風で探す）。
    前のレグと時刻が重なっても同じ。"""
    def composer() -> LegCostComposer:
        return _composer(_matrix(1), parameters=STRENGTH, series=weather_forecast(START, speeds_by_hour))
    shared = composer()
    shared.compose("outbound", 7.5, +1, duration_hours=3.0)

    later = shared.compose("inbound", 9.5, +1, duration_hours=4.0)
    starts = [9.5 + k * leg_costs.TIME_BIN_HOURS for k in range(len(later.bin_times))]
    alone = [composer().compose("bin", start, +1) for start in starts]

    assert later.cost_bins_lazy.tolist() == [leg.cost_lazy.tolist() for leg in alone]
    assert later.travel_bins_lazy.tolist() == [leg.travel_seconds_lazy.tolist() for leg in alone]


def test_a_tree_without_a_clock_reads_the_wind_at_each_segment_s_own_passage():
    """目的地から遡る木は時刻ビンを使えず、区間ごとの通過時刻で1本に合成する。"""
    composer = _composer(_matrix(2), series=weather_forecast(START, [0.0, 8.0]))
    passage = np.array([0.0, 1.0])

    leg = composer.compose("inbound", 3.0, -1, passage_hours=passage)

    assert leg.travel_seconds_lazy[1] > leg.travel_seconds_lazy[0]
    assert len(leg.cost_bins_lazy) == len(leg.bin_times) == 1


def test_trees_without_a_clock_that_pass_at_different_hours_are_not_mixed_up():
    """同じ時刻・向きのレグでも、区間ごとの通過時刻が違えば前の合成を使い回さない（使い回すと別の時刻の風で探す）。
    通過時刻の和が同じで並びだけ違う2本でも同じ。"""
    composer = _composer(_matrix(2), series=weather_forecast(START, [0.0, 8.0]))

    first = composer.compose("inbound", 3.0, -1, passage_hours=np.array([0.0, 1.0]))
    second = composer.compose("inbound", 3.0, -1, passage_hours=np.array([1.0, 0.0]))

    assert second.travel_seconds_lazy[0] > first.travel_seconds_lazy[0]


def test_values_recomposed_for_the_rows_on_the_route_match_the_composition_used_by_the_search():
    """表示は経路上の行だけをその時刻で合成し直す。全区間で合成した値の同じ行と同じで、探索の費用は所要時間と代償の秒の
    和になる（探索コストと表示の一致）。"""
    matrix = _matrix(3, bearing=[NORTH, SOUTH, 90.0], gradient=[0.0, 3.0, -2.0])
    composer = _composer(matrix, parameters=STRENGTH, series=weather_forecast(START, [0.0, 6.0]))
    leg = composer.compose("leg", 1.0, +1)

    values = composer.values_at_rows(np.array([2, 0]), leg.bin_times[0], None)
    whole = composer.values_at_rows(np.arange(3), leg.bin_times[0], None)

    penalty = sum(values.penalty_by_axis.values(), np.zeros(2))
    assert leg.cost_lazy[[2, 0]] == pytest.approx(leg.travel_seconds_lazy[[2, 0]] + penalty, rel=1e-6)
    assert {a: v.tolist() for a, v in values.penalty_by_axis.items()} == {
        a: v[[2, 0]].tolist() for a, v in whole.penalty_by_axis.items()}


# --- 所要時間の欠け ---------------------------------------------------


#: 1本目は1000mの真ん中の100mだけが公道としてありえない坂（標高の読み違い）、2本目は平らな1000m。
_PARTLY_UNMEASURED = dataclasses.replace(
    _matrix(2, distance=1000.0),
    elevation_spans=profile_spans(profiles([0.0, 0.0, 500.0, 500.0], [0.0, 0.0], positions=[[0.0, 0.45, 0.55, 1.0], []]),
                                  np.full(2, 1000.0)),
)


@pytest.mark.parametrize(("matrix", "expected"), [
    # 標高の無い区間（1000m）と停止要因の件数の無い区間（3000m）と土地被覆の割合の無い区間（2000m）は、区間の全体を数える。
    (_matrix(4, distance=[1000.0, 3000.0, 2000.0, 4000.0], gradient=[np.nan, 0.0, 0.0, 0.0],
             materials={STOP_DENSITY["signal"]: [0.0, np.nan, 0.0, 0.0]},
             landcover_filled=[False, False, True, False]), 0.6),
    # 坂を測れない間が区間の一部だけなら、その間の長さだけを数える。区間の長さで数えると、1か所の揺れで画面が
    # 平均で計算した道のりを何倍にも大きく知らせる。
    (_PARTLY_UNMEASURED, 0.05),
])
def test_the_share_of_distance_timed_with_filled_values(matrix, expected):
    composer = _composer(matrix)

    assert composer.missing_travel_data_share(np.arange(len(matrix.distance_m))) == expected
    assert composer.missing_travel_data_share(np.array([], dtype=np.int64)) is None


# --- JITの型 -------------------------------------------------------------------


def test_composing_compiles_nothing_after_baking_whatever_arrays_the_matrix_holds():
    """イメージの組み立てで焼いたコンパイル結果（`compile_leg_cost_kernels`）は、型の同じ呼び出しにしか効かない。
    合成が費用の組み立てのJITへ渡す配列の型を揃えるため、行列の列のdtype・読み取り専用かに依らず、焼いた後の合成は
    コンパイルしない——本番の最初のルート生成がコンパイルを払わない（道路網の列は読み取り専用で読まれる）。
    コンパイルはnumbaの出来事で数える。"""
    leg_costs.compile_leg_cost_kernels(TUNED)
    matrix = _matrix(3)
    distance = np.full(3, 1000.0)
    distance.flags.writeable = False
    matrices = [matrix, dataclasses.replace(matrix, distance_m=distance)]

    with event.install_recorder("numba:compile") as compiled:
        for each in matrices:
            _composer(each, parameters=STRENGTH, levels=["avoid", "pass", "pass"],
                      series=weather_forecast(START, [0.0, 3.0])).compose("leg", 0.0, +1, duration_hours=2.0)

    assert compiled.buffer == []

"""`domain/leg_costs.py`——探索範囲の材料の表・費用の軸の定義・0次フィルタ・風から、レグごとに区間の所要時間と
探索のコスト、区間の表示が読む値を合成する`LegCostComposer`。

入口は`LegCostComposer`（`compose`・`values_at_rows`・`missing_travel_data_share`・`lazy_rows`）。材料の表は架空の材料で組む。

ここで見ないもの:
- 勾配・風・路面から速度を解く走行モデルそのもの → `test_cycling_speed.py`
- 費目ごとの代償の秒の式 → `test_ledger_costs.py`
- 風を進行方向の成分へ分けることと、予報の格子点の引き当て → `test_wind.py`
- 合成した配列で探索し、経路の区間を組み立てること → `test_route_generation_behavior.py`
"""

import dataclasses
from collections.abc import Sequence
from datetime import datetime

import numpy as np
import pytest

from app.domain.elevation_profile import profile_spans
from app.domain import leg_costs, traffic
from app.domain.attributes import CategoricalColumn
from app.domain.search_materials import ColumnsOrEmpty, SearchMaterials
from app.domain.cost_axes import CostAxisDefinitions
from app.domain.cost_preference import CostPreference
from app.domain.ledger_costs import LedgerParameters
from app.domain.leg_costs import LegCostArrays, LegCostComposer, LegValues
from app.domain.model_settings import ModelSettings
from app.domain.road_network import MaterialFills
from app.domain.map_marks import RideBandRows, ride_band_cost_multiplier
from app.domain.road_avoidance import AvoidanceLevel, level_multipliers, road_avoidance_masks
from app.domain.road_classes import EMPTY_ROAD_CLASSES, class_material_id
from app.domain.timed_regulations import TimedRegulations
from app.domain.turn_structure import TurnExpandedStructure, TurnKind
from app.domain.wind_height import WindHeights
from tests.regulated_network_fixture import regulated_network
from tests.weather_forecast import weather_forecast
from tests.cost_axes_fixture import GRAVEL_BURDEN, cost_axes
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
    # 規制の当たる区間が無い道路網（時刻で変わる交通規制の判定は`test_timed_regulations.py`が見る）。
    regulations = TimedRegulations(regulated_network([[]] * n), np.arange(n), ColumnsOrEmpty({}, n, EMPTY_ROAD_CLASSES), masks, EMPTY_ROAD_CLASSES, {}, MULTIPLIERS)  # type: ignore[arg-type]
    return LegCostComposer(
        matrix, masks, series, START, CRUISE_KMH,
        np.arange(n) if lazy is None else np.asarray(lazy), material_fills=fills, burden_fills=burden_fills,
        settings=ModelSettings(TUNED, EMPTY_ROAD_CLASSES, cost_axes() if axes is None else axes), parameters=parameters,
        ride_bands=RideBandRows(begins=np.zeros((1, n)), ends=np.where([False] * n if on_band is None else on_band, matrix.distance_m, 0.0)[None],
                                length_m=matrix.distance_m, multiplier=RIDE_BAND, band_length_m=np.array([matrix.distance_m.sum()])),
        regulations=regulations,
    )


def _turns(composer: LegCostComposer, pairs: Sequence[tuple[int, int]] = ()) -> TurnExpandedStructure:
    """探索の行の組`pairs`（遷移元の昇順）だけを、まっすぐに進む遷移に持つ構造。"""
    n, count = len(composer.distance_m), len(pairs)
    return TurnExpandedStructure(
        state_count=n, indptr=np.searchsorted([source for source, _ in pairs], np.arange(n + 1)), target_state=np.array([target for _, target in pairs], dtype=int),
        turn_seconds=np.zeros(count), turn_kickoffs=np.zeros(count), turn_kind=np.full(count, TurnKind.STRAIGHT),
        edge_from=np.zeros(n), edge_to=np.zeros(n), start_bearing_deg=np.zeros(n), end_bearing_deg=np.zeros(n))


def _leg(composer: LegCostComposer) -> LegCostArrays:
    """どの区間も、出発の時刻に走るレグ。"""
    return composer.compose(0.0, 0.0, _turns(composer))


def _alone(rows: int) -> np.ndarray:
    """どの行にも、勢いを引き継ぐ前の区間が無い（`values_at_rows`の`before`）。"""
    return np.full(rows, -1)


def _snapshot(matrix, **kwargs):
    return _leg(_composer(matrix, **kwargs))


def _shown(matrix, **kwargs) -> tuple[LegCostArrays, LegValues]:
    """`_snapshot`のレグと、その全区間の表示の値（区間の表示と同じく、レグと同じ時刻で合成し直したもの）。"""
    composer = _composer(matrix, **kwargs)
    leg = _leg(composer)
    n = len(matrix.distance_m)
    return leg, composer.values_at_rows(np.arange(n), _alone(n), leg)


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


def test_a_ride_band_lowers_only_the_travel_time_within_the_cost():
    """マーカーの倍率は、費用のうちの所要時間にだけ掛かる。負荷にも、見せる所要時間にも掛けない。"""
    matrix = _matrix(2, categories={"class:surface_estimate": ["gravel"] * 2})
    marked = _leg(_composer(matrix, on_band=[True, False], axes=VIBRATION_AXES, parameters=STRENGTH))
    plain = _snapshot(matrix, axes=VIBRATION_AXES, parameters=STRENGTH)

    travel = plain.travel_seconds_lazy[0]
    assert marked.cost_lazy.tolist() == pytest.approx([plain.cost_lazy[0] - (1 - RIDE_BAND) * travel, plain.cost_lazy[1]])
    assert marked.travel_seconds_lazy.tolist() == plain.travel_seconds_lazy.tolist()


# --- 探索の行順 ---------------------------------------------------------------


def test_the_values_follow_the_order_of_the_search_graph():
    matrix = _matrix(3, distance=[1000.0, 2000.0, 3000.0])
    composer = _composer(matrix, lazy=[2, 0, 1])
    full = _snapshot(matrix).travel_seconds_lazy

    leg = _leg(composer)

    assert leg.travel_seconds_lazy.tolist() == full[[2, 0, 1]].tolist()
    assert composer.lazy_rows(np.arange(3)).tolist() == [1, 2, 0]


# --- 区間を通る時刻 -----------------------------------------------------------

#: 1時間ごとに強くなる向かい風（どの区間も北向き、風は北から）。
_RISING_WIND = weather_forecast(START, [float(hour) for hour in range(12)])


def test_each_segment_is_timed_with_the_wind_at_its_own_passage():
    composer = _composer(_matrix(1), series=_RISING_WIND)

    ends = composer.step_ends(3.0)

    assert ends == pytest.approx([0.5, 1.5, 2.5], abs=1 / 30)
    for hour, (begin, end) in enumerate(zip([0.0, *ends], ends, strict=False)):
        still = _leg(_composer(_matrix(1), series=weather_forecast(START, [float(hour)] * 2)))
        assert composer.compose(begin, end, _turns(composer)).travel_seconds_lazy.tolist() == still.travel_seconds_lazy.tolist()


def test_values_recomposed_for_the_rows_on_the_route_match_the_composition_used_by_the_search():
    """表示は経路上の行だけをその時刻で合成し直す。全区間で合成した値の同じ行と同じで、探索の費用は所要時間と代償の秒の
    和になる（探索コストと表示の一致）。"""
    matrix = _matrix(3, bearing=[NORTH, SOUTH, 90.0], gradient=[0.0, 3.0, -2.0])
    composer = _composer(matrix, parameters=STRENGTH, series=weather_forecast(START, [0.0, 6.0]))
    leg = composer.compose(0.6, 1.4, _turns(composer))

    values = composer.values_at_rows(np.array([2, 0]), _alone(2), leg)
    whole = composer.values_at_rows(np.arange(3), _alone(3), leg)

    penalty = sum(values.penalty_by_axis.values(), np.zeros(2))
    assert leg.cost_lazy[[2, 0]] == pytest.approx(leg.travel_seconds_lazy[[2, 0]] + penalty, rel=1e-6)
    assert {a: v.tolist() for a, v in values.penalty_by_axis.items()} == {
        a: v[[2, 0]].tolist() for a, v in whole.penalty_by_axis.items()}


def test_the_momentum_from_the_road_before_changes_the_search_cost_and_the_shown_values_alike():
    """前の区間の勢いで変わる分も、探索の費用と区間の表示で同じ: 平地から坂へ入る区間の費用は、表示の所要時間に避け方の倍率を掛けたものと
    代償の秒の和で、勢いを引き継がないときより軽い。探索の行順が区間の順と違っても、遷移の区間を取り違えない。"""
    matrix = _matrix(3, distance=100.0, bearing=[NORTH, NORTH, SOUTH], gradient=[4.0, 0.0, 0.0])
    composer = _composer(matrix, lazy=[1, 2, 0], levels=["avoid", "pass", "pass"], parameters=STRENGTH,
                         series=weather_forecast(START, [3.0, 3.0]))
    leg = composer.compose(0.0, 0.0, _turns(composer, [(0, 2), (1, 2)]))  # 平地の2本（向かい風・追い風）から坂へ

    for turn, before in enumerate((1, 2)):
        shown = composer.values_at_rows(np.array([0]), np.array([before]), leg)
        cost = float(leg.cost_lazy[2] + leg.momentum_cost[turn])
        seconds = float(leg.travel_seconds_lazy[2] + leg.momentum_seconds[turn])
        assert cost < leg.cost_lazy[2] and seconds < leg.travel_seconds_lazy[2]
        assert float(shown.avoided_seconds[0]) == pytest.approx((AVOID - 1.0) * seconds, rel=1e-5)
        assert cost == pytest.approx(AVOID * seconds + float(sum(shown.penalty_by_axis.values())[0]), rel=1e-5)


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


# --- JITの型 -------------------------------------------------------------------

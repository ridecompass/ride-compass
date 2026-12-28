"""レグ（時刻・向き）ごとのコスト配列の合成。

探索範囲の材料の表・費用の軸の定義・0次フィルタ・風と気温の予報から、区間ごとの費用（所要時間に代償の秒を足した秒、
`domain/ledger_costs.py`）と所要時間を、区間を通る見込みの時刻の風で合成する。区間の表示が読む代償の秒と事実の量も同じ入力から求める。外部とはやり取りせず、配列だけを受け取って配列を返す。
探索（`services/road_graph_engine.py`）はここが合成した配列をそのまま読み、区間の表示も同じ配列から読む
（探索コストと表示の一致、design-principles.md構造仕様10）。構造と前提はdocs/modules/backend/routing-engine.md
「レグ別コスト配列」節が持つ。
"""

import copy
import logging
from collections.abc import Mapping
from dataclasses import dataclass
from functools import cached_property
from datetime import datetime, timedelta
from typing import cast

import numpy as np
from numba import njit

from app.domain.stopwatch import add_elapsed_ms, elapsed_ms, start_timer, steps_note
from app.domain.attributes import CategoricalColumn, MaterialColumn
from app.domain.cycling_speed import (
    STANDARD_TEMPERATURE_C,
    RiderProfile,
    SegmentSpeedModel,
    crr_for_surface,
    rolling_resistance_material_id,
)
from app.domain.cost_axes import (
    Burden,
    CostAxisDefinitions,
)
from app.domain.geo import length_weighted_mean
from app.domain.map_marks import RideBandRows
from app.domain.model_settings import ModelSettings
from app.domain.road_classes import class_rows
from app.domain.route import Coordinates
from app.domain.elevation_profile import FLAT, NO_GRADE_LIMIT, ElevationProfiles, ProfileSpans, along_fractions, profile_spans
from app.domain.search_materials import SearchMaterials
from app.domain.ledger_costs import LedgerCosts, LedgerParameters
from app.domain.road_network import MaterialFills
from app.domain.road_avoidance import AvoidanceLevel, RoadAvoidanceMasks, level_multipliers
from app.domain.search_graph import EDGE_VALUE_DTYPE, kernel_array
from app.domain.stop_events import STOP_EVENT_KIND_OF
from app.domain.traffic import (
    PLACE_SHARE_PER_END,
    POI_COUNT_KINDS,
    places_passed,
    stop_count_material_ids,
    stop_event,
)
from app.domain.timed_regulations import RegulationJudgement, TimedRegulations
from app.domain.tuning import REGULATION_MARGIN_MINUTES_ID, Tuning
from app.domain.wind import ROUTE_DETOUR_RATIO, WeatherForecastSeries, estimate_passage_hours
from app.domain.wind_context import WeatherContext

#: 所要時間の計算が値の無い区間をどう数えるかを、利用者に言う文（走行の模型が標高の欠けと公道としてありえない坂の間を道路網全体の坂の分布どおりの坂で走り、
#: `_travel_inputs`が停止要因の件数の欠けを取込の範囲全体の平均の密度で置き換え、走行の模型が標高の無い区間の空気を海面のものとし、風の高さの倍率が
#: 土地被覆の割合の欠けを取込の範囲全体の平均の割合で埋める）。置き換え方を変えたら、ここも変える。
MISSING_TRAVEL_DATA_WORDING = "坂・止まる所・周りの様子が分からない所は、地域の平均的な値で計算しています。"

#: `missing_travel_data_share`の割合（「N%の」）に続けて、利用者に言う短い文。埋め方は値ごとに違うので、どれかの埋め方の名前を言わない。
MISSING_TRAVEL_DATA_HEADING = "道のりはデータが欠けていて、代わりの値で計算しています"

logger = logging.getLogger("ridecompass.graph")


@dataclass
class LegValues:
    """区間の表示が読む、経路上の行だけを合成した値（`LegCostComposer.values_at_rows`）。配列は渡した行の並び。"""

    # 軸id→区間ごとの代償の秒（`domain/ledger_costs.py: LedgerCosts.row_seconds`）と、避け方の倍率が区間の所要時間から
    # 下げた秒（0以下）と上乗せした秒（0以上）。
    penalty_by_axis: dict[str, np.ndarray]
    preferred_seconds: np.ndarray
    avoided_seconds: np.ndarray
    # 走りたい帯の倍率が、区間の費用（避け方の倍率を掛けた所要時間と代償の和）から下げた秒（0以下。`domain/map_marks.py: RideBandRows`）。
    ride_band_seconds: np.ndarray
    # 区間ごとの、避け方の倍率を決めた行の代表の鍵と組んだ段（`RoadAvoidanceMasks.deciding_at`。どの行にも当たらなければNone）。
    deciding_rows: list[tuple[str, AvoidanceLevel] | None]


@dataclass(frozen=True)
class LegCostArrays:
    """1レグぶんの合成済みコスト配列一式（区間の番号順、探索が使う行順）。区間を通る見込みの時刻で決まるものだけを持ち、時刻で変わらない
    列は合成器（`LegCostComposer`）が持つ。"""

    # 区間の費用と所要時間。ターンの待ちは遷移ごとに決まるためどちらにも含まない。
    cost_lazy: np.ndarray
    travel_seconds_lazy: np.ndarray
    # 区間ごとの、風と気温の予報が引く時刻の添字（`WeatherForecastSeries.time_index`。切り出した区間の順）。
    forecast_index: np.ndarray
    # レグの時間帯の交通規制の判定（`domain/timed_regulations.py`）。規制の当たる区間が範囲に無ければNone。
    judgement: RegulationJudgement | None = None


@dataclass(frozen=True)
class TravelInputs:
    """所要時間のうち風に依らない入力: 走行モデル（断面・路面・押して歩く区間・巡航速度・止まる出来事の回数の換算。区間の長さは
    `model.distance_m`）と、区間にある停止要因で失う時間の期待値（秒。割合 × 待ち。`domain/traffic.py: StopEvent`）。"""

    model: SegmentSpeedModel
    wait_seconds: np.ndarray


def travel_inputs(materials: Mapping[str, MaterialColumn], distance_m: np.ndarray, spans: ProfileSpans,
                  speed_kmh: float, fills: MaterialFills, settings: ModelSettings) -> TravelInputs:
    """区間の材料（材料id→区間の行の順の列）から、所要時間のうち風に依らない入力を組む。探索（`LegCostComposer`）と地図の
    レンズ（`domain/lens_values.py`）が同じ値を読むよう、組み方はここだけが持つ。ターンは遷移ごとに決まるためここには
    含まない（探索側が足す）。"""
    distance_m = np.asarray(distance_m, dtype=np.float64)
    rolling = rolling_resistance_material_id(settings.road_classes)
    surface = materials.get(rolling) if rolling is not None else None
    if not isinstance(surface, CategoricalColumn):  # 転がり抵抗の表が分け方を指していない: どの区間も基準の転がり抵抗
        surface = CategoricalColumn.empty(len(distance_m))
    waits = np.zeros(len(distance_m))
    kickoffs = np.zeros(len(distance_m))
    distance_km = distance_m / 1000.0
    for kind, material_id in zip(POI_COUNT_KINDS, stop_count_material_ids(), strict=True):
        event = stop_event("stop", kind, settings.tuning)
        # 停止要因の数の無い区間は、取込の範囲全体の平均の密度で数える（0とみなすと、数の無い道が止まらない速い道に見える）。
        count = np.nan_to_num(fills.fill(material_id, cast(np.ndarray, materials[material_id]))) * distance_km
        waits += count * event.expected_seconds
        kickoffs += count * event.kickoffs
    crr = crr_for_surface(surface, settings.road_classes, settings.tuning)
    road_classes = settings.road_classes
    model = SegmentSpeedModel(RiderProfile.standard(speed_kmh, settings.tuning), spans, distance_m, crr, kickoffs,
                              settings.tuning, class_rows(materials, road_classes.walking_classes, len(distance_m)),
                              class_rows(materials, road_classes.carrying_classes, len(distance_m)))
    return TravelInputs(model, waits)


def burden_fills(burdens: Mapping[str, Burden], columns: Mapping[str, MaterialColumn | None],
                 distance_m: np.ndarray) -> dict[str, float]:
    """道のストレスの軸id（`burdens`は軸id→軸の費目）→ 材料の欠けた区間を埋める1kmあたりの重さ: 取込の範囲全体（`columns`は材料id→
    全区間の列で、道路網に無い材料はNone。`distance_m`は全区間の長さ）の、材料のある区間の重さの距離で重みを付けた平均。探索の範囲に
    依らない。材料の値の平均を折れ線に通さない——折れ線が曲がる所で、重さの平均と食い違う。材料のある区間が無ければ0。"""
    fills: dict[str, float] = {}
    for axis_id, burden in burdens.items():
        column = columns[burden.material]
        mean = None if column is None else length_weighted_mean(burden.weights({burden.material: column}), distance_m)
        fills[axis_id] = 0.0 if mean is None else mean
    return fills


def burden_weights(axes: CostAxisDefinitions, parameters: LedgerParameters, materials: Mapping[str, MaterialColumn],
                   fills: Mapping[str, float]) -> dict[str, np.ndarray]:
    """数える道のストレスの軸id → 区間ごとの1kmあたりの重さ（`materials`は材料id→区間の列）。材料の欠けた区間は`fills`（軸id→
    取込の範囲全体の重さの平均、`burden_fills`）で埋める。無効の軸は組まない（費用・内訳・事実は、この組から道のストレスの軸を
    読む）。"""
    weights = {axis_id: axis.burden.weights(materials) for axis_id, axis in axes.burden.items() if parameters.counts(axis_id)}
    return {axis_id: np.where(np.isnan(w), fills[axis_id], w) for axis_id, w in weights.items()}


@njit(cache=True, nogil=True)
def avoidance_seconds(cost_scale: float | np.ndarray, travel_seconds: float | np.ndarray) -> float | np.ndarray:
    """避け方の倍率`cost_scale`が、区間の所要時間`travel_seconds`に足し引きして費用にする秒（費用 ＝ 所要時間 ＋ これ ＋ 代償。
    倍率は所要時間にだけ掛け、代償には掛けない）。数でも配列でも受ける。探索の費用（`_leg_costs`）と区間の内訳
    （`LegCostComposer.values_at_rows`）が同じ式を読む。"""
    return (cost_scale - 1.0) * travel_seconds


@njit(cache=True, nogil=True)
def ride_band_seconds(band_scale: float | np.ndarray, cost_seconds: float | np.ndarray) -> float | np.ndarray:
    """走りたい帯の倍率`band_scale`が、区間の費用`cost_seconds`（避け方の倍率を掛けた所要時間と代償の和）から下げる秒（0以下）。
    帯は所要時間だけでなく代償にも掛ける（信号や交通量の重い道でも、帯に沿えば同じ割合で安くなる）。探索の費用（`_leg_costs`）と
    区間の内訳（`LegCostComposer.values_at_rows`）が同じ式を読む。"""
    return (band_scale - 1.0) * cost_seconds


@njit(cache=True, nogil=True)
def _leg_costs(
    travel_seconds: np.ndarray,
    wait_seconds: np.ndarray,
    excluded: np.ndarray,
    cost_scale: np.ndarray,
    band_scale: np.ndarray,
    added_seconds: np.ndarray,
    full_row_index: np.ndarray,
    lazy_count: int,
) -> tuple[np.ndarray, np.ndarray]:
    """レグ1つの`(探索の行順の費用, 探索の行順の所要時間)`（どちらも`EDGE_VALUE_DTYPE`）。

    所要時間は走行時間に停止の待ちを足したもの。探索から除く区間は所要時間も費用も
    無限大にする（探索から見た通行可否をコストの下地だけで表すため）。費用は所要時間に避け方の秒（`avoidance_seconds`）と代償の秒
    （`domain/ledger_costs.py: LedgerCosts.edge_seconds`）を足し、帯の秒（`ride_band_seconds`）を足したもの。計算はfloat64で行い、
    最後に`EDGE_VALUE_DTYPE`へ丸める。`full_row_index`は切り出した区間の行→探索の行（載らない区間は-1）。
    """
    cost_lazy = np.empty(lazy_count, dtype=EDGE_VALUE_DTYPE)
    travel_lazy = np.empty(lazy_count, dtype=EDGE_VALUE_DTYPE)
    for row in range(len(travel_seconds)):
        lazy = full_row_index[row]
        if lazy < 0:
            continue
        if excluded[row]:
            seconds = np.inf
            cost = np.inf
        else:
            seconds = travel_seconds[row] + wait_seconds[row]
            cost = seconds + avoidance_seconds(cost_scale[row], seconds) + added_seconds[row]
            cost += ride_band_seconds(band_scale[row], cost)
        cost_lazy[lazy] = cost
        travel_lazy[lazy] = seconds
    return cost_lazy, travel_lazy


def _leg_cost_arrays(
    travel_seconds: np.ndarray, wait_seconds: np.ndarray, excluded: np.ndarray, cost_scale: np.ndarray,
    band_scale: np.ndarray, added_seconds: np.ndarray, full_row_index: np.ndarray, lazy_count: int,
) -> tuple[np.ndarray, np.ndarray]:
    """`_leg_costs`を、配列の型を揃えて呼ぶ（`domain/search_graph.py: kernel_array`）。"""
    return _leg_costs(
        kernel_array(travel_seconds, np.float64), kernel_array(wait_seconds, np.float64),
        kernel_array(excluded, np.bool_), kernel_array(cost_scale, np.float64), kernel_array(band_scale, np.float64),
        kernel_array(added_seconds, np.float64), kernel_array(full_row_index, np.int64), lazy_count,
    )


def compile_leg_cost_kernels(tuning: Tuning) -> None:
    """費用の組み立てのJIT（走行モデルと費用の仕上げ）を、本番と同じ引数の型で1回ずつ呼んでコンパイルする
    （`domain/search_kernels.py: compile_search_kernels`がイメージの組み立てで呼ぶ）。"""
    flat = ElevationProfiles(np.zeros(1, dtype=np.int64), np.full(1, 2, dtype=np.int32), np.ones(1, dtype=bool),
                             np.zeros(2, dtype=np.float32), along_fractions((), 2), FLAT, NO_GRADE_LIMIT)
    model = SegmentSpeedModel(RiderProfile.standard(20.0, tuning), profile_spans(flat, np.ones(1)), np.ones(1),
                              np.zeros(1), np.zeros(1), tuning)
    seconds = model.travel_seconds(np.zeros(1), np.zeros(1), np.full(1, STANDARD_TEMPERATURE_C))
    model.ride(np.zeros(1), np.zeros(1), np.full(1, STANDARD_TEMPERATURE_C), 1.0)
    _leg_cost_arrays(seconds, np.zeros(1), np.zeros(1, dtype=bool), np.ones(1), np.ones(1), np.zeros(1), np.zeros(1, dtype=int), 1)
    avoidance_seconds(np.ones(1), np.ones(1))  # 区間の内訳（`LegCostComposer.values_at_rows`）が配列で呼ぶ形
    ride_band_seconds(np.ones(1), np.ones(1))


class LegCostComposer:
    """bbox全体ぶんのコスト配列を、レグ（時刻オフセット・向き）ごとに合成する。
    材料の表・費用の軸の定義・0次フィルタ・lazy_graph行順の対応表はリクエスト内で共通のため1回だけ用意する。時刻に
    依らない計算（走行モデルの入力・停止の待ち・道のストレス）はリクエストに1回だけ求め、レグごとには風に依る計算だけを行う。"""

    def __init__(
        self,
        search_materials: SearchMaterials,
        search_masks: RoadAvoidanceMasks,
        weather_series: WeatherForecastSeries,
        start: datetime,
        speed_kmh: float,
        lazy_row_index: np.ndarray,
        material_fills: MaterialFills,
        burden_fills: Mapping[str, float],
        settings: ModelSettings,
        parameters: LedgerParameters,
        ride_bands: RideBandRows,
        regulations: TimedRegulations | None = None,
    ) -> None:
        """`material_fills`は取込の範囲全体の材料の分布、`burden_fills`は道のストレスの軸id→取込の範囲全体の重さの平均
        （`burden_fills`。どちらも欠けた材料を埋める）。費用は費目の帳簿の式（`domain/ledger_costs.py`）で、`settings`の費用の軸と
        `parameters`の強さで組む。`ride_bands`は走りたい帯に沿う区間と倍率で、区間の費用（避け方の倍率を掛けた所要時間と代償の和）に掛ける。`regulations`は時刻で変わる交通規制の判定（Noneなら、規制は時刻で変わらない組だけが効く）。"""
        self._search_materials = search_materials
        self._material_fills = material_fills
        self._burden_fills = burden_fills
        self._settings = settings
        self.parameters = parameters
        # 所要時間と費用の式が読む材料の値（材料の表の列をそのまま指す。切り出した区間の順）。
        self._static_material_arrays = dict(zip(search_materials.material_ids, search_materials.material_values, strict=True))
        self._categorical_material_arrays = dict(
            zip(search_materials.categorical_material_ids, search_materials.categorical_material_columns, strict=True)
        )
        # 探索から除く区間（費用を無限大にする）と、避け方の倍率（時刻で変わらない規制だけが効く。レグの判定がある区間は
        # レグの判定が替わる）。倍率は所要時間に掛けて探索の費用にし、予想の所要時間と代償には掛けない。
        self._avoidance = search_masks
        self.ride_bands = ride_bands
        # 探索の費用に掛ける倍率（切り出した区間の順）。
        self._search_scale = ride_bands.cost_scale
        #: 区間の費用が所要時間に対して下がる最小の倍率（好む側の段と走りたい帯の最小の倍率の積。どちらも無ければ1）。探索の見込み
        #: （`domain/route_search.py: heuristic_seconds_per_m`）を、費用の下界に保つよう緩める。レグの規制の判定で下がれば、そこで緩める。
        self.min_cost_scale = float(search_masks.cost_scale.min(initial=1.0)) * ride_bands.min_cost_scale
        self._weather_series = weather_series
        # 区間ごとに風と気温を引く入力（切り出した区間の順）。
        self._weather = WeatherContext.of(weather_series, search_materials)
        self.start = start
        self.speed_kmh = speed_kmh
        self._lazy_row_index = lazy_row_index
        # 切り出した区間の行→探索の行の表（`_lazy_row_index`の逆）。
        # `_lazy_row_index`は全単射ではない——同一Node間の並行Edgeは`build_lazy_road_graph`が
        # 1本だけ採るため、探索用グラフに載らないEdgeがある。載らない行は-1にする。
        self._full_row_index = np.full(len(search_materials.distance_m), -1, dtype=np.int64)
        self._full_row_index[lazy_row_index] = np.arange(len(lazy_row_index))
        self._regulations = regulations
        self._regulation_margin_hours = settings.tuning.checked(
            REGULATION_MARGIN_MINUTES_ID, lambda v: v >= 0, "0以上") / 60.0

    def avoiding(self, edges: np.ndarray) -> "LegCostComposer":
        """探索用グラフの区間`edges`を「なるべく避ける」探索の費用を合成する写し（表示の値は変えない）。`edges`には走りたい帯の割り引きを
        掛けない——帯の近くの道のうち、`edges`でない方を選ばせる。"""
        avoiding = copy.copy(self)
        avoiding._search_scale = self._search_scale.copy()
        avoiding._search_scale[self._lazy_row_index[edges]] = level_multipliers(self._settings.tuning)["avoid"]
        return avoiding

    @cached_property
    def _materials(self) -> dict[str, MaterialColumn]:
        """所要時間と費用の式が読む静的材料（数値と区分。切り出した区間の順）。"""
        return {**self._static_material_arrays, **self._categorical_material_arrays}

    @cached_property
    def _travel_inputs(self) -> TravelInputs:
        """所要時間のうち風に依らない入力（`travel_inputs`）。静的材料だけから決まるため、リクエストに1回だけ求める。"""
        return travel_inputs(self._materials, self._search_materials.distance_m, self._search_materials.elevation_spans,
                             self.speed_kmh, self._material_fills, self._settings)

    @property
    def on_foot(self) -> np.ndarray:
        """区間ごとの、自転車を降りて進む（押して歩く・担いで運ぶ）か（切り出した区間の順）。"""
        return self._travel_inputs.model.on_foot

    def previous_run_from(self, hours: float) -> datetime | None:
        """出発から`hours`時間後までに前に出たrunの風を引くなら、その風に替わる時刻
        （`domain/wind.py: WeatherForecastSeries.previous_run_from`）。"""
        return self._weather_series.previous_run_from(self.start, hours)

    def compose(
        self, label: str, anchor: Coordinates, offset_hours: float, direction: int, regulation_hours: tuple[float, float],
    ) -> LegCostArrays:
        """区間ごとに、そこを通る見込みの時刻の風で合成する。時刻は基準点`anchor`からの直線距離で見込む: `direction=+1`なら出発から
        `offset_hours`後に基準点を出て離れていくレグ、`-1`ならその時刻に基準点へ着くレグ（`domain/wind.py: estimate_passage_hours`）。

        交通規制は、レグの見込みの時間帯`regulation_hours`（出発からの時間）を前後に較正値の幅だけ広げた間で1回判定し、全部の区間に
        当てる。
        """
        started = start_timer()
        steps_ms: dict[str, int] = {}
        judgement = self._judgement(regulation_hours)
        avoidance = judgement.masks if judgement is not None else self._avoidance
        forecast_index = self._weather_series.time_index(self.start, estimate_passage_hours(
            self.mid_lat, self.mid_lon, anchor, offset_hours, direction, self.speed_kmh, ROUTE_DETOUR_RATIO))
        inputs = self._travel_inputs
        speed_started = start_timer()
        travel_seconds, added_seconds = self._ledger.edge_seconds(inputs.model, *self._weather.components(forecast_index))
        add_elapsed_ms(steps_ms, "speed", speed_started)
        finish_started = start_timer()
        cost, travel = _leg_cost_arrays(
            travel_seconds, inputs.wait_seconds, avoidance.excluded, avoidance.cost_scale, self._search_scale,
            added_seconds, self._full_row_index, len(self._lazy_row_index),
        )
        add_elapsed_ms(steps_ms, "finish", finish_started)
        logger.info("compose_leg_costs leg=%s compose_ms=%d %s", label, elapsed_ms(started), steps_note(steps_ms))
        return LegCostArrays(cost, travel, forecast_index, judgement)

    def _judgement(self, hours: tuple[float, float]) -> RegulationJudgement | None:
        """出発から`hours`の間を前後に較正値の幅だけ広げた間の、交通規制の判定。"""
        if self._regulations is None:
            return None
        margin = timedelta(hours=self._regulation_margin_hours)
        judgement = self._regulations.judge(self.start + timedelta(hours=hours[0]) - margin,
                                            self.start + timedelta(hours=hours[1]) + margin)
        if judgement is not None:
            # 探索の見込みが費用の下界のままであるよう、好む側の段が規制で増えたら緩める。
            self.min_cost_scale = min(self.min_cost_scale,
                                      float(judgement.masks.cost_scale.min(initial=1.0)) * self.ride_bands.min_cost_scale)
        return judgement

    def excluded_during(self, hours: tuple[float, float]) -> np.ndarray:
        """出発から`hours`の間（前後に較正値の幅を足す）に、探索から除く区間（切り出した区間の順）。時刻で変わる交通規制の除外も入る。"""
        judgement = self._judgement(hours)
        return (judgement.masks if judgement is not None else self._avoidance).excluded

    def values_at_rows(self, rows: np.ndarray, leg: LegCostArrays) -> LegValues:
        """経路上の行`rows`（切り出した区間の順の行番号）だけを、`leg`と同じ時刻・交通規制の判定で合成し直した表示の値。全区間ぶんの
        表示の値をレグごとに持つと、区間数×レグ数ぶん膨らむ。"""
        avoidance = leg.judgement.masks if leg.judgement is not None else self._avoidance
        rows = np.asarray(rows, dtype=np.int64)
        headwind, crosswind, temperature = self._weather.take(rows).components(leg.forecast_index[rows])
        inputs = self._travel_inputs
        travel_seconds, penalty_by_axis = self._ledger.row_seconds(inputs.model, headwind, crosswind, temperature, rows)
        # 探索の費用（`_leg_costs`）のうち、避け方の倍率が所要時間から足し引きした分と、帯の倍率が区間の費用（避け方を掛けた
        # 所要時間と代償の和）から下げた分。探索と同じ式で、float64で求める。
        cost_scale = avoidance.cost_scale[rows].astype(np.float64)
        seconds = np.asarray(travel_seconds + inputs.wait_seconds[rows], dtype=np.float64)
        scaled = avoidance_seconds(cost_scale, seconds)
        penalty = sum((np.asarray(axis, dtype=np.float64) for axis in penalty_by_axis.values()), np.zeros(len(rows)))
        return LegValues(penalty_by_axis=penalty_by_axis,
                         preferred_seconds=np.minimum(scaled, 0.0), avoided_seconds=np.maximum(scaled, 0.0),
                         ride_band_seconds=np.asarray(ride_band_seconds(self.ride_bands.cost_scale[rows],
                                                                        seconds + scaled + penalty)),
                         deciding_rows=avoidance.deciding_at(rows))

    @property
    def distance_m(self) -> np.ndarray:
        """切り出した区間の順の長さ（m）。"""
        return self._search_materials.distance_m

    @property
    def bearing_deg(self) -> np.ndarray:
        """切り出した区間の順の方位（度、NaN=決まらない）。"""
        return self._search_materials.bearing_deg

    @property
    def mid_lat(self) -> np.ndarray:
        return self._search_materials.mid_lat

    @property
    def mid_lon(self) -> np.ndarray:
        return self._search_materials.mid_lon

    def lazy_rows(self, full_rows: np.ndarray) -> np.ndarray:
        """切り出した区間の順の行番号（の配列）を、探索が使う行順（`cost_lazy`の並び）へ直す（探索用グラフに載らない行は-1）。"""
        return self._full_row_index[np.asarray(full_rows, dtype=np.int64)]

    def missing_travel_data_share(self, rows: np.ndarray) -> float:
        """切り出した区間の順の行`rows`の距離のうち、所要時間の計算で値が欠けて埋めた長さの割合（埋め方は
        `MISSING_TRAVEL_DATA_WORDING`）。坂は測れない間（`unknown_m`）の長さだけを数え、停止要因の件数か土地被覆の割合の無い区間は
        区間の全体を数える（`_travel_inputs`と風の高さの倍率が埋めるのと同じ欠けを見る）。区間の長さで数えると、短い間の揺れ1か所で
        割合が何倍にもなる。"""
        distance = self._search_materials.distance_m[rows]
        whole_missing = self._search_materials.wind_heights.filled()[rows]
        for material_id in stop_count_material_ids():
            whole_missing |= np.isnan(self._static_material_arrays[material_id][rows])
        filled = np.where(whole_missing, distance, self._travel_inputs.model.unknown_m[rows])
        return round(float(filled.sum() / distance.sum()), 4)

    def stop_counts_along(self, rows: np.ndarray, start_kinds: int) -> dict[str, np.ndarray]:
        """経路の順の、切り出した区間の順の行`rows`ごとの、停止要因の種類の名前（`count_label`）→ 数（`domain/traffic.py: places_passed`）。
        `start_kinds`は出発点が中にある場所の種別の組。数の無い区間は0（探索のように平均で埋めると、無い信号を在ると言う）。"""
        distance_km = self._search_materials.distance_m[rows] / 1000.0
        halves = {kind: np.rint(self._static_material_arrays[material_id][rows] * distance_km / PLACE_SHARE_PER_END)
                  for kind, material_id in zip(POI_COUNT_KINDS, stop_count_material_ids(), strict=True)}
        return {STOP_EVENT_KIND_OF["stop", kind].count_label: counts
                for kind, counts in places_passed(halves, start_kinds).items()}

    @cached_property
    def _ledger(self) -> LedgerCosts:
        """費目の帳簿の式。道のストレスは時刻に依らないので、ここで1回だけ求める。"""
        return LedgerCosts.for_model(self.parameters, self._travel_inputs.model, self._burden_per_km)

    @cached_property
    def _burden_per_km(self) -> dict[str, np.ndarray]:
        """道のストレスの軸id→区間ごとの1kmあたりの重さ。"""
        return burden_weights(self._settings.cost_axes, self.parameters, self._materials, self._burden_fills)

    def turn_penalty_by_axis(self, kickoffs: float) -> dict[str, float]:
        """曲がる所の漕ぎ出し`kickoffs`回の代償の秒（軸id → 秒。`LedgerCosts.turn_penalty_by_axis`）。"""
        return self._ledger.turn_penalty_by_axis(kickoffs)

    def transition_costs(self, turn_search_seconds: np.ndarray, turn_kickoffs: np.ndarray) -> np.ndarray:
        """曲がる所の費用（秒、遷移ごと）。探索の重み（時間に罰を足したもの）に漕ぎ出しの代償を足したもの。"""
        return self._ledger.transition_costs(turn_search_seconds, turn_kickoffs)

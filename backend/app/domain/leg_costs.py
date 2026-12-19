"""レグ（時刻・向き）ごとのコスト配列の合成。

探索範囲の材料の表・費用の軸の定義・0次フィルタ・風と気温の予報から、区間ごとの費用（所要時間に代償の秒を足した秒、
`domain/ledger_costs.py`）と所要時間を、時刻ビンごとに合成する。区間の表示が読む代償の秒と事実の量も同じ入力から求める。外部とはやり取りせず、配列だけを受け取って配列を返す。
探索（`services/road_graph_engine.py`）はここが合成した配列をそのまま読み、区間の表示も同じ配列から読む
（探索コストと表示の一致、design-principles.md構造仕様10）。構造と前提はdocs/modules/backend/routing-engine.md
「レグ別コスト配列」「レグ内の時刻ビン」節が持つ。
"""

import hashlib
import logging
import math
from collections.abc import Mapping
from dataclasses import dataclass
from functools import cached_property
from datetime import datetime, timedelta
from typing import NamedTuple, cast

import numpy as np
from numba import njit

from app.domain.stopwatch import add_elapsed_ms, elapsed_ms, start_timer, steps_note
from app.domain.attributes import CategoricalColumn, MaterialColumn, value_label
from app.domain.cycling_speed import (
    STANDARD_TEMPERATURE_C,
    RiderProfile,
    SegmentSpeedModel,
    crr_for_surface,
    rolling_resistance_material_id,
)
from app.domain.cost_axes import (
    EFFORT_AXES,
    EFFORT_ITEM_RULES,
    Burden,
    CostAxisDefinitions,
    EffortFactInputs,
)
from app.domain.geo import length_weighted_mean
from app.domain.map_marks import RideBandRows
from app.domain.material_catalog import MaterialSpec
from app.domain.model_settings import ModelSettings
from app.domain.road_classes import class_rows, material_spec
from app.domain.route import AxisFact
from app.domain.elevation_profile import FLAT, NO_GRADE_LIMIT, ElevationProfiles, ProfileSpans, along_fractions, profile_spans
from app.domain.search_materials import SearchMaterials
from app.domain.ledger_costs import LedgerCosts, LedgerParameters
from app.domain.road_network import MaterialFills
from app.domain.road_avoidance import AvoidanceLevel, RoadAvoidanceMasks
from app.domain.search_graph import EDGE_VALUE_DTYPE, kernel_array
from app.domain.traffic import POI_COUNT_KINDS, stop_count_material_ids, stop_event
from app.domain.timed_regulations import RegulationJudgement, TimedRegulations
from app.domain.tuning import REGULATION_MARGIN_MINUTES_ID, Tuning
from app.domain.wind import WeatherForecastSeries
from app.domain.wind_context import WeatherContext

# レグの中を時刻で区切るビンの幅（h）と本数の上限。**風の予報が1時間刻みのため、幅もそれに
# 揃え、ビンはその開始時刻で評価する**——`domain/wind.py: WeatherForecastSeries.time_index`が最も近い正時を引くため、
# 幅を細かくしても隣のビンが同じ予報時刻を引くだけで、合成の回数だけが増える。
TIME_BIN_HOURS = 1.0
MAX_TIME_BINS = 4

#: 所要時間の計算が値の無い区間をどう数えるかを、利用者に言う文（走行の模型が標高の欠けと公道としてありえない坂の間を道路網全体の坂の分布どおりの坂で走り、
#: `_travel_inputs`が停止要因の件数の欠けを取込の範囲全体の平均の密度で置き換え、走行の模型が標高の無い区間の空気を海面のものとし、風の高さの倍率が
#: 土地被覆の割合の欠けを取込の範囲全体の平均の割合で埋める）。置き換え方を変えたら、ここも変える。
MISSING_TRAVEL_DATA_WORDING = "坂・止まる所・周りの様子が分からない所は、地域の平均的な値で計算しています。"

#: `missing_travel_data_share`の割合（「N%の」）に続けて、利用者に言う短い文。埋め方は値ごとに違うので、どれかの埋め方の名前を言わない。
MISSING_TRAVEL_DATA_HEADING = "道のりはデータが欠けていて、代わりの値で計算しています"

logger = logging.getLogger("ridecompass.graph")


class BinTime(NamedTuple):
    """時刻ビンの、時刻から決まる入力。合成は時刻からこれだけを読む。全区間を同じ時刻で合成するビンは数で持ち、同じ値の
    ビンはレグの向きや開始時刻が違っても同じ中身なので、ビンの使い回しの鍵になる。区間ごとの通過時刻で合成するビンは、
    区間ごとの配列（切り出した区間の順）で持つ。"""

    # 風と気温の予報が引く時刻の添字（`WeatherForecastSeries.time_index`）。
    forecast: int | np.ndarray

    def take(self, rows: np.ndarray) -> "BinTime":
        """行`rows`の時刻（全区間が同じ時刻ならそのまま）。"""
        forecast = self.forecast
        return BinTime(forecast[rows] if isinstance(forecast, np.ndarray) else forecast)


@dataclass
class LegValues:
    """区間の表示が読む、ある時刻で経路上の行だけを合成した値（`LegCostComposer.values_at_rows`）。配列は渡した行の並び。"""

    # 軸id→区間ごとの代償の秒（`domain/ledger_costs.py: LedgerCosts.row_seconds`）と、避け方の倍率が区間の所要時間から
    # 下げた秒（0以下）と上乗せした秒（0以上）。
    penalty_by_axis: dict[str, np.ndarray]
    preferred_seconds: np.ndarray
    avoided_seconds: np.ndarray
    # 走りたい帯の倍率が、区間の費用（避け方の倍率を掛けた所要時間と代償の和）から下げた秒（0以下。`domain/map_marks.py: RideBandRows`）。
    ride_band_seconds: np.ndarray
    # 区間ごとの、避け方の倍率を決めた行の代表の鍵と組んだ段（`RoadAvoidanceMasks.deciding_at`。どの行にも当たらなければNone）。
    deciding_rows: list[tuple[str, AvoidanceLevel] | None]


class _ComposedBin(NamedTuple):
    """時刻ビン1本の合成（`LegCostComposer._compose_bin`）。"""

    cost: np.ndarray
    travel: np.ndarray


@dataclass
class LegCostArrays:
    """1レグぶんの合成済みコスト配列一式（区間の番号順、探索が使う行順）。通過予定時刻で決まるもの（各Edgeの通過予定時刻の風）
    だけを持ち、時刻で変わらない列は合成器（`LegCostComposer`）が持つ。探索はどの配列も書き換えない
    ——時刻ビンの配列はほかのレグと共有する。"""

    # 代表ビン（`_representative_bin`。時刻ラベルを持てない探索が読む）の費用と所要時間。ターンの待ちは遷移ごとに
    # 決まるためどちらにも含まない。
    cost_lazy: np.ndarray
    travel_seconds_lazy: np.ndarray
    # レグの中を経過時間で区切ったビンごとの配列（`(ビン, Edge)`、`cost_lazy`と同じ列順）。
    # 到達時刻をラベルとして持ち回れる探索はこちらを使い、**風をレグ内の実際の経過時間で
    # 引き直す**。時変化しないレグは1本（`cost_lazy`と同じ内容）。
    cost_bins_lazy: np.ndarray
    travel_bins_lazy: np.ndarray
    # ビン1本あたりの秒。ビンが1本のときは無限大（常にビン0を引く）。
    bin_seconds: float
    # 各ビンの時刻の入力。区間の表示は、経路をたどって決めたビンの時刻で経路上の行だけを合成し直して読む
    # （`LegCostComposer.values_at_rows`）——全区間ぶんの表示の値をレグごとに持つと、区間数×レグ数ぶん膨らむ。
    bin_times: tuple[BinTime, ...]
    # レグの時間帯の交通規制の判定（`domain/timed_regulations.py`）。規制の当たる区間が範囲に無ければNone。区間の内訳と
    # 応答の区間の区分は、このレグの判定で読む。
    judgement: RegulationJudgement | None = None


def _representative_bin(bin_count: int, duration_hours: float | None) -> int:
    """表示と、時刻ラベルを持てない探索が使う代表ビンの添字。レグの中間地点が入るビン。

    見込み時間が無ければビンは1本（`_bin_count`）になる。ビンが2本以上あるのに見込み時間が
    無いのは組み立ての誤りで、代表ビンを決められないため送出する。
    """
    if bin_count <= 1:
        return 0
    if duration_hours is None:
        raise ValueError(f"見込み時間が無いのにビンが{bin_count}本ある")
    return min(bin_count - 1, int((duration_hours / 2) / TIME_BIN_HOURS))


def _stacked(arrays: list[np.ndarray]) -> np.ndarray:
    """ビンの配列を`(ビン, Edge)`へ並べる。1本なら写さずに指す——ビンはほかのレグと共有するので、読み手は書き換えない。"""
    return arrays[0][np.newaxis] if len(arrays) == 1 else np.vstack(arrays)


def _array_digest(values: np.ndarray) -> str:
    """配列の中身全体で決まる使い回しの鍵（和のような要約は、並びの違う配列どうしで一致しうる）。"""
    return hashlib.blake2b(np.ascontiguousarray(values, dtype=float).tobytes(), digest_size=16).hexdigest()


def _timed_leg_key(leg_start_hours: float, bin_count: int, duration_hours: float | None) -> tuple:
    """時刻で引き直すレグの使い回しの鍵。代表ビンも入れる——同じ開始時刻・同じビン数でも、
    見込み所要時間が違えば代表（表示が読むビン）は変わりうる。"""
    return (round(leg_start_hours, 3), bin_count, _representative_bin(bin_count, duration_hours))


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


def axis_facts(settings: ModelSettings, materials: Mapping[str, MaterialColumn],
               rows: np.ndarray, distance_m: np.ndarray, penalty_by_axis: Mapping[str, np.ndarray],
               ascent_m: float | None, stops: float) -> dict[str, AxisFact]:
    """費用の軸id→その軸の秒の元になった事実（その軸の換算ルールが読む値を1つ）。数える軸（`penalty_by_axis`の軸）だけで、
    求められない事実は載せない。`materials`の列は行`rows`で引き、`distance_m`・`penalty_by_axis`は`rows`の並び。

    - 数で言う体力の費目は、費目の決まり（`domain/cost_axes.py: EffortNumberFact.shown`）が登り`ascent_m`・止まる回数`stops`から
      取る値（決まりが事実を出さない費目は載せない）。
    - ほかの体力の費目（転がり抵抗の分け方）と道のストレスの軸（定義の材料）は、読む材料の値（`_material_fact`）。
    """
    axes = settings.cost_axes
    inputs = EffortFactInputs(ascent_m, stops)
    facts: dict[str, AxisFact] = {}
    for axis_id, seconds in penalty_by_axis.items():
        item = EFFORT_AXES.get(axis_id)
        number = None if item is None else EFFORT_ITEM_RULES[item].number
        fact: AxisFact | None
        if number is not None:
            value = None if number.shown is None else number.shown.value(inputs)
            fact = None if number.shown is None or value is None else AxisFact(
                label=number.shown.label, value=value, unit=number.shown.unit)
        else:
            material = (axes.burden[axis_id].burden.material if item is None
                        else rolling_resistance_material_id(settings.road_classes))
            fact = None if material is None else _material_fact(material, settings, materials, rows, seconds, distance_m)
        if fact is not None:
            facts[axis_id] = fact
    return facts


def _material_fact(material_id: str, settings: ModelSettings, materials: Mapping[str, MaterialColumn],
                   rows: np.ndarray, seconds: np.ndarray, distance_m: np.ndarray) -> AxisFact | None:
    """材料`material_id`の、秒`seconds`に一番効いた所の値（名前と単位は材料の宣言から）。区分の列なら区分の名前（秒が同じなら長い
    区分。値なしの区間しか無ければNone）、数の列なら材料の値のある区間のうち一番効いた区間の値（材料の無い区間の秒は取込の範囲全体の
    重さの平均から出て、その区間の値で説明できないので選ばない。値のある区間の秒がどれも0なら、効いた区間が無いのでNone）。"""
    spec = cast(MaterialSpec, material_spec(material_id, settings.road_classes))
    column = materials[material_id]
    if not isinstance(column, CategoricalColumn):
        values = np.asarray(column[rows], dtype=np.float64)
        known_seconds = np.where(np.isnan(values), 0.0, seconds)
        top = int(np.argmax(known_seconds))
        return AxisFact(label=spec.label, value=float(values[top]), unit=spec.unit) if known_seconds[top] > 0 else None
    codes = column.codes[rows]
    size = len(column.vocab)
    present = np.bincount(codes, minlength=size) > 0
    present[0] = False  # 値なし（区分の名前が無い）
    candidates = np.flatnonzero(present)
    if not len(candidates):
        return None
    by_seconds = np.bincount(codes, weights=seconds, minlength=size)[candidates]
    by_length = np.bincount(codes, weights=distance_m, minlength=size)[candidates]
    key = cast(str, column.vocab[candidates[np.lexsort((by_length, by_seconds))[-1]]])
    return AxisFact(label=value_label(spec.value_labels, key), value=None, unit="")


@njit(cache=True, nogil=True)
def avoidance_seconds(cost_scale: float | np.ndarray, travel_seconds: float | np.ndarray) -> float | np.ndarray:
    """避け方の倍率`cost_scale`が、区間の所要時間`travel_seconds`に足し引きして費用にする秒（費用 ＝ 所要時間 ＋ これ ＋ 代償。
    倍率は所要時間にだけ掛け、代償には掛けない）。数でも配列でも受ける。探索の費用（`_bin_costs`）と区間の内訳
    （`LegCostComposer.values_at_rows`）が同じ式を読む。"""
    return (cost_scale - 1.0) * travel_seconds


@njit(cache=True, nogil=True)
def ride_band_seconds(band_scale: float | np.ndarray, cost_seconds: float | np.ndarray) -> float | np.ndarray:
    """走りたい帯の倍率`band_scale`が、区間の費用`cost_seconds`（避け方の倍率を掛けた所要時間と代償の和）から下げる秒（0以下）。
    帯は所要時間だけでなく代償にも掛ける（信号や交通量の重い道でも、帯に沿えば同じ割合で安くなる）。探索の費用（`_bin_costs`）と
    区間の内訳（`LegCostComposer.values_at_rows`）が同じ式を読む。"""
    return (band_scale - 1.0) * cost_seconds


@njit(cache=True, nogil=True)
def _bin_costs(
    travel_seconds: np.ndarray,
    wait_seconds: np.ndarray,
    excluded: np.ndarray,
    cost_scale: np.ndarray,
    band_scale: np.ndarray,
    added_seconds: np.ndarray,
    full_row_index: np.ndarray,
    lazy_count: int,
) -> tuple[np.ndarray, np.ndarray]:
    """ビン1本の`(探索の行順の費用, 探索の行順の所要時間)`（どちらも`EDGE_VALUE_DTYPE`）。

    所要時間は走行時間に停止の待ちを足したもの。探索から除く区間は所要時間も費用も
    無限大にする（探索から見た通行可否をコストの下地だけで表すため）。費用は所要時間に避け方の秒（`avoidance_seconds`）と代償の秒
    （`domain/ledger_costs.py: LedgerCosts.bin_seconds`）を足し、帯の秒（`ride_band_seconds`）を足したもの。計算はfloat64で行い、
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


def _bin_cost_arrays(
    travel_seconds: np.ndarray, wait_seconds: np.ndarray, excluded: np.ndarray, cost_scale: np.ndarray,
    band_scale: np.ndarray, added_seconds: np.ndarray, full_row_index: np.ndarray, lazy_count: int,
) -> tuple[np.ndarray, np.ndarray]:
    """`_bin_costs`を、配列の型を揃えて呼ぶ（`domain/search_graph.py: kernel_array`）。"""
    return _bin_costs(
        kernel_array(travel_seconds, np.float64), kernel_array(wait_seconds, np.float64),
        kernel_array(excluded, np.bool_), kernel_array(cost_scale, np.float64), kernel_array(band_scale, np.float64),
        kernel_array(added_seconds, np.float64), kernel_array(full_row_index, np.int64), lazy_count,
    )


def compile_leg_cost_kernels(tuning: Tuning) -> None:
    """費用の組み立てのJIT（走行モデルとビンの仕上げ）を、本番と同じ引数の型で1回ずつ呼んでコンパイルする
    （`domain/search_kernels.py: compile_search_kernels`がイメージの組み立てで呼ぶ）。"""
    flat = ElevationProfiles(np.zeros(1, dtype=np.int64), np.full(1, 2, dtype=np.int32), np.ones(1, dtype=bool),
                             np.zeros(2, dtype=np.float32), along_fractions((), 2), FLAT, NO_GRADE_LIMIT)
    model = SegmentSpeedModel(RiderProfile.standard(20.0, tuning), profile_spans(flat, np.ones(1)), np.ones(1),
                              np.zeros(1), np.zeros(1), tuning)
    seconds = model.travel_seconds(np.zeros(1), np.zeros(1), np.full(1, STANDARD_TEMPERATURE_C))
    model.ride(np.zeros(1), np.zeros(1), np.full(1, STANDARD_TEMPERATURE_C), 1.0)
    _bin_cost_arrays(seconds, np.zeros(1), np.zeros(1, dtype=bool), np.ones(1), np.ones(1), np.zeros(1), np.zeros(1, dtype=int), 1)
    avoidance_seconds(np.ones(1), np.ones(1))  # 区間の内訳（`LegCostComposer.values_at_rows`）が配列で呼ぶ形
    ride_band_seconds(np.ones(1), np.ones(1))


class LegCostComposer:
    """bbox全体ぶんのコスト配列を、レグ（時刻オフセット・向き）ごとに合成する。
    材料の表・費用の軸の定義・0次フィルタ・lazy_graph行順の対応表はリクエスト内で共通のため1回だけ用意する。時刻に
    依らない計算（走行モデルの入力・停止の待ち・道のストレス）はリクエストに1回だけ求め、時刻ビンごとにはその時刻の風に依る
    計算だけを行う。"""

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
        self._parameters = parameters
        # 所要時間と費用の式が読む材料の値（材料の表の列をそのまま指す。切り出した区間の順）。
        self._static_material_arrays = dict(zip(search_materials.material_ids, search_materials.material_values, strict=True))
        self._categorical_material_arrays = dict(
            zip(search_materials.categorical_material_ids, search_materials.categorical_material_columns, strict=True)
        )
        # 探索から除く区間（費用を無限大にする）と、避け方の倍率（時刻で変わらない規制だけが効く。レグの判定がある区間は
        # レグの判定が替わる）。倍率は所要時間に掛けて探索の費用にし、予想の所要時間と代償には掛けない。
        self._avoidance = search_masks
        self.ride_bands = ride_bands
        #: 区間の費用が所要時間に対して下がる最小の倍率（好む側の段と走りたい帯の最小の倍率の積。どちらも無ければ1）。探索の見込み
        #: （`domain/route_search.py: heuristic_seconds`）を、費用の下界に保つよう緩める。レグの規制の判定で下がれば、そこで緩める。
        self.min_cost_scale = float(search_masks.cost_scale.min(initial=1.0)) * ride_bands.min_cost_scale
        self._weather_series = weather_series
        # 区間ごとに風と気温を引く入力（切り出した区間の順）。
        self._weather = WeatherContext.of(weather_series, search_materials)
        self.start = start
        self.speed_kmh = speed_kmh
        self._lazy_row_index = lazy_row_index
        # lazy行順の配列を切り出した区間の順へ戻す並べ替え表（`_lazy_row_index`の逆）。
        # `_lazy_row_index`は全単射ではない——同一Node間の並行Edgeは`build_lazy_road_graph`が
        # 1本だけ採るため、探索用グラフに載らないEdgeがある。載らない行は-1にする。
        self._full_row_index = np.full(len(search_materials.distance_m), -1, dtype=np.int64)
        self._full_row_index[lazy_row_index] = np.arange(len(lazy_row_index))
        self._cache: dict[tuple, LegCostArrays] = {}
        # 時刻ビン（`BinTime`と規制の判定の鍵が鍵）の合成。同じ鍵のビンは、レグの向きや開始時刻が違っても同じ中身なので、往路と
        # 帰りで使い回す。走行の模型（`_ledger_bin`）は風だけで決まるので、規制の判定に依らない。
        self._bins: dict[tuple[BinTime, bytes], _ComposedBin] = {}
        self._regulations = regulations
        self._regulation_margin_hours = settings.tuning.checked(
            REGULATION_MARGIN_MINUTES_ID, lambda v: v >= 0, "0以上") / 60.0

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

    def bin_time(self, hours: float) -> BinTime:
        """全区間を出発から`hours`時間後の時刻で合成するビンの、時刻の入力（`BinTime`）。"""
        return BinTime(self._weather_series.time_index(self.start, hours))

    def previous_run_from(self, hours: float) -> datetime | None:
        """出発から`hours`時間後までに前に出たrunの風を引くなら、その風に替わる時刻
        （`domain/wind.py: WeatherForecastSeries.previous_run_from`）。"""
        return self._weather_series.previous_run_from(self.start, hours)

    def _passage_time(self, passage_hours: np.ndarray) -> BinTime:
        """区間ごとの通過時刻（出発からの経過[h]、切り出した区間の順）で合成するビンの、時刻の入力（`BinTime`）。"""
        return BinTime(self._weather_series.time_index(self.start, passage_hours))

    def compose(
        self,
        label: str,
        offset_hours: float,
        direction: int,
        duration_hours: float | None = None,
        passage_hours: np.ndarray | None = None,
        regulation_hours: tuple[float, float] | None = None,
    ) -> LegCostArrays:
        """`direction=+1`なら起点から離れていく・`-1`なら向かっていくレグとして、
        そのレグを走る時刻の風でコスト配列を合成する。

        `duration_hours`（このレグに何時間かかる見込みか）を渡すと、レグの中を
        `TIME_BIN_HOURS`ごとのビンへ分けた配列（`cost_bins_lazy`）も併せて作る。到達時刻を
        ラベルとして持ち回れる探索はビンを引き、**経過時間の推定ではなく実際の経過時間**で
        風を評価する。`cost_lazy`等の代表値（時刻ラベルを持てない後ろ向き木が使う）はレグの中央のビン。

        `duration_hours`を渡さない場合はビン1本＝レグ全体を開始時刻で評価する。時刻ラベルを
        持てない探索（目的地から遡る木）だけは、前向き木が出した実際の到達時間を
        `passage_hours`（切り出した区間の順）として渡す。

        交通規制は、レグの見込みの時間帯（出発から`regulation_hours`の間。省くとレグの出発〜出発＋見込みの所要、到達時間を渡した
        レグはその最小〜最大）を前後に較正値の幅だけ広げた間で1回判定し、そのレグの全部のビンに当てる。
        """
        bin_count = self._bin_count(duration_hours)
        # `direction=-1`の`offset_hours`はレグの終了時刻のため、開始時刻へ直す。
        leg_start = offset_hours if direction > 0 else offset_hours - (duration_hours or 0.0)
        judgement = self._judgement(regulation_hours or self._leg_hours(leg_start, duration_hours, passage_hours))
        judged = judgement.key if judgement is not None else b""
        # ビンの区間の費用は区間の避け方だけで決まるので、曲がる所の禁止を含まない鍵で使い回す。
        cost_judged = judgement.cost_key if judgement is not None else b""
        if passage_hours is not None:
            key: tuple = ("passage", round(offset_hours, 3), direction, _array_digest(passage_hours), judged)
        else:
            key = (*_timed_leg_key(leg_start, bin_count, duration_hours), judged)
        cached = self._cache.get(key)
        if cached is not None:
            # 同じ内容を使い回すのは正しい（風が時刻で変わらないレグは1本で足りる）が、
            # 黙って返すと合成のログがレグの数だけ出ず、運用側から「復路の合成が走って
            # いない」と見える。使い回した事実を残す。
            logger.info("compose_leg_costs leg=%s mode=reused key=%s", label, key[0])
            return cached

        started = start_timer()
        steps_ms: dict[str, int] = {}
        reused_bins = 0
        if passage_hours is not None:
            bin_times: tuple[BinTime, ...] = (self._passage_time(passage_hours),)
            bins = [self._compose_bin(bin_times[0], judgement, steps_ms)]
        else:
            bin_times = tuple(self.bin_time(leg_start + k * TIME_BIN_HOURS) for k in range(bin_count))
            bins = []
            for time in bin_times:
                composed = self._bins.get((time, cost_judged))
                if composed is None:
                    composed = self._bins[(time, cost_judged)] = self._compose_bin(time, judgement, steps_ms)
                else:
                    reused_bins += 1
                bins.append(composed)
        # 代表はレグの中間地点が入るビン（ビンはレグの見込み時間より長く張られることがあり、
        # 単純な中央の添字だと終盤のビンへ寄る）。
        representative = bins[_representative_bin(len(bins), duration_hours)]

        finish_started = start_timer()
        leg = LegCostArrays(
            cost_lazy=representative.cost,
            travel_seconds_lazy=representative.travel,
            cost_bins_lazy=_stacked([composed.cost for composed in bins]),
            travel_bins_lazy=_stacked([composed.travel for composed in bins]),
            bin_seconds=TIME_BIN_HOURS * 3600.0 if len(bins) > 1 else np.inf,
            bin_times=bin_times,
            judgement=judgement,
        )
        add_elapsed_ms(steps_ms, "finish", finish_started)
        self._cache[key] = leg
        logger.info(
            "compose_leg_costs leg=%s bins=%d reused_bins=%d compose_ms=%d %s",
            label, len(bins), reused_bins, elapsed_ms(started), steps_note(steps_ms),
        )
        return leg

    @staticmethod
    def _leg_hours(leg_start: float, duration_hours: float | None, passage_hours: np.ndarray | None) -> tuple[float, float]:
        """規制を判定するレグの時間帯（出発からの時間）。"""
        if passage_hours is not None:
            finite = np.asarray(passage_hours, dtype=np.float64)
            finite = finite[np.isfinite(finite)]
            if len(finite):
                return float(finite.min()), float(finite.max())
        return leg_start, leg_start + (duration_hours or 0.0)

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

    def to_full_row_order(self, lazy_values: np.ndarray) -> np.ndarray:
        """lazy行順（探索が使う並び）の配列を切り出した区間の順へ戻す。

        探索用グラフに載らないEdge（並行Edgeのうち採られなかった方）はNaNになる。
        """
        values = np.asarray(lazy_values, dtype=float)
        result = np.full(len(self._full_row_index), np.nan)
        mapped = self._full_row_index >= 0
        result[mapped] = values[self._full_row_index[mapped]]
        return result

    def _bin_count(self, duration_hours: float | None) -> int:
        """レグを何本の時刻ビンへ分けるか。見込み所要時間が無ければ1本。

        上限（`MAX_TIME_BINS`）を置くのは、ビン1本ごとにbbox全体のコスト合成が1回走るため
        ——長距離ほど風の変化を細かく追えるが、そのぶん生成が遅くなる。
        """
        if duration_hours is None:
            return 1
        return int(min(MAX_TIME_BINS, max(1, math.ceil(duration_hours / TIME_BIN_HOURS))))

    def values_at_rows(self, rows: np.ndarray, time: BinTime, judgement: RegulationJudgement | None) -> LegValues:
        """経路上の行`rows`（切り出した区間の順の行番号）だけを、時刻ビンの時刻`time`（`LegCostArrays.bin_times`の1つ）と
        レグの交通規制の判定`judgement`（`LegCostArrays.judgement`）で合成し直した表示の値。"""
        avoidance = judgement.masks if judgement is not None else self._avoidance
        rows = np.asarray(rows, dtype=np.int64)
        headwind, crosswind, temperature = self._weather.take(rows).components(time.take(rows).forecast)
        inputs = self._travel_inputs
        travel_seconds, penalty_by_axis = self._ledger.row_seconds(inputs.model, headwind, crosswind, temperature, rows)
        # 探索の費用（`_bin_costs`）のうち、避け方の倍率が所要時間から足し引きした分と、帯の倍率が区間の費用（避け方を掛けた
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

    def missing_travel_data_share(self, rows: np.ndarray) -> float | None:
        """切り出した区間の順の行`rows`の距離のうち、所要時間の計算で値が欠けて埋めた長さの割合（埋め方は
        `MISSING_TRAVEL_DATA_WORDING`）。坂は測れない間（`unknown_m`）の長さだけを数え、停止要因の件数か土地被覆の割合の無い区間は
        区間の全体を数える（`_travel_inputs`と風の高さの倍率が埋めるのと同じ欠けを見る）。区間の長さで数えると、短い間の揺れ1か所で
        割合が何倍にもなる。距離の合計が0ならNone。"""
        distance = self._search_materials.distance_m[rows]
        total = float(distance.sum())
        if total <= 0:
            return None
        whole_missing = self._search_materials.wind_heights.filled()[rows]
        for material_id in stop_count_material_ids():
            whole_missing |= np.isnan(self._static_material_arrays[material_id][rows])
        filled = np.where(whole_missing, distance, self._travel_inputs.model.unknown_m[rows])
        return round(float(filled.sum()) / total, 4)

    @cached_property
    def _ledger(self) -> LedgerCosts:
        """費目の帳簿の式。道のストレスは時刻に依らないので、ここで1回だけ求める。"""
        return LedgerCosts.for_model(self._parameters, self._travel_inputs.model, self._burden_per_km)

    @cached_property
    def _burden_per_km(self) -> dict[str, np.ndarray]:
        """道のストレスの軸id→区間ごとの1kmあたりの重さ。"""
        return burden_weights(self._settings.cost_axes, self._parameters, self._materials, self._burden_fills)

    def turn_penalty_by_axis(self, kickoffs: float) -> dict[str, float]:
        """曲がる所の漕ぎ出し`kickoffs`回の代償の秒（軸id → 秒。`LedgerCosts.turn_penalty_by_axis`）。"""
        return self._ledger.turn_penalty_by_axis(kickoffs)

    def transition_costs(self, turn_search_seconds: np.ndarray, turn_kickoffs: np.ndarray) -> np.ndarray:
        """曲がる所の費用（秒、遷移ごと）。探索の重み（時間に罰を足したもの）に漕ぎ出しの代償を足したもの。"""
        return self._ledger.transition_costs(turn_search_seconds, turn_kickoffs)

    def _compose_bin(self, time: BinTime, judgement: RegulationJudgement | None, steps_ms: dict[str, int]) -> _ComposedBin:
        """時刻`time`と交通規制の判定`judgement`で1本ぶん合成する。段ごとの時間を`steps_ms`へ足す。体力と道のストレスは風と気温
        だけで決まる。欠けは取込の範囲全体の平均で埋める（`material_fills`・`burden_fills`）。"""
        avoidance = judgement.masks if judgement is not None else self._avoidance
        started = start_timer()
        travel_seconds, added_seconds = self._ledger_bin(time)
        add_elapsed_ms(steps_ms, "speed", started)
        started = start_timer()
        cost, travel = _bin_cost_arrays(
            travel_seconds, self._travel_inputs.wait_seconds, avoidance.excluded, avoidance.cost_scale, self.ride_bands.cost_scale,
            added_seconds,
            self._full_row_index, len(self._lazy_row_index),
        )
        add_elapsed_ms(steps_ms, "finish", started)
        return _ComposedBin(cost, travel)

    def _ledger_bin(self, time: BinTime) -> tuple[np.ndarray, np.ndarray]:
        """費目の帳簿の式の、時刻`time`の区間ごとの`(走行時間, 代償の秒)`。"""
        return self._ledger.bin_seconds(self._travel_inputs.model,
                                        *self._weather.components(time.forecast))

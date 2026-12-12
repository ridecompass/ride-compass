"""地図のレンズの色の物差し（緑の端と一番濃い赤の端を、軸の事実の値で持つ。`domain/cost_axes.py: LensScale`）を、事実の値で刻んだ段
（境目は1kmあたりの代償の秒）へ読み替える。段に名前は付けない（地図は色で負荷の大小を見せ、色の理由を文で言わない）。

条件は、標準の人（巡航速度`domain/route_request.py: ASSUMED_SPEED_KMH`）・標準の利用者の値（つまみと倍率）・その事実のほかは平らで
舗装・無風・止まらない1kmの道。事実の値の道を費用の式（`domain/leg_costs.py: travel_inputs`と同じ走行の模型と
`domain/ledger_costs.py: LedgerCosts.penalty_by_axis`）へ通して秒を求める——別の換算の式を持たない。

- 数で言う体力の費目は費目の決まりの物差しの事実（`domain/cost_axes.py: EffortNumberFact.lens_road`）、数値の材料の道のストレスの軸は材料の値、
  総合は秒そのもので、緑の端から赤の端までを等分に刻む（秒は事実に比例しないので、事実の値で均等に色が変わるよう、刻みごとに境目を置く）。
- ほかの体力の費目（転がり抵抗の分け方）と区分の材料の道のストレスの軸は、緑の端の区分から赤の端の区分までの区分の秒に境目を置く。
"""

from collections.abc import Callable, Iterable

import numpy as np

from app.domain.attributes import CategoricalColumn
from app.domain.axis_templates import evaluate_breakpoint_linear
from app.domain.cost_axes import EFFORT_AXES, EFFORT_ITEM_RULES, CategoricalBurden, LensBands, LensScale
from app.domain.cost_preference import CostPreference
from app.domain.cycling_speed import STANDARD_TEMPERATURE_C, RiderProfile, SegmentSpeedModel, crr_for_surface
from app.domain.elevation_profile import FLAT, NO_GRADE_LIMIT, ElevationProfiles, ProfileSpans, along_fractions, profile_spans
from app.domain.ledger_costs import LedgerCosts, LedgerParameters, ledger_parameters
from app.domain.lens_total import TOTAL_LENS_ID, lens_band_edges, round_lens_values
from app.domain.model_settings import ModelSettings
from app.domain.route_request import ASSUMED_SPEED_KMH
from app.domain.tuning import BASE_CRR_ID, LENS_SCALE_STEPS_ID

_ROAD_M = 1000.0

#: 段の境目の秒を求める利用者の値（標準のつまみと倍率）。利用者の値がこれと違うと、同じ事実の道が別の段の色で塗られる。
_PREFERENCE = CostPreference()

def lens_bands(settings: ModelSettings) -> dict[str, LensBands]:
    """レンズid（総合と軸id）→ 地図のレンズの段。"""
    axes = settings.cost_axes
    parameters = ledger_parameters(_PREFERENCE, settings.tuning)
    steps = int(settings.tuning.value(LENS_SCALE_STEPS_ID))

    def seconds_of(axis_id: str) -> Callable[..., np.ndarray]:
        return lambda **road: _axis_seconds_per_km(settings, parameters, axis_id, **road)

    result = {TOTAL_LENS_ID: _numeric(axes.total_lens.scale, steps, lambda v: v)}
    for axis_id, item in EFFORT_AXES.items():
        seconds, scale = seconds_of(axis_id), axes.effort[axis_id].scale
        number = EFFORT_ITEM_RULES[item].number
        if number is not None:
            result[axis_id] = _numeric(scale, steps, lambda v: seconds(**{number.lens_road: v}))
        else:
            keys = list(settings.road_classes.rolling_resistance_tuning_ids())
            per_key = seconds(surface=CategoricalColumn.encode(keys)) if keys else np.zeros(0)
            result[axis_id] = _classes(scale, keys, per_key)
    for axis_id, axis in axes.burden.items():
        burden, seconds = axis.burden, seconds_of(axis_id)
        if isinstance(burden, CategoricalBurden):
            keys = list(burden.per_km)
            per_key = seconds(burden=np.array([burden.per_km[key] for key in keys], dtype=np.float64))
            result[axis_id] = _classes(axis.scale, keys, per_key)
        else:
            points = burden.points
            result[axis_id] = _numeric(axis.scale, steps, lambda v: seconds(burden=evaluate_breakpoint_linear(v, points)))
    return result


def _numeric(scale: LensScale, steps: int, seconds_of: Callable[[np.ndarray], np.ndarray]) -> LensBands:
    """緑の端から赤の端までを`steps`に等分した事実の値（緑の端を除く）ごとに境目を置いた段（`_bands`。緑の端より小さい値は
    最初の段、赤の端より大きい値は最後の段に入る）。"""
    ticks = np.linspace(float(scale.green), float(scale.red), steps + 1)
    seconds = np.maximum.accumulate(np.asarray(seconds_of(ticks), dtype=np.float64))
    return _bands(float(seconds[0]), seconds[1:])


def _classes(scale: LensScale, keys: list[str], seconds: np.ndarray) -> LensBands:
    """緑の端の区分から赤の端の区分までの区分の秒に境目を置いた段（`_bands`。端より軽い・重い区分は端の段）。"""
    by_key = dict(zip(keys, (float(value) for value in seconds), strict=True))
    low, high = sorted((by_key[str(scale.green)], by_key[str(scale.red)]))
    return _bands(low, [min(max(value, low), high) for value in by_key.values()])


def _bands(green: float, edges: Iterable[float]) -> LensBands:
    """緑の端の秒`green`と境目の秒`edges`の段。境目は`domain/lens_total.py: lens_band_edges`で切り下げ、同じ境目を重ねず、緑の端の
    道の値（`domain/lens_total.py: round_lens_values`で丸めたもの）以下の境目は置かない——緑の端の道はいつも最初の段に入る。"""
    painted_green = float(round_lens_values(green))
    return LensBands(thresholds=sorted({edge for edge in lens_band_edges(list(edges)).tolist() if edge > painted_green}))


def _axis_seconds_per_km(settings: ModelSettings, parameters: LedgerParameters, axis_id: str, *,
                         grade_percent: np.ndarray | None = None, headwind_ms: np.ndarray | None = None,
                         kickoffs: np.ndarray | None = None, surface: CategoricalColumn | None = None,
                         burden: np.ndarray | None = None) -> np.ndarray:
    """標準の人が、渡した事実だけを持つ1kmの道を走ったときの、軸`axis_id`の代償の秒（道ごと）。`burden`は道のストレスの軸
    `axis_id`の1kmあたりの重さ。"""
    n = len(next(v for v in (grade_percent, headwind_ms, kickoffs, surface, burden) if v is not None))
    grade = np.zeros(n) if grade_percent is None else np.asarray(grade_percent, dtype=np.float64)
    tuning, axes = settings.tuning, settings.cost_axes
    crr = (np.full(n, tuning.value(BASE_CRR_ID)) if surface is None
           else crr_for_surface(surface, settings.road_classes, tuning))
    model = SegmentSpeedModel(RiderProfile.standard(ASSUMED_SPEED_KMH, tuning), _uniform_slopes(grade),
                              np.full(n, _ROAD_M), crr, np.zeros(n) if kickoffs is None else kickoffs, tuning)
    ledger = LedgerCosts.for_model(parameters, model, {
        burden_id: burden if burden is not None and burden_id == axis_id else np.zeros(n) for burden_id in axes.burden})
    wind = np.zeros(n) if headwind_ms is None else np.asarray(headwind_ms, dtype=np.float64)
    return ledger.row_seconds(model, wind, np.zeros(n), np.full(n, STANDARD_TEMPERATURE_C))[1][axis_id]


def _uniform_slopes(grade_percent: np.ndarray) -> ProfileSpans:
    """道ごとに、一様に登る2点の断面。標高の平均を海面（0m）に置く（空気を坂の大きさで変えない）。"""
    n = len(grade_percent)
    rise = grade_percent / 100.0 * _ROAD_M
    elevation = np.column_stack([-rise / 2, rise / 2]).astype(np.float32).ravel()
    return profile_spans(ElevationProfiles(np.arange(n, dtype=np.int64) * 2, np.full(n, 2, dtype=np.int32),
                                           np.ones(n, dtype=bool), elevation, np.tile(along_fractions((), 2), n), FLAT,
                                           NO_GRADE_LIMIT),
                         np.full(n, _ROAD_M))

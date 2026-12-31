"""費目の帳簿から、道1本と曲がる所の費用（秒）を組む式。

    費用 ＝ 避け方の倍率 × 所要時間 ＋ つまみ ×（α × Σ 倍率 × 体力 ÷ 平地の出力 ＋ β × Σ 倍率 × 道のストレス）

- 体力は、平地の出力を越えて踏んだJに、踏みたい出力（上限で切る前）と平地の出力の比の`γ`乗の重みを掛けたもの
  （`domain/cycling_speed.py: SegmentSpeedModel.ride`）。平地の出力で割ると「平地をその秒だけ走る体力」になる。
- 道のストレスは、道のストレスの軸（`domain/cost_axes.py: BurdenAxis`）の1kmあたりの重さ × km（重さ1の道に換算したkm）。βは
  換算したkm1つを何秒とみなすか。
- 倍率は軸ごと（費目と1対1）の利用者の値で、書いていない軸は標準の1。数えない軸（`LedgerParameters.counts`）は組まず、その費目は
  費用にも内訳にも入らない。つまみは代償の全体に掛ける利用者の強さ。α・βは標準の人の好みの交換比（定義）、γは体力の
  重みの曲がり方で、どれも全部の軸に共通なので較正値。避け方の倍率（`domain/road_avoidance.py: level_multipliers`）は
  所要時間にだけ掛け、代償には掛けない。代償の項はどれも0以上で、費用が所要時間を下回るのは、所要時間を割り引く
  「好む」の区間だけ。
"""

from collections.abc import Callable, Mapping
from dataclasses import dataclass

import numpy as np

from app.domain.cost_preference import STANDARD_COST_FACTOR, CostPreference
from app.domain.cost_axes import EFFORT_AXES, EFFORT_ITEM_RULES
from app.domain.cycling_speed import Joins, SegmentRide, SegmentSpeedModel
from app.domain.tuning import Tuning


#: 曲がる所の漕ぎ出しを数える体力の費目（決まりのうち1つだけ。2つ以上か0なら読み込みで落ちる）。
(_KICKOFF_ITEM,) = [item for item, rule in EFFORT_ITEM_RULES.items() if rule.kickoff]


@dataclass(frozen=True)
class LedgerParameters:
    """費用の式の利用者の値（つまみ・軸ごとの倍率・数える軸）と較正値（α・β・γ）。"""

    #: 代償の全体に掛ける利用者のつまみ（標準は1）。
    strength: float
    multipliers: Mapping[str, float]
    effort_alpha: float
    burden_seconds_per_km: float
    effort_weight_exponent: float
    #: 軸idを数えるか（`CostPreference.counts`）。
    counts: Callable[[str], bool]

    def multiplier(self, axis_id: str) -> float:
        return self.multipliers.get(axis_id, STANDARD_COST_FACTOR)

    def standard_seconds(self, axis_seconds: Mapping[str, float]) -> float:
        """この値で求めた軸ごとの代償の秒`axis_seconds`の和を、つまみと倍率が標準の人の秒に直したもの（数えない軸は入らないまま）。"""
        return sum(seconds / (self.strength * self.multiplier(axis_id)) for axis_id, seconds in axis_seconds.items())


def ledger_parameters(preference: CostPreference, tuning: Tuning) -> LedgerParameters:
    """利用者の値`preference`と較正値`tuning`で組む。標準の人の値は`CostPreference()`で組む。"""
    return LedgerParameters(
        strength=preference.strength,
        multipliers=preference.multipliers,
        counts=preference.counts,
        effort_alpha=tuning.checked("cost.effort_alpha", lambda v: v >= 0, "0以上"),
        burden_seconds_per_km=tuning.checked("cost.burden_seconds_per_km", lambda v: v >= 0, "0以上"),
        effort_weight_exponent=tuning.value("cost.effort_weight_exponent"),
    )


class LedgerCosts:
    """1回の生成の、道1本と曲がる所の代償の秒を組む。道のストレスは時刻に依らないので1回だけ求め、体力は風の時刻ごとに渡す。"""

    def __init__(self, parameters: LedgerParameters, flat_power_w: float, kickoff_j: float,
                 burden_per_km: Mapping[str, np.ndarray], distance_m: np.ndarray) -> None:
        """`flat_power_w`は平地の出力、`kickoff_j`は重みを掛けた漕ぎ出し1回の体力（`SegmentSpeedModel.kickoff_effort_j`）、
        `burden_per_km`は数える道のストレスの軸ごとの区間の1kmあたりの重さ（`domain/leg_costs.py: burden_weights`）、`distance_m`は区間の
        長さ。走行の模型から組むときは`for_model`。"""
        multiplier = parameters.multiplier
        self._weight_exponent = parameters.effort_weight_exponent
        #: 数える体力の軸（`EFFORT_AXES`の順）と、その費目の倍率。
        self._effort_axes = {axis_id: item for axis_id, item in EFFORT_AXES.items() if parameters.counts(axis_id)}
        self._item_multipliers = {item: multiplier(axis_id) for axis_id, item in self._effort_axes.items()}
        #: 体力1J（重み付き）あたりの代償の秒。区間の体力と曲がる所の漕ぎ出しに同じ換算で掛ける。
        self._seconds_per_j = parameters.strength * parameters.effort_alpha / flat_power_w
        #: 漕ぎ出しの費目（慣性）を持つ軸。無効ならNoneで、曲がる所の漕ぎ出しも数えない。
        self._kickoff_axis_id = next(
            (axis_id for axis_id, item in self._effort_axes.items() if item == _KICKOFF_ITEM), None)
        self._kickoff_seconds = (
            0.0 if self._kickoff_axis_id is None
            else self._seconds_per_j * self._item_multipliers[_KICKOFF_ITEM] * kickoff_j)
        #: 数える道のストレスの軸ごとの、区間ごとの代償の秒（時刻に依らない）。
        distance_km = np.asarray(distance_m, dtype=np.float64) / 1000.0
        self._burden_axis_seconds = {
            axis_id: parameters.strength * parameters.burden_seconds_per_km * multiplier(axis_id)
            * np.asarray(per_km, dtype=np.float64) * distance_km
            for axis_id, per_km in burden_per_km.items()
        }

    @classmethod
    def for_model(cls, parameters: LedgerParameters, model: SegmentSpeedModel,
                  burden_per_km: Mapping[str, np.ndarray]) -> "LedgerCosts":
        """走行の模型`model`の平地の出力・漕ぎ出しの体力（式の重み`γ`を掛けたもの）・区間の長さと、道のストレスの軸ごとの区間の
        1kmあたりの重さ（`domain/leg_costs.py: burden_weights`）で組む。"""
        return cls(parameters, model.flat_power_w, model.kickoff_effort_j(parameters.effort_weight_exponent),
                   burden_per_km, model.distance_m)

    def penalty_by_axis(self, ride: SegmentRide, rows: np.ndarray | None = None) -> dict[str, np.ndarray]:
        """軸id → 区間ごとの代償の秒（体力の軸は つまみ × α × 倍率 × 体力 ÷ 平地の出力、道のストレスの軸は つまみ × β × 倍率 ×
        重さ×km）。数える軸だけを、体力の軸を`EFFORT_AXES`の順、続けて道のストレスの軸で、和が`penalty_seconds`。`ride`は重みを掛けた体力の内訳で、
        区間の行`rows`だけを走ったもの（`domain/cycling_speed.py: SegmentSpeedModel.ride`に`rows`を渡したもの）なら`rows`も渡す。"""
        burden = self._burden_axis_seconds if rows is None else {
            axis_id: seconds[rows] for axis_id, seconds in self._burden_axis_seconds.items()}
        return self._effort_by_axis(ride) | burden

    def _effort_by_axis(self, ride: SegmentRide) -> dict[str, np.ndarray]:
        """`penalty_by_axis`のうち、体力の軸。"""
        return {
            axis_id: self._seconds_per_j * self._item_multipliers[item] * EFFORT_ITEM_RULES[item].ride_j(ride)
            for axis_id, item in self._effort_axes.items()
        }

    def penalty_seconds(self, ride: SegmentRide) -> np.ndarray:
        """区間ごとの代償の秒（所要時間に足す分。つまみ × (α × 体力 ＋ 道のストレス)）。`ride`は重みを掛けた体力の内訳。"""
        return np.asarray(sum(self.penalty_by_axis(ride).values(), np.zeros(len(ride.seconds))), dtype=np.float64)

    def row_seconds(self, model: SegmentSpeedModel, headwind_ms: np.ndarray, crosswind_ms: np.ndarray,
                    temperature_c: np.ndarray, rows: np.ndarray | None = None,
                    entering_ms: np.ndarray | None = None) -> tuple[np.ndarray, dict[str, np.ndarray]]:
        """区間の行`rows`（省略すると全部）だけを風の成分と気温（`rows`の並び）と入る速さ`entering_ms`（`SegmentSpeedModel.ride`）で走った
        ときの`(走行時間, 軸ごとの代償の秒)`（`penalty_by_axis`）。"""
        ride = model.ride(headwind_ms, crosswind_ms, temperature_c, self._weight_exponent, rows, entering_ms)
        return ride.seconds, self.penalty_by_axis(ride, rows)

    def turn_penalty_by_axis(self, kickoffs: float) -> dict[str, float]:
        """曲がる所の漕ぎ出し`kickoffs`回の代償の秒を、その費目（慣性）を持つ軸へ（軸id → 秒）。曲がる所の損は、その軸の損の
        うち通る道筋で決まる分で、軸と別の行を持たない。その軸が無効なら空。"""
        return {} if self._kickoff_axis_id is None else {self._kickoff_axis_id: kickoffs * self._kickoff_seconds}

    def joined_seconds(
        self, model: SegmentSpeedModel, headwind_ms: np.ndarray, crosswind_ms: np.ndarray, temperature_c: np.ndarray, joins: Joins,
    ) -> tuple[tuple[np.ndarray, np.ndarray], tuple[np.ndarray, np.ndarray]]:
        """風の成分と気温で走ったときの、区間ごとの`(走行時間, 代償の秒)`と、遷移ごとの、前の区間の勢いで変わる`(走行時間, 代償の秒)`
        （`SegmentSpeedModel.ride_joined`。体力の重みは式の`γ`で掛ける）。"""
        ride, change = model.ride_joined(headwind_ms, crosswind_ms, temperature_c, self._weight_exponent, joins)
        effort = sum(self._effort_by_axis(change).values(), np.zeros(1, dtype=np.float32))
        return (ride.seconds, self.penalty_seconds(ride)), (change.seconds, np.broadcast_to(effort, change.seconds.shape))

    def transition_costs(self, turn_seconds: np.ndarray, turn_kickoffs: np.ndarray) -> np.ndarray:
        """曲がる所の費用（秒、遷移ごと。`turn_seconds`の型のまま）: 曲がる時間に、漕ぎ出しの回数 × 漕ぎ出し1回の代償を足したもの。
        区間の止まる出来事と同じ換算。"""
        if self._kickoff_seconds == 0.0:
            return turn_seconds
        return turn_seconds + turn_kickoffs * turn_seconds.dtype.type(self._kickoff_seconds)

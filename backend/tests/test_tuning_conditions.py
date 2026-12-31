"""較正値を使う計算が、その値では成り立たないときに較正値を名指して止まること（`domain/tuning.py: require_tuning`と、
それを呼ぶ所）。管理画面の保存は値を断らないので、壊れる値で探索・派生の作り直しが壊れた結果（負の費用・NaN・SQLの失敗）を
出さずに止まり、管理者が直す較正値を文から引けることを見る。

範囲を宣言した較正値（`domain/tuning.py: TuningParameter.allowed`）の全部について、使う所が範囲の外の値1つで止まることを見る
（範囲の両側は宣言が持つ）。探索の値は管理APIの書き口（`services/tuning_service.py: TuningService.save_value`）で置き、
テストの後に足場が元の値へ戻す。派生の段と道路網の配列は較正値を引数で受ける。

ここで見ないもの:
- 止まったルート生成の失敗の文が利用者へ届くこと → 失敗の文の決め方（`api/failure_replies.py: failure_reply`）が例外の文をそのまま返す
- 較正値の値が表から読まれること → `test_tuning_overrides.py`
"""

import math
from collections.abc import Callable

import numpy as np
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.batch.derive_cli import STAGES
from app.domain import cycling_speed, ledger_costs, traffic
from app.domain.cost_preference import CostPreference
from app.domain.elevation_profile import profile_spans
from app.domain.map_marks import ride_band_cost_multiplier
from app.domain.road_avoidance import level_multipliers
from app.domain.route_rules import RouteRules, finish_gap
from app.domain.stop_events import STOP_EVENT_KINDS, event_seconds_parameter_id, event_share_parameter_id
from app.domain.tuning import (
    LANDCOVER_RING_INNER_ID,
    LANDCOVER_RING_OUTER_ID,
    TUNING_PARAMETERS,
    TUNING_PARAMETERS_BY_ID,
    TURN_BEARING_DISTANCE_ID,
    TuningRange,
    TuningValueError,
    current_tuning,
    require_tuning,
)
from app.infrastructure.road_graph_repository import RoadGraphRepository
from app.infrastructure.tuning_overrides import TuningOverrideStore
from app.services.tuning_service import TuningService
from tests.conftest import raw_connection
from tests.profile_fixture import profiles as road_profiles
from tests.tuning_fixture import TUNING

#: DBを読むテストだけに付ける（PostGIS統合テストのループはファイルで共有する）。
_ON_DATABASE = pytest.mark.asyncio(loop_scope="module")

_PARAM = "speed.walking_kmh"


@pytest.mark.parametrize(("value", "holds", "refused"), [
    (1.0, True, False),
    (1.0, False, True),
    (math.nan, True, True),
])
def test_a_value_is_refused_when_the_condition_fails_or_it_is_not_finite(value, holds, refused):
    """条件を満たしても有限でない値は断る——無限大・NaNは比べ方によって条件を通り、費用を無限大・NaNにする。"""
    if not refused:
        require_tuning({_PARAM: value}, holds, "条件C")
        return
    with pytest.raises(TuningValueError) as raised:
        require_tuning({_PARAM: value}, holds, "条件C")
    message = str(raised.value)
    assert TUNING_PARAMETERS_BY_ID[_PARAM].label in message and _PARAM in message and repr(value) in message
    assert "条件C" in message


def _speed_model() -> None:
    tuning = current_tuning()
    cycling_speed.SegmentSpeedModel(cycling_speed.RiderProfile.standard(20.0, tuning),
                                    profile_spans(road_profiles([0.0, 0.0]), np.array([1000.0])),
                                    np.array([1000.0]), np.array([TUNING["speed.crr"]]), np.zeros(1), tuning)


def _ledger() -> None:
    ledger_costs.ledger_parameters(CostPreference(), current_tuning())


def _route_rules() -> None:
    RouteRules.of(current_tuning())


def _event_uses() -> dict[str, Callable[[], object]]:
    uses: dict[str, Callable[[], object]] = {}
    for kind in STOP_EVENT_KINDS:
        def use(kind=kind) -> object:
            return traffic.stop_event(kind.group, kind.name, current_tuning())
        uses[event_share_parameter_id(kind.group, kind.name)] = use
        uses[event_seconds_parameter_id(kind.group, kind.name)] = use
    return uses


#: 探索で使う所（入口が写した束を受ける計算）。範囲を宣言した較正値のうち、派生の段と道路網の配列が受けるものの外の全部。
_SEARCH_USES: dict[str, Callable[[], object]] = {
    **_event_uses(),
    "stop.slowed_speed_ratio": lambda: traffic.stop_event("stop", "signal", current_tuning()),
    "cost.effort_alpha": _ledger,
    "cost.burden_seconds_per_km": _ledger,
    "speed.mass_kg": _speed_model,
    "speed.extra_power_per_force": _speed_model,
    "speed.max_climb_power_ratio": _speed_model,
    "speed.walking_kmh": _speed_model,
    "speed.carrying_kmh": _speed_model,
    "avoidance.avoid_cost_multiplier": lambda: level_multipliers(current_tuning()),
    "avoidance.prefer_cost_multiplier": lambda: level_multipliers(current_tuning()),
    "avoidance.ride_band_cost_multiplier": lambda: ride_band_cost_multiplier(current_tuning()),
    "search.distance_tolerance_ratio": _route_rules,
    "search.same_place_m": _route_rules,
    "search.least_gain_ratio": _route_rules,
    "search.finish_gap_ratio": lambda: finish_gap(current_tuning()),
}
#: 派生の段が受ける較正値（段 → 範囲を宣言したid）。
_STAGE_USES = [(stage, param_id) for stage in STAGES for param_id in stage.tuning.values()
               if TUNING_PARAMETERS_BY_ID[param_id].allowed is not None]
#: 道路網の配列を作る読み出しが受ける較正値。
_NETWORK_USES = {TURN_BEARING_DISTANCE_ID}


@_ON_DATABASE
async def test_the_speed_model_stops_when_the_rider_cannot_ride_on_the_flat(road_graph_session: AsyncSession):
    """体格と機材の組で平地の出力が0以下になると、体力と所要時間が負か NaN になる。"""
    await TuningService(road_graph_session, TuningOverrideStore(road_graph_session)).save_value(
        TUNING_PARAMETERS_BY_ID["speed.cda_m2"], -1.0)

    with pytest.raises(TuningValueError, match="speed.cda_m2"):
        _speed_model()


def _outside(allowed: TuningRange | None) -> float:
    assert allowed is not None
    return next(value for value in (-2.0, 0.0, 1.5, 90.0) if not allowed.holds(value))


def test_every_declared_range_has_a_use_that_stops_outside_it():
    """範囲を宣言したのに使う所が確かめなければ、管理画面の説明が約束する範囲の外の値で、壊れた結果のまま流れる。"""
    declared = {p.id for p in TUNING_PARAMETERS if p.allowed is not None}
    assert declared == set(_SEARCH_USES) | {param_id for _, param_id in _STAGE_USES} | _NETWORK_USES


@_ON_DATABASE
@pytest.mark.parametrize("param_id", list(_SEARCH_USES))
async def test_a_search_stops_naming_a_value_it_cannot_compute_with(road_graph_session: AsyncSession, param_id):
    parameter = TUNING_PARAMETERS_BY_ID[param_id]
    await TuningService(road_graph_session, TuningOverrideStore(road_graph_session)).save_value(
        parameter, _outside(parameter.allowed))

    with pytest.raises(TuningValueError, match=param_id):
        _SEARCH_USES[param_id]()


@_ON_DATABASE
@pytest.mark.parametrize(("stage", "param_id"), _STAGE_USES, ids=[f"{stage.name}-{param_id}" for stage, param_id in _STAGE_USES])
async def test_a_rebuild_stage_stops_naming_a_value_it_cannot_run_with(road_graph_engine, stage, param_id):
    async with raw_connection() as conn:
        with pytest.raises(TuningValueError, match=param_id):
            await stage.run(conn, TUNING | {param_id: _outside(TUNING_PARAMETERS_BY_ID[param_id].allowed)}, None)


@_ON_DATABASE
async def test_landcover_stops_when_its_inner_band_reaches_the_outer_one(road_graph_engine):
    """内の幅が外の幅に届けば帯が空になり、どの区間も土地被覆の割合を持たないまま作り直しが成功で終わる。"""
    [stage] = [stage for stage in STAGES if stage.name == "landcover"]
    async with raw_connection() as conn:
        with pytest.raises(TuningValueError, match=LANDCOVER_RING_INNER_ID):
            await stage.run(conn, TUNING | {LANDCOVER_RING_INNER_ID: TUNING[LANDCOVER_RING_OUTER_ID]}, None)


@_ON_DATABASE
async def test_the_network_stops_naming_a_value_its_sql_cannot_run_with(road_graph_repository: RoadGraphRepository):
    with pytest.raises(TuningValueError, match=TURN_BEARING_DISTANCE_ID):
        road_graph_repository.stream_network_edges(1, {TURN_BEARING_DISTANCE_ID: -1.0})

"""テストが置く較正値（id → 値）。本番は起動で表`tuning_overrides`から全部を読み、行の無い宣言があれば起動しない。

テストは`conftest.py`がテストごとにこの値を置く。テストはこの値から入力を組み、値を差し替えない。値で受ける計算には束`TUNED`を渡す。
"""

from app.domain.stop_events import WAIT_PASSAGES, event_seconds_parameter_id, event_share_parameter_id, wait_event_name
from app.domain.tuning import Tuning

TUNING = {
    'turn.slow_left_share': 1.0,
    'turn.slow_left_seconds': 2.0,
    'turn.slow_right_share': 1.0,
    'turn.slow_right_seconds': 12.0,
    'turn.uturn_share': 1.0,
    'turn.uturn_seconds': 60.0,
    'turn.straight_max_deg': 30.0,
    'stop.signal_share': 0.5,
    'stop.signal_seconds': 42.0,
    'stop.crossing_share': 0.0,
    'stop.crossing_seconds': 5.0,
    'stop.stop_share': 1.0,
    'stop.stop_seconds': 8.0,
    'stop.level_crossing_share': 1.0,
    'stop.level_crossing_seconds': 25.0,
    'stop.barrier_share': 1.0,
    'stop.barrier_seconds': 8.0,
    'stop.slowed_speed_ratio': 0.5,
    'signal.match_radius_m': 25.0,
    'regulation.margin_minutes': 30.0,
    'divided.named_gap_m': 40.0,
    'divided.geometric_gap_m': 15.0,
    'divided.bearing_tolerance_deg': 45.0,
    'landcover.min_valid_pixels': 20.0,
    'place.chain_merge_radius_m': 30.0,
    'place.contact_merge_radius_m.scenic': 200.0,
    'place.contact_merge_radius_m.lodging': 30.0,
    'place.contact_merge_radius_m.bath': 30.0,
    'place.contact_merge_radius_m.bicycle': 30.0,
    'place.heritage_merge_radius_m': 1000.0,
    'elevation.structure_ground_search_m': 50.0,
    'elevation.structure_slope_floor': 0.015,
    'elevation.max_plausible_grade_percent': 40.0,
    'elevation.steepest_min_interval_m': 2.0,
    'stop.cluster_distance_m': 40.0,
    'turn.bearing_distance_m': 20.0,
    'elevation.profile_step_m': 50.0,
    'elevation.profile_tolerance_m': 0.3,
    'landcover.ring_outer_m': 100.0,
    'landcover.ring_inner_m': 10.0,
    'traffic_regulation.edge_share': 0.5,
    'traffic_regulation.match_radius_m': 15.0,
    'traffic_regulation.bearing_tolerance_deg': 30.0,
    'speed.cda_m2': 0.32,
    'speed.crr': 0.005,
    'speed.crr_paving_stones': 0.0065,
    'speed.crr_compacted': 0.01,
    'speed.crr_gravel': 0.015,
    'speed.crr_soil': 0.018,
    'speed.crr_cobblestone': 0.008,
    'speed.crr_unknown': 0.01,
    'speed.mass_kg': 80.0,
    'speed.max_descent_kmh': 45.0,
    'speed.walking_kmh': 4.5,
    'cost.effort_alpha': 0.7,
    'cost.burden_seconds_per_km': 126.0,
    'cost.effort_weight_exponent': 1.0,
    'speed.extra_power_per_force': 1.91,
    'speed.max_climb_power_ratio': 2.5,
    'avoidance.avoid_cost_multiplier': 2.0,
    'avoidance.prefer_cost_multiplier': 0.8,
    'search.turnaround_max_overlap_ratio': 0.6,
    'search.turnaround_relaxed_overlap_ratio': 0.85,
    'search.min_turnaround_separation_km': 1.5,
    'search.loop_max_overlap_ratio': 0.7,
    'search.loop_to_outbound_ratio_min': 1.8,
    'search.loop_to_outbound_ratio_max': 2.2,
    'search.alternative_max_cost_stretch': 1.25,
    'search.pareto_distance_quantum_m': 200.0,
    'search.turnaround_radius_ratio': 0.4,
    'search.distance_tolerance_ratio': 0.15,
    'search.retrace_penalty_multiplier': 8.0,
    'gradient.perpendicular_band_deg': 15.0,
    'splice.min_stretch_km': 0.2,
    'wind.rider_height_m': 1.0,
    'wind.roughness_cap_m': 0.5,
    'search.max_snap_correction_km': 1.0,
    'lens.scale_steps': 10,
}

#: 待ちの表の升の（割合, 待ち）。書かない升は止まらない。
_WAITS = {
    ("signal", "large", "priority", "right"): (0.5, 30.0),
    ("signal", "large", "yield", "straight"): (0.2, 50.0),
    ("signal", "large", "yield", "right"): (0.5, 30.0),
    ("unsignalized", "large", "yield", "straight"): (1.0, 8.0),
    ("unsignalized", "large", "yield", "left"): (1.0, 15.0),
    ("unsignalized", "large", "yield", "right"): (1.0, 15.0),
}
for _passage in WAIT_PASSAGES:
    _share, _seconds = _WAITS.get(_passage, (0.0, 0.0))
    TUNING[event_share_parameter_id("turn", wait_event_name(_passage))] = _share
    TUNING[event_seconds_parameter_id("turn", wait_event_name(_passage))] = _seconds

TUNED = Tuning(TUNING)

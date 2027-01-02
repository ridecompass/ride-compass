"""探索が選んだ経路（`TracedLoop`）を、応答の候補（`EvaluatedRoute`）へ組み立てる。

- **区間表示は探索と同じコスト配列・材料の表から引く。** 二重に計算しない。
- **標高・風は探索フェーズで読んだ材料の中にある。** 経路確定後に外部へ取りに行かない。
"""

import dataclasses
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal, TypeVar, cast

import numpy as np

from app.services.generation_slots import run_step
from app.domain.attributes import ElevationAttribute
from app.domain.leg_costs import LegValues
from app.domain.geo import compass_label
from app.domain.graph import LeanEdge
from app.domain.road_avoidance import AvoidanceLevel
from app.domain.road_network import elevation_attribute, highways_of
from app.domain.road_regulation_notes import regulation_notes_along
from app.domain.route_road_classes import SegmentClassReader
from app.domain.route import (
    COST_SECONDS_DECIMALS,
    merge_penalty_breakdowns,
    penalty_seconds_per_km,
    EdgeFacts,
    EdgeSegment,
    EvaluatedRoute,
    RideBandRidden,
    RoadKindLength,
    RouteTurn,
    DISTANCE_KM_DECIMALS,
    ROAD_BEARING_DEG_DECIMALS,
    aggregate_segments_into_bins,
    route_bin_slices,
    facts_of_edges,
    along_route_km,
    elevation_gain,
    marked_stretches_km,
)
from app.domain.route_line import concat_edge_geometries
from app.domain.route_search import (
    EdgePassage,
    route_cost,
    route_passages,
    transition_values_along,
)
from app.domain.stop_events import TURN_COUNT_LABEL
from app.domain.stopwatch import add_elapsed_ms, start_timer
from app.domain.turn_structure import (
    PathTurn,
    TurnExpandedStructure,
    TurnKind,
    other_roads_at_turns,
    turns_along,
)
from app.domain.hard_spots import hard_spots_of
from app.domain.map_marks import RideBandRows
from app.domain.road_kinds import road_kind_lengths_m
from app.domain.loop_routing import TracedLoop
from app.services.road_graph_context import (
    RoadGraphContext,
    slice_row_of,
    network_row_of,
    lean_edge,
)


async def evaluate_routes(
    context: RoadGraphContext, traced: list[TracedLoop], start_time: datetime
) -> list[EvaluatedRoute]:
    return await run_step(_build_candidates, context, traced, start_time)


def _build_candidates(context: RoadGraphContext, traced: list[TracedLoop], start_time: datetime) -> list[EvaluatedRoute]:
    # 形と断面の点は、距離フィルタを通った候補の区間の分だけ道路網の配列から付ける。
    hydrate_started = start_timer()
    edges = {index: lean_edge(context, index) for index in dict.fromkeys(index for t in traced for index in t.data)}
    add_elapsed_ms(context.evaluate_steps_ms, "hydrate", hydrate_started)
    return [_build_candidate(context, t, [edges[index] for index in t.data], start_time) for t in traced]


@dataclass(frozen=True, slots=True)
class _RowRead:
    """経路の区間のうち、同じ値の組から読む区間。時刻で変わる値（代償の内訳）は、レグと同じ時刻で
    経路上の行だけを合成し直した値（`domain/leg_costs.py: LegCostComposer.values_at_rows`、`indices`と同じ並び）。時刻で
    変わらない値（事実の量・分類の材料）は合成器の列を`rows`で読む。"""

    values: LegValues
    # 経路の中の区間の添字と、同じ並びの切り出した区間の順の行。
    indices: list[int]
    rows: np.ndarray


_T = TypeVar("_T")


def _row_reads(context: RoadGraphContext, rows: list[int], leg_of_edge: list[int], entries: list[int | None]) -> list[_RowRead]:
    """経路の区間を、読む値の組ごとにまとめる。同じレグの区間はまとめて1回で合成し直す。"""
    kinds = context.turn_structure.turn_kind
    before = [-1, *(-1 if entry is None or kinds[entry] == TurnKind.UTURN else row for row, entry in zip(rows, entries))]
    groups: dict[int, list[int]] = {}
    for index, leg_index in enumerate(leg_of_edge):
        groups.setdefault(leg_index, []).append(index)
    reads = []
    for leg_index, indices in groups.items():
        group_rows, group_before = (np.array([some[i] for i in indices], dtype=np.int64) for some in (rows, before))
        reads.append(_RowRead(context.composer.values_at_rows(group_rows, group_before, context.legs[leg_index]), indices, group_rows))
    return reads


def _per_segment(reads: list[_RowRead], count: int, values_of: Callable[[_RowRead], list[_T]]) -> list[_T]:
    """読む値の組ごとに求めた区間の値（`values_of`。`read.indices`と同じ並び）を、経路の区間の並びへ配る。"""
    placed: list[_T | None] = [None] * count
    for read in reads:
        for index, value in zip(read.indices, values_of(read), strict=True):
            placed[index] = value
    assert all(value is not None for value in placed), "どの値の組にも入らない区間がある"
    return cast(list[_T], placed)


@dataclass(frozen=True, slots=True)
class _Ridden:
    """経路を、探索と同じ値でたどったもの（`_ride`）。"""

    edges: list[LeanEdge]
    path: list[int]
    leg_of_edge: list[int]
    waypoint_offsets: list[int]
    rows: list[int]
    # 経路の遷移の位置（`TurnExpandedStructure.entries_along`）。時刻の待ちと案内する曲がりが読む。
    entries: list[int | None]
    # 遷移ごとの曲がる所の漕ぎ出しの回数（`entries`と同じ並び）。費用と、区間の軸の秒が読む。
    turn_kickoffs: list[float]
    # 遷移ごとの曲がる所の待ちの秒（`entries`と同じ並び）。
    turn_waits: list[float]
    passages: list[EdgePassage]
    # 経路の費用（`domain/route_search.py: route_cost`）。
    cost_seconds: float
    reads: list[_RowRead]
    # 区間の距離を応答の桁へ丸めた値（km）と、それで切ったビンの範囲（`domain/route.py: route_bin_slices`）。
    distances_km: list[float]
    bin_slices: list[slice]


def _ride(context: RoadGraphContext, traced: TracedLoop, edges_in_path: list[LeanEdge]) -> _Ridden:
    path, leg_of_edge = traced.data, traced.leg_of_edge
    entries = context.turn_structure.entries_along(path)
    turn_waits = transition_values_along(context.turn_structure.turn_seconds, entries)
    turn_kickoffs = transition_values_along(context.turn_structure.turn_kickoffs, entries)
    passages = route_passages(context.legs, turn_waits, path, leg_of_edge, entries)
    rows = [slice_row_of(context, index) for index in path]
    distances_km = [round(edge.distance_m / 1000, DISTANCE_KM_DECIMALS) for edge in edges_in_path]
    return _Ridden(
        edges_in_path, path, leg_of_edge, traced.waypoint_offsets, rows, entries, turn_kickoffs, turn_waits,
        passages,
        route_cost(passages, turn_waits, turn_kickoffs, context.composer), _row_reads(context, rows, leg_of_edge, entries), distances_km,
        route_bin_slices(distances_km),
    )


def _elevation_by_edge(
    context: "RoadGraphContext", edges_in_path: list[LeanEdge], path: list[int]
) -> dict[str, ElevationAttribute]:
    """経路の区間ぶんの標高属性。探索フェーズで読んだ材料がそのまま持っている。

    取り込んだ範囲の全区間ぶんを派生バッチが埋めるため、ここで外部へ取りに行く経路は
    無い（欠けているのは標高タイルが覆っていない区間だけで、そこは値なしのまま）。
    """
    found = {}
    for edge, index in zip(edges_in_path, path, strict=True):
        attribute = elevation_attribute(context.road.network, network_row_of(context, index), edge.edge_id)
        if attribute is not None:
            found[edge.edge_id] = attribute
    return found

def _build_candidate(
    context: RoadGraphContext,
    traced: TracedLoop,
    edges_in_path: list[LeanEdge],
    start_time: datetime,
) -> EvaluatedRoute:
    ride_started = start_timer()
    ridden = _ride(context, traced, edges_in_path)
    elevation_by_edge = _elevation_by_edge(context, edges_in_path, ridden.path)
    add_elapsed_ms(context.evaluate_steps_ms, "ride", ride_started)
    passages = ridden.passages
    segments_started = start_timer()
    geometry, edge_point_offsets, point_distances_m, point_grades = concat_edge_geometries(edges_in_path)
    along_km = along_route_km(point_distances_m, edge_point_offsets)
    path_turns = turns_along(context.turn_structure, ridden.entries)
    segments = _build_segment_details(ridden, (geometry["coordinates"], point_distances_m, edge_point_offsets, point_grades),
                                      elevation_by_edge, context, start_time, path_turns)
    turns = _route_turns(context.turn_structure, ridden, path_turns, along_km, context.composer.on_foot)
    add_elapsed_ms(context.evaluate_steps_ms, "segments", segments_started)
    bins_started = start_timer()
    # 候補の内訳は丸める前の区間から足す（丸めたビンを足すと、丸めの分が候補の内訳へ積もる）。
    penalty = merge_penalty_breakdowns(segments)
    # 返すsegmentsは集約する。Edge単位のままだとペイロードとフロントの描画費用が嵩む。
    bins = aggregate_segments_into_bins(segments, ridden.bin_slices)
    # 候補の獲得標高はビンの登りの和にする（ビンの登りを全部足すと、候補の値と丸めまで一致する）。
    elevation_gain_m = elevation_gain(bin_.elevation_gain_m for bin_ in bins)
    add_elapsed_ms(context.evaluate_steps_ms, "bins", bins_started)

    duration_seconds = passages[-1].elapsed_seconds + passages[-1].seconds
    return EvaluatedRoute(
        # 方位を持たない経路の名前は、種類と一緒に`route_generator.py: _label`が付ける。
        direction_label=compass_label(traced.bearing) if traced.bearing is not None else "",
        distance_km=traced.distance_km,
        geometry=geometry,
        point_distances_m=point_distances_m,
        edge_ids=[edge.edge_id for edge in edges_in_path],
        node_ids=[edges_in_path[0].from_node_id, *(edge.to_node_id for edge in edges_in_path)],
        turns=turns,
        waypoint_distances_km=[along_km[offset] for offset in ridden.waypoint_offsets],
        segments=bins,
        hard_spots=hard_spots_of(
            segments, context.road.network, context.road.rows[ridden.rows], along_km, context.composer.settings.road_classes),
        cost_seconds=round(ridden.cost_seconds, COST_SECONDS_DECIMALS),
        penalty=penalty,
        penalty_seconds_per_km=penalty_seconds_per_km(
            context.composer.parameters.standard_seconds(penalty.axis_seconds), sum(edge.distance_m for edge in edges_in_path)),
        # 所要時間＝区間の走行時間＋停止の待ち＋ターンの待ち（最後の区間を抜けた時刻）。
        estimated_duration_seconds=duration_seconds,
        wind_previous_run_from=context.composer.previous_run_from(duration_seconds / 3600),
        missing_travel_data_share=context.composer.missing_travel_data_share(np.asarray(ridden.rows, dtype=np.int64)),
        elevation_gain_m=elevation_gain_m,
        ride_bands=_ride_bands_ridden(context.composer.ride_bands, ridden.rows, along_km),
        avoided_stretches_km=marked_stretches_km((segment.avoided_seconds > 0 for segment in segments), along_km),
        road_kinds=[
            RoadKindLength(kind=kind, distance_km=round(length_m / 1000, DISTANCE_KM_DECIMALS))
            for kind, length_m in road_kind_lengths_m(
                highways_of(context.road.network, context.road.rows[ridden.rows]), (edge.distance_m for edge in edges_in_path)).items()
        ],
        road_joins=traced.road_joins,
    )


def _ride_bands_ridden(bands: RideBandRows, rows: list[int], along_km: list[float]) -> list[RideBandRidden]:
    """走りたい帯ごとの、経路が沿って走る所。`along_km`は区間の境の道のり。"""
    return [
        RideBandRidden(length_km=round(length_m / 1000, DISTANCE_KM_DECIMALS), ridden_km=round(km, DISTANCE_KM_DECIMALS),
                       stretches_km=marked_stretches_km(ahead.tolist(), along_km))
        for length_m, km, ahead in zip(bands.band_length_m.tolist(), bands.km_on(rows), bands.ends[:, rows] > bands.begins[:, rows], strict=True)
    ]


#: 区間の代償の秒の内訳: 軸ごとの秒・好む道で下げた秒・避ける道で上乗せした秒・避け方の倍率を決めた行。
_SegmentPenalty = tuple[dict[str, float], float, float, tuple[str, AvoidanceLevel] | None]


def _build_segment_details(
    ridden: _Ridden,
    line: tuple[list[list[float]], list[float], list[int], list[float | None]],
    elevation_by_edge: dict,
    context: RoadGraphContext,
    start_time: datetime,
    path_turns: list[PathTurn],
) -> list[EdgeSegment]:
    """区間ごとの表示値（ビンへ畳む前の、Edge単位の区間）。区間の線と点ごとの道のり・勾配は、ルート全体の線（`line`は
    `domain/route_line.py: concat_edge_geometries`の点・道のり・Edgeの境界の位置・勾配）からEdgeの境界で切り出す——別に組むと、区間と全体の点がずれる。

    代償の秒は値の組（`_Ridden.reads`）から読む。到達予想時刻は経路を探索と同じ規則でたどった時刻（`passages`）。
    """
    penalties = _segment_penalties(ridden)
    stop_waits = _per_segment(ridden.reads, len(ridden.edges), lambda read: read.values.wait_seconds.tolist())
    # 遷移の漕ぎ出しの代償の秒は、遷移の先の区間（案内する曲がる所なら、その距離と地点を持つ区間）に置く。最初の区間の前に遷移は無い。
    kickoffs = [{}, *map(context.composer.turn_penalty_by_axis, ridden.turn_kickoffs)]
    road_classes = SegmentClassReader.of(context.road)
    regulated = context.composer.regulated_along(
        np.asarray(ridden.rows, dtype=np.int64), np.array([passage.elapsed_seconds / 3600 for passage in ridden.passages]))
    elevation = [elevation_by_edge.get(edge.edge_id) for edge in ridden.edges]
    facts = facts_of_edges(
        ridden.edges, line, elevation,
        [road_classes.values_at(row, regulated.layers[index]) for index, row in enumerate(ridden.rows)],
        regulation_notes_along(context.road.network, context.road.rows[ridden.rows].tolist(), directed=True),
    )
    # 止まる所の数。曲がる所は、漕ぎ出しと同じく曲がった先の区間に置く。
    start_nodes = context.road.nodes[context.turn_structure.edge_from[ridden.path[:1]]]
    place_counts = {label: counts.tolist() for label, counts in context.composer.stop_counts_along(
        np.asarray(ridden.rows, dtype=np.int64),
        start_kinds=int(np.bitwise_or.reduce(context.road.network.node_stop_kinds[start_nodes], initial=0))).items()}
    turned = {turn.index for turn in path_turns if turn.kind != TurnKind.UTURN}
    segments = []
    for index, fact in enumerate(facts):
        axis_seconds, preferred_seconds, avoided_seconds, deciding_row = penalties[index]
        for axis_id, seconds in kickoffs[index].items():
            axis_seconds[axis_id] = axis_seconds.get(axis_id, 0.0) + seconds
        segments.append(EdgeSegment(
            **{field.name: getattr(fact, field.name) for field in dataclasses.fields(EdgeFacts)},
            estimated_arrival_time=(start_time + timedelta(seconds=ridden.passages[index].elapsed_seconds)).isoformat(),
            # 曲がる所の待ちは、次の区間の到達予想より前に入るので、曲がる前の区間に置く。
            wait_seconds=stop_waits[index] + (ridden.turn_waits[index] if index < len(ridden.turn_waits) else 0.0),
            axis_seconds=axis_seconds,
            preferred_seconds=preferred_seconds,
            avoided_seconds=avoided_seconds,
            deciding_row=deciding_row,
            regulation_margin=bool(regulated.timed[index]),
            stops={TURN_COUNT_LABEL: int(index in turned), **{label: counts[index] for label, counts in place_counts.items()}},
            elevation_gain_m=attribute.elevation_gain_m if (attribute := elevation[index]) is not None else None,
        ))
    return segments


def _segment_penalties(ridden: _Ridden) -> list[_SegmentPenalty]:
    """区間ごとの代償の秒の内訳（通った道の分。`LegValues.penalty_by_axis`）。軸ごとの秒・好む道で下げた秒・避ける道で上乗せした秒と、
    避け方の倍率を決めた行の組。"""

    def of(read: _RowRead) -> list[_SegmentPenalty]:
        values = read.values
        axis_lists = {axis_id: seconds.tolist() for axis_id, seconds in values.penalty_by_axis.items()}
        preferred, avoided = values.preferred_seconds.tolist(), values.avoided_seconds.tolist()
        return [
            ({axis_id: seconds[position] for axis_id, seconds in axis_lists.items()}, preferred[position], avoided[position],
             values.deciding_rows[position])
            for position in range(len(read.indices))
        ]

    return _per_segment(ridden.reads, len(ridden.edges), of)


_TURN_DIRECTION: dict[TurnKind, Literal["left", "right", "uturn"]] = {TurnKind.LEFT: "left", TurnKind.RIGHT: "right", TurnKind.UTURN: "uturn"}


def _route_turns(
    structure: TurnExpandedStructure, ridden: _Ridden, path_turns: list[PathTurn], along_km: list[float],
    on_foot: np.ndarray,
) -> list[RouteTurn]:
    """経路が分かれ道で曲がる所を、応答の形にする。距離は曲がった先の区間の始まりの道のり（`along_km`）、地点はその区間の始点。
    `on_foot`は切り出した区間の行ごとの、自転車を降りて進むか。"""
    other_roads = other_roads_at_turns(structure, ridden.path, path_turns)
    turns = []
    for turn, bearings in zip(path_turns, other_roads):
        latitude, longitude = ridden.edges[turn.index].geometry[0]
        turns.append(RouteTurn(
            distance_km=along_km[turn.index],
            direction=_TURN_DIRECTION[turn.kind],
            latitude=latitude,
            longitude=longitude,
            other_road_bearings_deg=[round(bearing, ROAD_BEARING_DEG_DECIMALS) for bearing in bearings],
            on_foot=bool(on_foot[ridden.rows[turn.index]]),
        ))
    return turns

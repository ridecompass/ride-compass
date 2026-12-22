"""探索が選んだ経路（`TracedLoop`）を、応答の候補（`EvaluatedRoute`）へ組み立てる。

- **区間表示は探索と同じコスト配列・材料の表から引く。** 二重に計算しない。
- **標高・風は探索フェーズで読んだ材料の中にある。** 経路確定後に外部へ取りに行かない。
"""

import dataclasses
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import TypeVar, cast

import numpy as np

from app.services.generation_slots import run_step
from app.domain.attributes import ElevationAttribute
from app.domain.leg_costs import LegValues
from app.domain.geo import compass_label
from app.domain.graph import LeanEdge
from app.domain.road_avoidance import AvoidanceLevel
from app.domain.road_network import elevation_attribute, regulation_notes_along
from app.domain.route_road_classes import SegmentClassReader
from app.domain.route import (
    COST_SECONDS_DECIMALS,
    merge_penalty_breakdowns,
    penalty_seconds_per_km,
    EdgeFacts,
    EdgeSegment,
    EvaluatedRoute,
    RouteTurn,
    DISTANCE_KM_DECIMALS,
    ROAD_BEARING_DEG_DECIMALS,
    aggregate_segments_into_bins,
    route_bin_slices,
    facts_of_edges,
    along_route_km,
    concat_edge_geometries,
    reverse_elevation_by_edge,
    elevation_gain,
)
from app.domain.route_search import (
    EdgePassage,
    prefers_reverse,
    reverse_leg_assignment,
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
    turn_penalties_along,
    turns_along,
)
from app.domain.loop_routing import TracedLoop
from app.services.road_graph_context import (
    RoadGraphContext,
    slice_row_of,
    network_row_of,
    lean_edge,
    prohibited_turns_along,
    reverse_edge_index,
)


async def evaluate_routes(
    context: RoadGraphContext, traced: list[TracedLoop], start_time: datetime
) -> list[EvaluatedRoute]:
    # 形と断面の点は、距離フィルタを通った候補の区間の分だけ道路網の配列から付ける。
    hydrate_started = start_timer()
    edges = {index: lean_edge(context, index) for index in dict.fromkeys(index for t in traced for index in t.data)}
    edges_by_candidate: list[list[LeanEdge]] = [[edges[index] for index in t.data] for t in traced]
    add_elapsed_ms(context.evaluate_steps_ms, "hydrate", hydrate_started)
    return await run_step(
        lambda: [
            _build_best_candidate(context, t, edges_in_path, start_time)
            for t, edges_in_path in zip(traced, edges_by_candidate)
        ]
    )


@dataclass(frozen=True, slots=True)
class _RowRead:
    """経路の区間のうち、同じ値の組から読む区間。時刻で変わる値（代償の内訳・向かい風）は、探索がその区間に使ったビンの時刻で
    経路上の行だけを合成し直した値（`domain/leg_costs.py: LegCostComposer.values_at_rows`、`indices`と同じ並び）。時刻で
    変わらない値（事実の量・分類の材料）は合成器の列を`rows`で読む。"""

    values: LegValues
    # 経路の中の区間の添字と、同じ並びの切り出した区間の順の行。
    indices: list[int]
    rows: np.ndarray


_T = TypeVar("_T")


def _row_reads(
    context: RoadGraphContext, rows: list[int], leg_of_edge: list[int], passages: list[EdgePassage]
) -> list[_RowRead]:
    """経路の区間を、読む値の組ごとにまとめる。同じレグ・同じビンの区間はまとめて1回で合成し直す。"""
    groups: dict[tuple[int, int], list[int]] = {}
    for index, (leg_index, passage) in enumerate(zip(leg_of_edge, passages)):
        groups.setdefault((leg_index, passage.time_bin), []).append(index)
    reads = []
    for (leg_index, time_bin), indices in groups.items():
        group_rows = np.array([rows[i] for i in indices], dtype=np.int64)
        leg = context.legs[leg_index]
        values = context.composer.values_at_rows(group_rows, leg.bin_times[time_bin], leg.judgement)
        reads.append(_RowRead(values, indices, group_rows))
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
class _Traced:
    """周回の1つの向きを、探索と同じ規則でたどったもの（`_trace`）。向きの比べはこの費用だけを読む。"""

    edges: list[LeanEdge]
    path: list[int]
    leg_of_edge: list[int]
    waypoint_offsets: list[int]
    rows: list[int]
    # 経路の遷移の位置（`TurnExpandedStructure.entries_along`）。時刻の待ちと案内する曲がりが読む。
    entries: list[int | None]
    # 遷移ごとの曲がる所の漕ぎ出しの回数（`entries`と同じ並び）。費用と、区間の軸の秒が読む。
    turn_kickoffs: list[float]
    # 曲がる所の罰（`domain/turn_structure.py: PENALTY_TURNS`）の秒の和。費用に入り所要時間に入らないので、候補の内訳の
    # 罰の欄が読む。
    turn_penalty_seconds: float
    passages: list[EdgePassage]
    # 経路の費用（`domain/route_search.py: route_cost`）。向きの比べと候補の並べ方が同じ値を読む。
    cost_seconds: float


@dataclass(frozen=True, slots=True)
class _Orientation(_Traced):
    """残した向きと、その区間の値（`_orientation`）。"""

    reads: list[_RowRead]
    # 区間の距離を応答の桁へ丸めた値（km）と、それで切ったビンの範囲（`domain/route.py: route_bin_slices`）。
    distances_km: list[float]
    bin_slices: list[slice]


def _trace(
    context: RoadGraphContext,
    edges_in_path: list[LeanEdge],
    path: list[int],
    leg_of_edge: list[int],
    waypoint_offsets: list[int],
) -> _Traced:
    entries, turn_kickoffs, penalties, passages, cost = _path_cost(context, path, leg_of_edge)
    rows = [slice_row_of(context, index) for index in path]
    return _Traced(edges_in_path, path, leg_of_edge, waypoint_offsets, rows, entries, turn_kickoffs,
                   sum(penalties), passages, cost)


def _path_cost(
    context: RoadGraphContext, path: list[int], leg_of_edge: list[int],
) -> tuple[list[int | None], list[float], list[float], list[EdgePassage], float]:
    """経路の遷移の位置・漕ぎ出し・曲がる所の罰・区間の通過と、経路の費用（`domain/route_search.py: route_cost`）。"""
    entries = context.turn_structure.entries_along(path)
    # 経路を探索と同じ規則でたどった区間ごとの時刻。区間の到達予想と候補の所要時間が同じ時計を使う。
    turn_waits = transition_values_along(context.turn_structure.turn_seconds, entries)
    penalties = turn_penalties_along(context.turn_structure, entries, context.turn_spec)
    turn_kickoffs = transition_values_along(context.turn_structure.turn_kickoffs, entries)
    passages = route_passages(context.legs, turn_waits, path, leg_of_edge)
    turn_search = [wait + penalty for wait, penalty in zip(turn_waits, penalties, strict=True)]
    return entries, turn_kickoffs, penalties, passages, route_cost(passages, turn_search, turn_kickoffs, context.composer)


def traced_cost_seconds(context: RoadGraphContext, traced: TracedLoop) -> float:
    """探索が組み立てた経路の、組み立てた向きの費用（秒）。評価で逆回りを比べる前の値で、候補を評価する前に並べるのに使う。"""
    return _path_cost(context, traced.data, traced.leg_of_edge)[-1]


def _orientation(context: RoadGraphContext, traced: _Traced) -> _Orientation:
    """残した向きの区間の値を、探索が使ったビンの時刻で読む（向きの比べで負けた向きは読まない）。"""
    reads = _row_reads(context, traced.rows, traced.leg_of_edge, traced.passages)
    rounded_km = [round(edge.distance_m / 1000, DISTANCE_KM_DECIMALS) for edge in traced.edges]
    return _Orientation(
        traced.edges, traced.path, traced.leg_of_edge, traced.waypoint_offsets, traced.rows, traced.entries,
        traced.turn_kickoffs, traced.turn_penalty_seconds, traced.passages, traced.cost_seconds, reads, rounded_km,
        route_bin_slices(rounded_km),
    )


def _build_best_candidate(
    context: RoadGraphContext,
    traced: TracedLoop,
    edges_in_path: list[LeanEdge],
    start_time: datetime,
) -> EvaluatedRoute:
    """1候補ぶんの周回を組み立てる。

    同じ周回の逆回りは追加のI/Oなしで評価できるため、両向きの費用から**費用の小さい向きだけ**を
    組み立てる（両方向を別候補として並べない）。逆走は勾配・風で評点が変わるため常に意味がある。
    一方通行Edgeが1つでもあれば成立しないので、その場合は順方向のみ。

    逆回りを作ってよいと印の無い経路（`TracedLoop.reversible`が偽）は逆回りを作らない。
    """
    orient_started = start_timer()
    path: list[int] = traced.data
    chosen = _trace(context, edges_in_path, path, traced.leg_of_edge, traced.waypoint_offsets)
    elevation_by_edge = _elevation_by_edge(context, edges_in_path, path)
    reversed_path = _reverse_traced_edges(path, context) if traced.reversible else None
    # 逆回りはレグを振り直し、曲がる向きも逆になるので、順回りで通れる区間・曲がりが、逆回りでは交通規制で通れないことがある。
    # 通れない区間（無限大の所要で時刻をたどれない）か禁止の曲がりを含む逆回りは作らない。
    reverse_legs = reverse_leg_assignment(traced.leg_of_edge)
    if reversed_path is not None and (not all(
        np.isfinite(context.legs[leg].cost_lazy[index]) for index, leg in zip(reversed_path[1], reverse_legs, strict=True)
    ) or prohibited_turns_along(context, reversed_path[1], reverse_legs).any()):
        reversed_path = None
    if reversed_path is not None:
        reverse_edges, reverse_path = reversed_path
        reverse = _trace(
            context, reverse_edges, reverse_path, reverse_legs,
            # 逆に回ると、経由地より前の区間は経由地より後の区間になる。
            [len(path) - offset for offset in traced.waypoint_offsets],
        )
        if prefers_reverse(chosen.cost_seconds, reverse.cost_seconds):
            elevation_by_edge = reverse_elevation_by_edge(edges_in_path, reverse_edges, elevation_by_edge)
            chosen = reverse
    orientation = _orientation(context, chosen)
    add_elapsed_ms(context.evaluate_steps_ms, "orient", orient_started)
    return _build_candidate(context, traced, orientation, elevation_by_edge, start_time)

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
    orientation: _Orientation,
    elevation_by_edge: dict[str, ElevationAttribute],
    start_time: datetime,
) -> EvaluatedRoute:
    # distance_km・bearingは同じ物理経路なので順方向の`traced`のものをそのまま使う。
    edges_in_path = orientation.edges
    passages = orientation.passages
    segments_started = start_timer()
    geometry, edge_point_offsets, point_distances_m = concat_edge_geometries(edges_in_path)
    along_km = along_route_km(point_distances_m, edge_point_offsets)
    path_turns = turns_along(context.turn_structure, orientation.entries)
    segments = _build_segment_details(orientation, (geometry["coordinates"], point_distances_m, edge_point_offsets),
                                      elevation_by_edge, context, start_time, path_turns)
    elevation_gain_m = elevation_gain(np.array([
        attribute.elevation_gain_m if (attribute := elevation_by_edge.get(edge.edge_id)) is not None else np.nan
        for edge in edges_in_path]))
    turns = _route_turns(context.turn_structure, orientation, path_turns, along_km, context.composer.on_foot)
    add_elapsed_ms(context.evaluate_steps_ms, "segments", segments_started)
    bins_started = start_timer()
    # 候補の内訳は丸める前の区間から足す（丸めたビンを足すと、丸めの分が候補の内訳へ積もる）。曲がる所の罰は区間に置かないので、
    # 罰の欄に入れる。
    penalty = merge_penalty_breakdowns(segments, orientation.turn_penalty_seconds)
    # 返すsegmentsは集約する。Edge単位のままだとペイロードとフロントの描画費用が嵩む。
    bins = aggregate_segments_into_bins(segments, orientation.bin_slices)
    add_elapsed_ms(context.evaluate_steps_ms, "bins", bins_started)

    duration_seconds = passages[-1].elapsed_seconds + passages[-1].seconds if passages else None
    return EvaluatedRoute(
        # 方位を持たない経路の名前は、種類と一緒に`route_generator.py: _label`が付ける。
        direction_label=compass_label(traced.bearing) if traced.bearing is not None else "",
        distance_km=traced.distance_km,
        geometry=geometry,
        point_distances_m=point_distances_m,
        edge_ids=[edge.edge_id for edge in edges_in_path],
        edge_point_offsets=edge_point_offsets,
        node_ids=(
            [edges_in_path[0].from_node_id, *(edge.to_node_id for edge in edges_in_path)]
            if edges_in_path else []
        ),
        turns=turns,
        waypoint_distances_km=[along_km[offset] for offset in orientation.waypoint_offsets],
        segments=bins,
        cost_seconds=round(orientation.cost_seconds, COST_SECONDS_DECIMALS),
        penalty=penalty,
        penalty_seconds_per_km=penalty_seconds_per_km(
            penalty.burden_seconds, duration_seconds, sum(edge.distance_m for edge in edges_in_path)),
        # 所要時間＝区間の走行時間＋停止の待ち＋ターンの待ち（最後の区間を抜けた時刻）。
        estimated_duration_seconds=duration_seconds,
        wind_previous_run_from=context.composer.previous_run_from((duration_seconds or 0.0) / 3600),
        missing_travel_data_share=(
            context.composer.missing_travel_data_share(np.asarray(orientation.rows, dtype=np.int64))
            if orientation.rows else None
        ),
        elevation_gain_m=elevation_gain_m,
        ride_band_km=[round(km, DISTANCE_KM_DECIMALS)
                      for km in context.composer.ride_bands.km_on(orientation.rows, context.composer.distance_m)],
    )

#: 区間の代償の秒の内訳: 軸ごとの秒・好む道で下げた秒・避ける道で上乗せした秒・帯で下げた秒・避け方の倍率を決めた行。
_SegmentPenalty = tuple[dict[str, float], float, float, float, tuple[str, AvoidanceLevel] | None]


def _build_segment_details(
    orientation: _Orientation,
    line: tuple[list[list[float]], list[float], list[int]],
    elevation_by_edge: dict,
    context: RoadGraphContext,
    start_time: datetime,
    path_turns: list[PathTurn],
) -> list[EdgeSegment]:
    """区間ごとの表示値（ビンへ畳む前の、Edge単位の区間）。区間の線と点ごとの道のりは、ルート全体の線（`line`は
    `concat_edge_geometries`の点・道のり・Edgeの境界の位置）からEdgeの境界で切り出す——別に組むと、区間と全体の点がずれる。

    代償の秒は値の組（`_Orientation.reads`）から読む。到達予想時刻は経路を探索と同じ規則でたどった時刻（`passages`）。
    """
    penalties = _segment_penalties(orientation)
    # 遷移の漕ぎ出しの代償の秒は、遷移の先の区間（案内する曲がる所なら、その距離と地点を持つ区間）に置く。最初の区間の前に遷移は無い。
    kickoffs = [{}, *map(context.composer.turn_penalty_by_axis, orientation.turn_kickoffs)]
    road_classes = SegmentClassReader.of(context.road)
    judgements = [context.legs[leg].judgement for leg in orientation.leg_of_edge]
    facts = facts_of_edges(
        orientation.edges, line,
        [elevation_by_edge.get(edge.edge_id) for edge in orientation.edges],
        [road_classes.values_at(row, judgement) for row, judgement in zip(orientation.rows, judgements, strict=True)],
        regulation_notes_along(context.road.network, context.road.rows[orientation.rows].tolist(), directed=True),
    )
    # 止まる所の数。曲がる所は、漕ぎ出しと同じく曲がった先の区間に置く。
    start_nodes = context.road.nodes[context.turn_structure.edge_from[orientation.path[:1]]]
    place_counts = {label: counts.tolist() for label, counts in context.composer.stop_counts_along(
        np.asarray(orientation.rows, dtype=np.int64),
        starts_at_signal=bool((context.road.network.node_signal_place[start_nodes] >= 0).any())).items()}
    turned = {turn.index for turn in path_turns if turn.kind != TurnKind.UTURN}
    segments = []
    for index, fact in enumerate(facts):
        axis_seconds, preferred_seconds, avoided_seconds, ride_band_seconds, deciding_row = penalties[index]
        judgement = judgements[index]
        for axis_id, seconds in kickoffs[index].items():
            axis_seconds[axis_id] = axis_seconds.get(axis_id, 0.0) + seconds
        segments.append(EdgeSegment(
            **{field.name: getattr(fact, field.name) for field in dataclasses.fields(EdgeFacts)},
            estimated_arrival_time=(start_time + timedelta(seconds=orientation.passages[index].elapsed_seconds)).isoformat(),
            axis_seconds=axis_seconds,
            preferred_seconds=preferred_seconds,
            avoided_seconds=avoided_seconds,
            ride_band_seconds=ride_band_seconds,
            deciding_row=deciding_row,
            regulation_margin=judgement is not None and judgement.timed_at(orientation.rows[index]),
            stops={TURN_COUNT_LABEL: int(index in turned), **{label: counts[index] for label, counts in place_counts.items()}},
        ))
    return segments


def _segment_penalties(orientation: _Orientation) -> list[_SegmentPenalty]:
    """区間ごとの代償の秒の内訳（通った道の分。`LegValues.penalty_by_axis`）。軸ごとの秒・好む道で下げた秒・避ける道で上乗せした秒・
    帯で下げた秒と、避け方の倍率を決めた行の組。"""

    def of(read: _RowRead) -> list[_SegmentPenalty]:
        values = read.values
        axis_lists = {axis_id: seconds.tolist() for axis_id, seconds in values.penalty_by_axis.items()}
        preferred, avoided = values.preferred_seconds.tolist(), values.avoided_seconds.tolist()
        bands = values.ride_band_seconds.tolist()
        return [
            ({axis_id: seconds[position] for axis_id, seconds in axis_lists.items()}, preferred[position], avoided[position],
             bands[position], values.deciding_rows[position])
            for position in range(len(read.indices))
        ]

    return _per_segment(orientation.reads, len(orientation.edges), of)


_TURN_DIRECTION = {TurnKind.LEFT: "left", TurnKind.RIGHT: "right", TurnKind.UTURN: "uturn"}


def _route_turns(
    structure: TurnExpandedStructure, orientation: _Orientation, path_turns: list[PathTurn], along_km: list[float],
    on_foot: np.ndarray,
) -> list[RouteTurn]:
    """経路が分かれ道で曲がる所を、応答の形にする。距離は曲がった先の区間の始まりの道のり（`along_km`）、地点はその区間の始点。
    `on_foot`は切り出した区間の行ごとの、自転車を降りて進むか。"""
    other_roads = other_roads_at_turns(structure, orientation.path, path_turns)
    turns = []
    for turn, bearings in zip(path_turns, other_roads):
        latitude, longitude = orientation.edges[turn.index].geometry[0]
        turns.append(RouteTurn(
            distance_km=along_km[turn.index],
            direction=_TURN_DIRECTION[turn.kind],
            latitude=latitude,
            longitude=longitude,
            other_road_bearings_deg=[round(bearing, ROAD_BEARING_DEG_DECIMALS) for bearing in bearings],
            on_foot=bool(on_foot[orientation.rows[turn.index]]),
        ))
    return turns


def _reverse_traced_edges(
    path: list[int], context: RoadGraphContext
) -> tuple[list[LeanEdge], list[int]] | None:
    """順方向の経路（起点→...→起点）を逆順に辿った場合の、対応する逆方向の区間の列と
    その番号列を構築する。経路中に一方通行（逆方向の区間が存在しない）区間が1つでもあれば
    物理的に逆走不可能なため`None`を返す。区間の値は逆方向の区間自身から引く。
    """
    reverse_edges: list[LeanEdge] = []
    reverse_path: list[int] = []
    for index in reversed(path):
        reverse_index = reverse_edge_index(context, index)
        if reverse_index is None:
            return None
        reverse_edges.append(lean_edge(context, reverse_index))
        reverse_path.append(reverse_index)
    return reverse_edges, reverse_path

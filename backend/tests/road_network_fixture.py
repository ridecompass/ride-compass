"""テストの取込範囲全体の道路網（`domain/road_network.py: RoadNetwork`）を、ノードの地点・区間の両端・区間の両端の標高・材料から組む。

テストが`RoadNetwork`を組むのはここだけ。区間の形は両端のノードを結ぶ直線で、区間の長さ・方位・中点はその直線から、断面は
両端の標高の2点で渡し、そこから導く値（階級・外接矩形・標高の要約・平均勾配の材料`GRADIENT_PERCENT`・点の間）は本番と同じく
`domain/road_network_build.py: build_road_network`が求める。方位は2点が同じ区間だけNaN。区間の階級はどれも生活道路の階級。
"""

from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from dataclasses import dataclass, replace
from typing import Any

import numpy as np

from app.domain.attributes import CategoricalColumn
from app.domain.geo import bearings_between, haversine_distance_km_pairs, to_coordinate_units
from app.domain.hard_spots import DISMOUNT_POINTS
from app.domain.material_catalog import CLOSING_POINT, GRADIENT_PERCENT
from app.domain.road_network import RoadNetwork, edge_key
from tests.profile_fixture import MAX_GRADE
from app.domain.road_network_build import NetworkRegulations, ReferenceRegulations, build_road_network, put, regulation_arrays
from app.domain.search_graph import EDGE_VALUE_DTYPE
from app.domain.traffic import highway_rank
from app.domain.traffic_regulation import REGULATION_KINDS, REGULATION_VOCABS, RegulationKind, RegulationSlot
from app.infrastructure import road_network_store


def turns_prohibited(slot: RegulationSlot, *turns: Sequence[int]) -> NetworkRegulations:
    """`turns`の曲がり（`domain/road_network_build.py: TURN_COLUMNS`の並びで、規制の番号は0）を、組`slot`の間禁じる規制
    （指定方向外進行禁止）1件。"""
    return replace(
        NetworkRegulations.none(), regulation_count=1,
        regulation_kind=np.full(1, REGULATION_KINDS.index(RegulationKind.TURN_PROHIBITION)),
        slot_regulation=np.array([0]), slot_values=np.array([slot.as_values()], dtype=np.int16), turns=np.array(turns))


@dataclass(frozen=True)
class EdgeRows:
    """有向の区間の行（`RoadNetwork`の行順）の、道・区間番号・順方向か。材料を行ごとに返す関数へ渡す。"""

    way: np.ndarray
    segment: np.ndarray
    forward: np.ndarray


#: 行ごとの材料の値を返す関数。数値はNaNが値なし、分類はNoneが値なし。
NumericMaterial = Callable[[EdgeRows], Sequence[float] | np.ndarray]
CategoricalMaterial = Callable[[EdgeRows], Sequence[str | None]]


def road_network(
    coordinates: Mapping[int, tuple[float, float]],
    segments: Mapping[tuple[int, int], tuple[int, int]],
    *, oneway: Sequence[tuple[int, int]] = (), backward: Sequence[tuple[int, int]] = (), elevation_of: Mapping[tuple[int, int], tuple[float, float]] | None = None,
    numeric: Mapping[str, NumericMaterial] | None = None, categorical: Mapping[str, CategoricalMaterial] | None = None,
    signal_nodes: Sequence[int] = (), stop_kinds_of: Mapping[int, int] | None = None, revision: int = 1,
    regulations: NetworkRegulations | None = None, references: ReferenceRegulations | None = None,
    dismount_points: Mapping[tuple[int, int], Sequence[tuple[float, str]]] | None = None,
) -> RoadNetwork:
    """`coordinates`はノード（osm_node_id → (緯度, 経度)）、`segments`は区間（(道, 区間番号) → (始点, 終点)のノード）。

    `oneway`の区間は始点→終点の向きだけを、`backward`の区間は終点→始点の向きだけを持つ。`elevation_of`（区間 → (始点, 終点)の標高m）の区間だけ標高を持ち、
    ほかは標高も勾配の値も無い。`numeric`・`categorical`は材料のid → 行ごとの値。集まる道の本数は、区間の端として
    現れる回数。`stop_kinds_of`（ノード → 中にある停止要因の場所の種別の組）に無いノードは、どの場所の中にも無い。
    `regulations`は区間に当たった交通規制（省くとどの区間にも当たらない）。`regulations`を渡すと、規制の種類ごとの材料の列を、
    当たった規制の時刻で変わらない値で持つ。`references`は区間と曲がる所に当たった警察の台帳の写しの規制（省くとどの区間にも当たらない）。
    `dismount_points`は区間 → その上の自転車を降りる点の、始点からの割合と種類。"""
    node_ids = np.array(sorted({osm for pair in segments.values() for osm in pair}), dtype=np.int64)
    row_of = {int(osm): i for i, osm in enumerate(node_ids)}
    lat = np.array([coordinates[int(osm)][0] for osm in node_ids], dtype=np.float64)
    lon = np.array([coordinates[int(osm)][1] for osm in node_ids], dtype=np.float64)

    ordered = sorted(segments.items())
    without = {(edge, False) for edge in oneway} | {(edge, True) for edge in backward}
    directed = [(way, segment, forward, (start, end) if forward else (end, start), edge)
                for edge, ((way, segment), (start, end)) in enumerate(ordered)
                for forward in (True, False) if ((way, segment), forward) not in without]
    rows = EdgeRows(np.array([way for way, *_ in directed], dtype=np.int64),
                    np.array([segment for _, segment, *_ in directed], dtype=np.int32),
                    np.array([forward for _, _, forward, *_ in directed], dtype=bool))
    owner = np.array([edge for *_, edge in directed], dtype=np.int64)
    tail = np.array([row_of[a] for *_, (a, _b), _ in directed], dtype=np.int32)
    head = np.array([row_of[b] for *_, (_a, b), _ in directed], dtype=np.int32)

    distance_m = haversine_distance_km_pairs(lat[tail], lon[tail], lat[head], lon[head]) * 1000.0
    same_point = (lat[tail] == lat[head]) & (lon[tail] == lon[head])
    bearing = np.where(same_point, np.nan, bearings_between(lat[tail], lon[tail], lat[head], lon[head]))

    # 形と断面の点は区間ごとに道の順方向で1回だけ持つ（形は両端の2点、断面は標高のある区間だけ両端の2点）。
    ends = np.array([[row_of[start], row_of[end]] for _, (start, end) in ordered], dtype=np.int64).reshape(-1, 2)
    along = np.array([(elevation_of or {}).get(edge, (np.nan, np.nan)) for edge, _ in ordered],
                     dtype=np.float64).reshape(-1, 2)
    profile_points = np.where(np.isnan(along[:, 0]), 0, 2).astype(np.int32)
    profile_start = np.cumsum(profile_points, dtype=np.int64) - profile_points

    materials = {**{name: np.asarray(values(rows), dtype=np.float64) for name, values in (numeric or {}).items()},
                 GRADIENT_PERCENT: np.full(len(directed), np.nan), CLOSING_POINT: np.full(len(directed), np.nan)}
    classes = {name: CategoricalColumn.encode(values(rows)) for name, values in (categorical or {}).items()}
    references = references or ReferenceRegulations.none()
    dismounts = [(edge, point) for edge, points in sorted((dismount_points or {}).items()) for point in points]
    regulation_fields, regulation_codes = regulation_arrays(
        rows.way, rows.segment, rows.forward, regulations or NetworkRegulations.none())
    if regulations is not None:
        classes.update({kind.value: CategoricalColumn(codes, REGULATION_VOCABS[kind]) for kind, codes in regulation_codes.items()})

    columns = MemoryColumns()
    facts = {
        "node_osm_id": node_ids, "node_lat_e7": to_coordinate_units(lat), "node_lon_e7": to_coordinate_units(lon),
        # 信号の頂点は、それぞれ別の信号の交差点に入る。
        "node_signal_place": np.where(np.isin(node_ids, list(signal_nodes)), np.arange(len(node_ids)), -1).astype(np.int32),
        "node_stop_kinds": np.array([(stop_kinds_of or {}).get(int(osm), 0) for osm in node_ids], dtype=np.uint8),
        "node_branch_count": np.bincount(
            [row_of[osm] for pair in segments.values() for osm in pair], minlength=len(node_ids)).astype(np.int16),
        "edge_way_id": rows.way, "edge_segment": rows.segment, "edge_forward": rows.forward, "edge_from": tail,
        "edge_to": head, "edge_rank": np.full(len(directed), highway_rank("residential"), dtype=np.int8),
        "edge_start_bearing_deg": bearing.astype(np.float32), "edge_end_bearing_deg": bearing.astype(np.float32),
        "edge_shape_start": owner * 2, "edge_shape_points": np.full(len(directed), 2, dtype=np.int32),
        "shape_lon_e7": to_coordinate_units(lon[ends].ravel()), "shape_lat_e7": to_coordinate_units(lat[ends].ravel()),
        "numeric_values": np.column_stack(list(materials.values())).astype(EDGE_VALUE_DTYPE),
        "categorical_codes": np.column_stack([c.codes for c in classes.values()]).astype(np.int16) if classes
        else np.zeros((len(directed), 0), dtype=np.int16),
        "distance_m": distance_m.astype(np.float32), "bearing_deg": bearing.astype(np.float32),
        **regulation_fields, **references.fields(),
        "dismount_key": edge_key(np.array([way for (way, _), _ in dismounts], dtype=np.int64),
                                 np.array([segment for (_, segment), _ in dismounts], dtype=np.int64)),
        "dismount_position": np.array([position for _, (position, _) in dismounts], dtype=np.float32),
        "dismount_kind": np.array([DISMOUNT_POINTS.index(kind) for _, (_, kind) in dismounts], dtype=np.int8),
        "mid_lat_e7": to_coordinate_units((lat[tail] + lat[head]) / 2),
        "mid_lon_e7": to_coordinate_units((lon[tail] + lon[head]) / 2),
        "edge_profile_start": profile_start[owner], "edge_profile_points": profile_points[owner],
        "profile_elevation_m": along[profile_points > 0].ravel().astype(np.float32),
        "profile_position": np.tile(np.array([0.0, 1.0], dtype=np.float32), int((profile_points > 0).sum())),
    }
    for name, values in facts.items():
        put(columns, name, np.asarray(values))
    return build_road_network(
        columns, MemoryColumns(), revision=revision, numeric_ids=tuple(materials), categorical_ids=tuple(classes),
        categorical_vocab=tuple(c.vocab for c in classes.values()), reference_notes=references.notes, max_grade=MAX_GRADE,
    )



async def pending_road_network(network: RoadNetwork) -> Path:
    """組んだ`network`を、派生の作り直しと同じ口（`infrastructure/road_network_store.py: build_pending`）で、読み手がまだ拾わない
    名前のディレクトリへ書く。"""

    async def assemble(columns, ordered) -> RoadNetwork:
        return network

    return await road_network_store.build_pending(network.revision, assemble)


async def place_road_network(network: RoadNetwork) -> None:
    """組んだ`network`を書いて世代の名前にし（`infrastructure/road_network_store.py: publish`）、読み手に読ませる。"""
    road_network_store.publish(await pending_road_network(network))

class MemoryColumns:
    """道路網の列の書き先（`domain/road_network_build.py: NetworkColumns`）の、置き場のディスクの代わりにメモリへ置く代役。"""

    def __init__(self) -> None:
        self._arrays: dict[str, np.ndarray] = {}

    def fixed(self, name: str, shape: tuple[int, ...], dtype: Any) -> np.ndarray:
        self._arrays[name] = np.zeros(shape, dtype=dtype)
        return self._arrays[name]

    def growing(self, name: str, dtype: Any, trailing: tuple[int, ...] = ()) -> "_GrowingArray":
        return _GrowingArray(self._arrays, name, np.dtype(dtype), trailing)

    def __getitem__(self, name: str) -> np.ndarray:
        return self._arrays[name]

    def settle(self) -> None:
        pass


class _GrowingArray:
    def __init__(self, arrays: dict[str, np.ndarray], name: str, dtype: np.dtype, trailing: tuple[int, ...]):
        self._arrays, self._name, self._dtype, self._trailing = arrays, name, dtype, trailing
        self._parts = [np.zeros((0, *trailing), dtype=dtype)]

    def append(self, values: np.ndarray) -> None:
        self._parts.append(np.asarray(values, dtype=self._dtype).reshape(len(values), *self._trailing))

    def close(self) -> None:
        self._arrays[self._name] = np.concatenate(self._parts)

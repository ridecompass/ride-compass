"""ルートの線（GeoJSON LineString）と、点ごとの道のり・勾配の組み立て。道の形の点に断面の点を差し込む。"""
from bisect import bisect_left, bisect_right

import numpy as np

from app.domain.geo import haversine_distance_km_pairs
from app.domain.graph import LeanEdge
from app.domain.route import ELEVATION_M_DECIMALS, merge_shared_point


#: 線の点ごとの道のり（m）の桁。
POINT_DISTANCE_M_DECIMALS = 1
#: 断面の点を線へ差し込むときの経度・緯度の桁（約1cm）。
_INSERTED_DEGREE_DECIMALS = 7
#: 道の長さに対する位置がこれ以下しか違わない断面の点と形の点は、同じ点とみなす（単精度の丸めの幅）。
_SAME_POSITION = 1e-6


def _shape_positions(edges: list[LeanEdge]) -> list[list[float]]:
    """Edgeごとの、道の形の点の道の長さに対する位置（点の間の球面の距離の割合。始まりが0、終わりが1）。全部のEdgeの点を
    1回のnumpy演算で測って割る（Edgeごとに測ると、ルート1本で数千回の小さな配列の演算になる）。"""
    counts = np.array([len(edge.geometry) for edge in edges], dtype=np.int64)
    if counts.sum() == 0:
        return [[] for _ in edges]
    lats = np.array([lat for edge in edges for lat, _ in edge.geometry])
    lons = np.array([lon for edge in edges for _, lon in edge.geometry])
    along = np.concatenate([[0.0], np.cumsum(haversine_distance_km_pairs(lats[:-1], lons[:-1], lats[1:], lons[1:]))])
    first = np.cumsum(counts) - counts  # Edgeの始まりの点の番号（前のEdgeの終わりとの間は、引き算で落ちる）
    # 点の無いEdgeの番号は点の並びの外を指しうるので、並びの中へ収める（その値は点の数0で繰り返されず、使われない）。
    first_at = np.minimum(first, len(along) - 1)
    last_at = np.minimum(np.maximum(first + counts - 1, first), len(along) - 1)
    total = np.repeat(along[last_at] - along[first_at], counts)
    at = (along - np.repeat(along[first_at], counts)) / total
    flat = at.tolist()
    return [flat[start:start + count] for start, count in zip(first.tolist(), counts.tolist())]


def _between(positions: list[float], values: list[float], at: float) -> float:
    """位置の並び`positions`（昇順）の上の値の並び`values`を、位置`at`で直線に読む（範囲の外は端の値）。道1本の点の数個に
    使うので`np.interp`を呼ばない（1回ごとに配列へ写す手間で、ルート1本の線の組み立てが遅くなる）。"""
    i = min(max(bisect_right(positions, at) - 1, 0), len(positions) - 2)
    span = positions[i + 1] - positions[i]
    t = min(max((at - positions[i]) / span, 0.0), 1.0) if span > 0 else 0.0
    return values[i] + (values[i + 1] - values[i]) * t


def _edge_points(edge: LeanEdge, shape_at: list[float]) -> list[tuple[list[float], float, float | None]]:
    """道1本の、走る向きに並べた線の点（RFC 7946 の位置）と、点ごとの道の長さに対する位置（始まりが0、終わりが1）と、点の手前の、
    丸める前の断面の勾配（%。標高が無ければNone）。
    `shape_at`は道の形の点の位置（`_shape_positions`）。

    道の形の点（OSM の点。道の向きが変わる所にある）と断面の点（標高の折れ目にある。`domain/graph.py: LeanEdge.profile`）を位置の順に合わせる。
    断面の点は形の上の同じ位置へ差し込み、形の点の標高は前後の断面の点の間を位置で直線に読む——どちらかの点の標高が無ければ、
    その点は標高を持たない。
    """
    shape = edge.geometry
    if not shape:
        return []
    lats = [lat for lat, _ in shape]
    lons = [lon for _, lon in shape]
    profile_at = [at for at, _ in edge.profile]

    def elevation_at(at: float) -> float | None:
        if len(profile_at) < 2:
            return None
        i = min(max(bisect_right(profile_at, at) - 1, 0), len(profile_at) - 2)
        lower, upper = edge.profile[i][1], edge.profile[i + 1][1]
        if lower is None or upper is None:
            return None
        return round(_between(profile_at[i:i + 2], [lower, upper], at), ELEVATION_M_DECIMALS)

    def grade_before(at: float) -> float | None:
        # 断面の位置は単精度で持つので、断面の点と同じ点がわずかに先にずれても手前の間に入れる。
        i = bisect_left(profile_at, at - _SAME_POSITION) - 1
        if not 0 <= i < len(profile_at) - 1:
            return None
        (lower_at, lower), (upper_at, upper) = edge.profile[i:i + 2]
        length_m = edge.distance_m * (upper_at - lower_at)
        return None if lower is None or upper is None or not length_m > 0 else (upper - lower) / length_m * 100

    points: dict[float, tuple[float, float, float | None]] = {
        at: (lon, lat, elevation_at(at)) for at, lat, lon in zip(shape_at, lats, lons)}
    for at, elevation_m in edge.profile:
        j = bisect_left(shape_at, at)
        nearest = min(shape_at[max(j - 1, 0):j + 1], key=lambda candidate: abs(candidate - at))
        if abs(nearest - at) <= _SAME_POSITION:  # 断面の位置は単精度で持つので、形の点とわずかにずれうる
            at = nearest
        if at in points:
            lon, lat, _ = points[at]
        else:
            lon = round(_between(shape_at, lons, at), _INSERTED_DEGREE_DECIMALS)
            lat = round(_between(shape_at, lats, at), _INSERTED_DEGREE_DECIMALS)
        points[at] = (lon, lat, None if elevation_m is None else round(elevation_m, ELEVATION_M_DECIMALS))
    return [([lon, lat] if m is None else [lon, lat, m], at, grade_before(at)) for at, (lon, lat, m) in sorted(points.items())]


def concat_edge_geometries(edges: list[LeanEdge]) -> tuple[dict, list[int], list[float], list[float | None]]:
    """経路上のEdge群を、ひとつながりのGeoJSON LineStringと、Edgeの境界点の位置と、点ごとのルートの始まりからの道のり（m）と、
    点ごとの手前の断面の勾配（%、`_edge_points`）へ変換する。線の点は`_edge_points`（形の点と断面の点を合わせ、標高を持つ）。点ごとの道のりは、Edgeの始まりまでの長さの和に、
    Edgeの中の位置×Edgeの長さを足したもの。

    隣接するEdgeの境界点（前Edgeの終端＝次Edgeの始端）は重複させないため、**座標列だけ
    からはどこがEdgeの境目か復元できない**。Edge単位で決めた区間を地図へ帯として描く
    ために境界の位置を併せて返す。

    2つ目の戻り値は`len(edges) + 1`件で、`coordinates[offsets[i]:offsets[j] + 1]`が
    Edge i〜j-1のひとつながりの形状になる。**同じ関数が線と境界の位置と道のりを作る**——別々に組み立てると
    ずれても型でも例外でも現れず、地図上で帯だけが1点ずれる。
    """
    coordinates: list[list[float]] = []
    distances: list[float] = []
    grades: list[float | None] = []
    offsets: list[int] = []
    start_m = 0.0
    for edge, shape_at in zip(edges, _shape_positions(edges)):
        offsets.append(max(len(coordinates) - 1, 0))
        points = _edge_points(edge, shape_at)
        skip = merge_shared_point(coordinates, [point for point, _, _ in points[:1]])
        for point, at, grade in points[skip:]:
            coordinates.append(point)
            grades.append(grade)
            distances.append(round(start_m + at * edge.distance_m, POINT_DISTANCE_M_DECIMALS))
        start_m += edge.distance_m
    offsets.append(max(len(coordinates) - 1, 0))
    return {"type": "LineString", "coordinates": coordinates}, offsets, distances, grades

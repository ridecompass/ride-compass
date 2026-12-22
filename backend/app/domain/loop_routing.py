"""周回・目的地ルートの探索結果を運ぶ型と、その欄を組む計算。

探索の実装（`services/road_graph_engine.py`）と、候補を並べる戦略
（`services/route_generator.py`）の両方が読むため、どちらにも属さないここに置く。
"""

from dataclasses import dataclass
from typing import Any

import numpy as np

from app.domain.geo import KM_PER_DEGREE_LATITUDE, LatLonPoint, haversine_distance_km_array, km_per_degree_longitude


@dataclass
class LoopTurnaround:
    """`select_loop_turnarounds`が返す折返し点候補。

    `bearing`は起点から見た折返し点の方位で、表示ラベル用であり候補選定には使わない。
    `data`は復路探索に使う中間データで、型は探索の実装が決める。
    """

    bearing: int
    data: Any
    # 周回の見込み（前段を含む全長m・費用の秒）。脚ごとの最短の和で、組み立てた周回の値とは違う。
    estimated_m: float
    estimated_cost: float


@dataclass
class PairFirst:
    """中継点2つの周回（出発→1つ目→2つ目→出発）の1つ目。`select_loop_turnarounds`が並べ、候補の列の先頭に来たら
    `pair_turnarounds`が2つ目を並べる。見込み（全長m・費用の秒）は1つ目で折り返す周回の脚の和で、列の順を決める。
    `data`は探索の実装が決める。"""

    data: Any
    estimated_m: float
    estimated_cost: float


@dataclass
class LoopTurnarounds:
    """`select_loop_turnarounds`の結果。`singles`は中継点1つの周回の候補、`firsts`は中継点2つの周回の1つ目。`plan`は
    2つ目を並べるための材料で、型は探索の実装が決める（中継点2つの周回を作らないときはNone）。"""

    singles: list[LoopTurnaround]
    firsts: list[PairFirst]
    plan: Any


def estimated_per_km(estimate: "LoopTurnaround | PairFirst") -> float:
    """周回の見込みの1kmあたりの費用（秒）。候補の列の順。"""
    return estimate.estimated_cost / (estimate.estimated_m / 1000.0)


@dataclass
class TracedLoop:
    """`trace_loops_from_turnaround`/`select_via_nodes`等、探索が確定した1本の経路。距離フィルタに必要な情報と、
    `evaluate_loops`が`EvaluatedRoute`を組み立てるための経路（探索用グラフの区間の番号列。
    戦略層は中身を読まない）を運ぶ。
    """

    # 出発地から見た中継点の方位。名前（`direction_label`）にだけ使い、方位を持たない経路（目的地で終わる・
    # 距離なしの代わりの道）はNone。
    bearing: int | None
    distance_km: float
    data: list[int]
    # 経路上の各Edgeがどのレグ（`services/road_graph_context.py: RoadGraphContext.legs`の添字。前段の区間ごとのレグのあとに往路・帰り）の
    # コスト配列で探索されたか。区間表示が探索と同じ配列から値を読むために使う。既定値を持たせない——省略できると、
    # 帰りまで往路の時刻で評価した区間表示が黙って出る（探索と表示が別の配列を読む）。
    leg_of_edge: list[int]
    # 置いた経由地を通る所（経路の区間の列での位置。その経由地より前の区間の数）。置いた順に並ぶ。既定値を持たせない——
    # 省略できると、経由地を通る経路が経由地の道のりを持たないまま黙って出る。
    waypoint_offsets: list[int]
    # 逆に回った経路も作って比べてよいか。組むときに回る向きを選んでおらず、出発地へ戻り、逆に回っても置いた経由地を
    # 置いた順に通るとき（経由地が1つ以下）だけ真（`road_graph_candidates.py: _build_best_candidate`）。置いた順は利用者の
    # 意図なので崩さない。
    reversible: bool


def waypoint_offsets_along(nodes: list[int], waypoint_nodes: list[int | None]) -> list[int]:
    """置いた経由地を、組んだ経路（通るノードの列`nodes`）が置いた順に通る所（`TracedLoop.waypoint_offsets`）。
    `waypoint_nodes`は置いた順の経由地を寄せたNode（寄せられなければNone）。1つでも通らなければ（乗り換えで経由地を
    飛ばした・寄せられない）空にする——並びの何番目が何番目の経由地かを崩さないため、通らない経由地だけを抜かない。"""
    offsets: list[int] = []
    start = 0
    for node in waypoint_nodes:
        if node is None or node not in nodes[start:]:
            return []
        # 同じNodeへ寄った経由地が続けば同じ所を通る（生成の前段の、長さ0の区間と同じ）。
        start = nodes.index(node, start)
        offsets.append(start)
    return offsets


@dataclass(frozen=True)
class LoopShape:
    """周回の形の測り。往復の形からどれだけ離れて周回しているかを、生成の常時のサマリで数えるために出す。"""

    # 同じ道（進行方向を問わない物理区間）を2度目以降に走る距離の割合（0〜1）。
    repeated: float
    # 出発地から一番遠い頂点までの直線距離÷全長。同じ道の往復で0.5、円で1/π。
    reach: float
    # 頂点の並びが囲む面積÷全長²。同じ道の往復で0、円で最大の1/(4π)。自分と交わる形（8の字）は、逆に回る部分の面積が打ち消し合う。
    enclosed: float


def loop_shape(latitudes: np.ndarray, longitudes: np.ndarray, length_m: float, repeated: float) -> LoopShape:
    """経路の頂点（出発地から通る順。最後は出発地へ戻る）の緯度・経度と全長から、周回の形の測りを求める。"""
    if length_m <= 0:
        return LoopShape(repeated=repeated, reach=0.0, enclosed=0.0)
    origin = LatLonPoint(float(latitudes[0]), float(longitudes[0]))
    reach_m = float(haversine_distance_km_array(latitudes, longitudes, origin).max()) * 1000
    # 周回の範囲（数十km）では出発地のまわりの平面への近似で足りる。
    x = (longitudes - origin.longitude) * km_per_degree_longitude(origin.latitude) * 1000
    y = (latitudes - origin.latitude) * KM_PER_DEGREE_LATITUDE * 1000
    area_m2 = abs(float(np.dot(x, np.roll(y, -1)) - np.dot(np.roll(x, -1), y))) / 2
    return LoopShape(repeated=repeated, reach=reach_m / length_m, enclosed=area_m2 / length_m**2)

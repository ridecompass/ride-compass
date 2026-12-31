"""周回・目的地ルートの探索結果を運ぶ型と、その欄を組む計算。

探索の実装（`services/road_graph_engine.py`）と、候補を並べる戦略
（`services/route_generator.py`）の両方が読むため、どちらにも属さないここに置く。
"""

from collections.abc import Sequence
from dataclasses import dataclass


@dataclass
class TracedLoop:
    """探索が確定した1本の経路。長さと、
    `evaluate_loops`が`EvaluatedRoute`を組み立てるための経路（探索用グラフの区間の番号列。
    戦略層は中身を読まない）を運ぶ。
    """

    # 出発地から見た途中の点の方位。名前（`direction_label`）にだけ使い、方位を持たない経路（目的地で終わる・
    # 長さの指定が無い）はNone。
    bearing: int | None
    distance_km: float
    data: list[int]
    # 経路上の各Edgeがどのレグ（`services/road_graph_context.py: RoadGraphContext.legs`の添字。前段の区間ごとのレグのあとに、道を選ぶ部分のレグ）の
    # コスト配列で探索されたか。区間表示が探索と同じ配列から値を読むために使う。既定値を持たせない——省略できると、
    # 終わりぎわまで走り出しの時刻で評価した区間表示が黙って出る（探索と表示が別の配列を読む）。
    leg_of_edge: list[int]
    # 置いた経由地を通る所（経路の区間の列での位置。その経由地より前の区間の数）。置いた順に並ぶ。既定値を持たせない——
    # 省略できると、経由地を通る経路が経由地の道のりを持たないまま黙って出る。
    waypoint_offsets: list[int]
    # 経由地の道ごとの、線から外れた所をつないだ数（`fixed_roads.py: FixedRoad.joins`、経由地の道の並び）。
    road_joins: list[int]


def waypoint_offsets_along(nodes: list[int], waypoint_nodes: Sequence[int | None]) -> list[int]:
    """置いた経由地を、組んだ経路（通るノードの列`nodes`）が置いた順に通る所（`TracedLoop.waypoint_offsets`）。
    `waypoint_nodes`は置いた順の経由地を寄せたNode（寄せられなければNone）。1つでも通らなければ（差し替えで経由地を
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

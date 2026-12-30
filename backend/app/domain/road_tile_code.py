"""道の線のタイルが焼くものを決める domain のコードの宣言。並べたモジュールの中の関数・定数をどれか1つ変えると、そのタイルは焼き直しになる。

並べるのはモジュールで、関数を1つずつ並べない（補助の関数を足し・変えても並べ漏れが起きない）。焼く処理が新しく別のモジュールを
呼んだら、そのモジュールをここへ足す。焼く中身を決めないモジュールを足すと、関係の無い変更でもタイルを焼き直す。
"""

from types import ModuleType

from app.domain import (
    attributes, feature_materials, geo, hard_filters, legal_rules, material_catalog, region, regulation_reference, road_avoidance,
    drawn_roads, road_classes, road_conditions, road_features, road_network, road_network_build, search_graph, search_materials,
    time_zone, timed_regulations, traffic_regulation, turn_signs,
)

#: ズームごとに描く区間を道路網の配列から選ぶコード（`domain/drawn_roads.py: drawn_rows`）。路面タイルと参考の層が同じ区間を描く。
_DRAWN_ROWS_CODE: tuple[ModuleType, ...] = (
    drawn_roads, road_network, search_graph, road_classes, road_conditions, attributes, search_materials, material_catalog,
    region)

#: 路面タイルの値（地図の線の層・0次ハードフィルタ・時刻で効く規制・曲がる所の禁止の標識）を決めるコード。
ROAD_SURFACE_TILE_CODE: tuple[ModuleType, ...] = (
    *_DRAWN_ROWS_CODE, road_features, feature_materials, timed_regulations, traffic_regulation, time_zone, hard_filters, road_avoidance,
    legal_rules, turn_signs, geo, road_network_build)

#: 地図の参考の層（警察の台帳の規制の当たり）の値を決めるコード。
REGULATION_REFERENCE_TILE_CODE: tuple[ModuleType, ...] = (
    *_DRAWN_ROWS_CODE, regulation_reference, traffic_regulation, time_zone)

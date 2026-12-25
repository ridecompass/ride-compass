"""路面タイルと地図の参考の層が描く道: ズームごとに描く区間の選び方と、両方の層が道に載せるプロパティ。

ここは両方の層のタイルの中身を決めるので、両方の焼き直しの署名（`domain/road_tile_code.py`）に入る。路面タイルだけが読むものは
ここへ置かない（参考の層まで焼き直しになる）。
"""

import numpy as np

from app.domain.material_catalog import HIGHWAY
from app.domain.region import ROAD_SURFACE_ALL_WAYS_MIN_ZOOM, ROAD_SURFACE_TILE_HIGHWAYS
from app.domain.road_classes import RoadClassDefinitions, selected_rows
from app.domain.road_network import RoadNetwork, edge_facts, edge_key, key_rows
from app.domain.search_materials import ColumnsOrEmpty

#: 路面タイルが、一方通行の道に生成が辿れる向きを載せるプロパティと、その値（形の始点から終点の向きだけか、逆向きだけか）。
#: 地図の線の層のid（英小文字・数字・`_`）と重ならないよう`-`を含める。
ONE_WAY_PROPERTY = "one-way"
ONE_WAY_ALONG = "along"
ONE_WAY_AGAINST = "against"
#: 路面タイルが、道の種別（OSMの`highway`の値。材料`highway`）を載せるプロパティ。地図はこれで背景の地図が描く道の幅を引く。
HIGHWAY_PROPERTY = "osm-highway"


def drawn_rows(network: RoadNetwork, z: int, rows: np.ndarray, definitions: RoadClassDefinitions) -> np.ndarray:
    """区間の行`rows`のうち、ズーム`z`の路面タイルが描く行。`ROAD_SURFACE_TILE_HIGHWAYS`に載るズームはそこに書いた道の種別
    （材料`highway`）の行だけ、`ROAD_SURFACE_ALL_WAYS_MIN_ZOOM`より引いたズームは引いた地図で描かない区分（区分の全体
    `definitions`の`detail_classes`）に当たる行を除く。"""
    if (drawn := ROAD_SURFACE_TILE_HIGHWAYS.get(z)) is not None:
        column = network.categorical_ids.index(HIGHWAY)
        picked = np.isin(np.asarray(network.categorical_vocab[column], dtype=object), drawn)
        rows = rows[picked[np.asarray(network.categorical_codes[rows, column], dtype=np.int64)]]
    if z >= ROAD_SURFACE_ALL_WAYS_MIN_ZOOM or not definitions.detail_classes:
        return rows
    # 道路網に無い材料は値の無い列で読む。
    facts = ColumnsOrEmpty(edge_facts(network, rows), len(rows), definitions)
    return rows[~selected_rows(definitions, definitions.detail_classes, facts, len(rows))]


def undrawn_edges(network: RoadNetwork, z: int, way_ids: np.ndarray, segments: np.ndarray,
                  definitions: RoadClassDefinitions) -> np.ndarray:
    """区間`(道, 区間番号)`ごとの、道路網にあってズーム`z`の路面タイルが描かない（`drawn_rows`が除く）か。道路網に無い区間は偽。"""
    positions, rows = key_rows(network, edge_key(way_ids, segments))
    drawn = np.isin(rows, drawn_rows(network, z, rows, definitions))
    undrawn = np.zeros(len(way_ids), dtype=bool)
    undrawn[positions] = True
    undrawn[positions[drawn]] = False
    return undrawn

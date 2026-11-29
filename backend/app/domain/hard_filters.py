"""0次ハードフィルタ（Hard Constraint）。

費用の計算には登場させず、ルーティンググラフから除外する判定だけを担う。
フィルタはどれもいつも効き、要求で切れない。判定（`compute_search_exclusion`）は
レジストリをループするため、フィルタを増やしても判定側は無変更で反映される。フィルタは道の区分（`domain/road_classes.py`）と
同じ形の条件で事実の列に当て、区分の宣言とは別に持つ。道の区分ごとの避け方（`domain/road_avoidance.py`）も同じ判定で、除く区間と
避け方の倍率を掛ける区間に分ける。
"""

from collections.abc import Mapping
from dataclasses import replace
from typing import TYPE_CHECKING, NamedTuple

import numpy as np

from app.domain.attributes import CategoricalColumn, MaterialColumn
from app.domain.material_catalog import PEDESTRIAN_ROAD
from app.domain.road_avoidance import AvoidanceLevel, RoadAvoidanceMasks, road_avoidance_masks
from app.domain.road_classes import Condition, ConditionTerm, conditions_match
from app.domain.traffic_regulation import BICYCLE_PROHIBITED

if TYPE_CHECKING:
    # 表を組む側（`domain/search_materials.py`）がこのファイルの判定を使うので、型だけを読む。
    from app.domain.search_materials import SearchMaterials


class _HardFilter(NamedTuple):
    #: 画面に出す名前と説明。フィルタと同じ行に持つ——名前だけ別の表にすると、フィルタを
    #: 足したときに名前の無い行ができ、画面に内部名が出る。
    label: str
    description: str
    #: 該当する道（`domain/road_classes.py: conditions_match`の条件。どれかに当たる道）。
    conditions: list[Condition]


def _fact_is(fact_key: str, *values: str) -> Condition:
    return {fact_key: ConditionTerm(fact_values=list(values), negated=False, matches_absent=False)}


# 自転車が走ってはいけない道。どれもいつも除き、要求では入り切りを受けない。時刻で変わる事実（材料`pedestrian_road`）を読む
# フィルタは、判定する側が渡した時刻の事実の列で決まる。
HARD_FILTERS: dict[str, _HardFilter] = {
    "motorway": _HardFilter(
        "高速道路・自動車専用道路",
        "高速道路と、自動車専用の標識のある一般道[バイパス等]。自転車は通れないので、いつも経路から外します。",
        [_fact_is("highway", "motorway", "motorway_link"), _fact_is("motorroad", "yes")],
    ),
    "no_bicycle": _HardFilter(
        "自転車通行禁止",
        "自転車の通行が禁止された道。いつも経路から外します。",
        [_fact_is("bicycle", "no")],
    ),
    "pedestrian_bicycle": _HardFilter(
        "歩行者用道路[自転車も通行禁止の時間]",
        "時間を決めて歩行者だけが通れる道[歩行者天国等]で、自転車も通れない時間。その時間に通る見込みなら、いつも経路から外します。",
        [_fact_is(PEDESTRIAN_ROAD, BICYCLE_PROHIBITED)],
    ),
}

#: 0次ハードフィルタの条件が読む事実の材料のid。
HARD_FILTER_FACT_KEYS: frozenset[str] = frozenset(
    fact for spec in HARD_FILTERS.values() for condition in spec.conditions for fact in condition
)


#: 路面タイルが、道の当たる0次ハードフィルタの名前を載せるプロパティ。地図の線の層のid（分け方の鍵。英小文字・数字・`_`の綴り）と
#: 重ならないよう`-`を含める。
HARD_FILTER_PROPERTY = "hard-filter"


def hard_filter_column(columns: Mapping[str, MaterialColumn], n: int) -> CategoricalColumn:
    """区間ごとに、当たる0次ハードフィルタの名前（当たらなければ値なし。いくつも当たれば`HARD_FILTERS`の先のもの）。"""
    codes = np.zeros(n, dtype=np.int16)
    for code, spec in reversed(list(enumerate(HARD_FILTERS.values(), start=1))):
        codes[conditions_match(spec.conditions, columns, n)] = code
    return CategoricalColumn(codes, (None, *HARD_FILTERS))


def hard_filtered(columns: Mapping[str, MaterialColumn], n: int) -> np.ndarray:
    """区間ごとに、0次ハードフィルタのどれかに当たるか。"""
    return hard_filter_column(columns, n).codes != 0


def compute_routable_nodes(
    edge_from: np.ndarray,
    edge_to: np.ndarray,
    hard_filter_excluded: np.ndarray,
    node_count: int,
) -> np.ndarray:
    """0次ハードフィルタで除外されなかった区間が1本以上あるノード（ノード番号順の真偽）。

    探索用グラフ（`domain/search_graph.py: LazyRoadGraph`）はHard Constraintをグラフ構造では
    なくコスト（`math.inf`）で表現するため、「実際に経路探索可能なNode」はここで別途
    求める必要がある。

    `hard_filter_excluded`は呼び出し元が探索コストを`inf`にするのに使うのと同じ配列を
    そのまま渡す想定で、`edge_from`・`edge_to`と**同じ行順・同じ長さ**。
    """
    kept = ~np.asarray(hard_filter_excluded, dtype=bool)
    routable = np.zeros(node_count, dtype=bool)
    routable[np.asarray(edge_from)[kept]] = True
    routable[np.asarray(edge_to)[kept]] = True
    return routable


def compute_search_exclusion(
    search_materials: "SearchMaterials",
    road_avoidance: Mapping[str, AvoidanceLevel],
    multipliers: Mapping[AvoidanceLevel, float],
) -> RoadAvoidanceMasks:
    """探索の材料の表が持つ0次ハードフィルタ・区分の列から、リクエスト時点の`road_avoidance`（段の倍率は`multipliers`）を
    反映した、探索から除く区間と、区間の費用に掛ける避け方の倍率を求める。"""
    rows = road_avoidance_masks(
        search_materials.road_classes, road_avoidance, multipliers, len(search_materials.distance_m))
    return replace(rows, excluded=rows.excluded | search_materials.hard_filtered)

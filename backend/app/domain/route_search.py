"""ルート探索が候補を選ぶときの判断（折返し点・復路・代替経路の選び方と並べ方、地点を寄せてよい距離）。"""

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass

import numpy as np

from app.domain.cycling_speed import top_speed_kmh
from app.domain.loop_routing import TracedLoop
from app.domain.geo import (
    KM_PER_DEGREE_LATITUDE,
    LatLon,
    LatLonPoint,
    haversine_distance_km_array,
    km_per_degree_longitude,
)
from app.domain.leg_costs import LegCostArrays, LegCostComposer
from app.domain.ledger_costs import COST_WORDING
from app.domain.route import COST_SECONDS_DECIMALS, EvaluatedRoute, seconds_per_km
from app.domain.route_diversity import pareto_layer_index
from app.domain.routing import time_bin_of
from app.domain.tuning import Tuning
from app.domain.wind import cruise_hours, kmh_to_ms

# --- フロンティア方式の折返し点選定・復路探索 ---
# 折返し点・周回・帰りの選び方の値は較正値（`domain/tuning.py`の`search.*`）で、呼び手が束`Tuning`で渡す。


def corridor_overlap_ratios(tuning: Tuning) -> list[float]:
    """同じ道筋の候補を間引く重なりの上限と、候補が埋まらないときに緩めた上限（昇順）。

    周回の折返し点の往路どうしにも、距離なしの目的地の代替経路（前向き＋後ろ向き）どうしにも使う——どちらも
    「同じ道筋の候補が上位を占めるのを防ぐ」判断なので、片方だけ変える理由が無い。
    """
    return [
        tuning.value("search.turnaround_max_overlap_ratio"),
        tuning.value("search.turnaround_relaxed_overlap_ratio"),
    ]


def loop_max_overlap_ratio(tuning: Tuning) -> float:
    """帰りまで継いだ周回どうしの、進む向きを無視した重なりの上限。"""
    return tuning.value("search.loop_max_overlap_ratio")


def loop_to_outbound_ratios(tuning: Tuning) -> tuple[float, float]:
    """周回全長／往路実距離の比の見込みの下限・上限。往路は軸コスト最適経路、帰りはその往路を避けて探すため、
    帰りは往路と同程度以上に長くなる。上下限は解析的には決まらず、実分布から置く。"""
    return tuning.value("search.loop_to_outbound_ratio_min"), tuning.value("search.loop_to_outbound_ratio_max")


def distance_tolerance_km(distance_km: float, tuning: Tuning) -> float:
    """全長の目標からの許容（km）。目標の距離に対する割合の較正値から決め、長い目標ほど広くする。"""
    return distance_km * tuning.value("search.distance_tolerance_ratio")


#: 学習する迂回率の実測に使う到達Nodeの、起点からの道なり距離の下限（m）。直線距離が短いNodeほど
#: 比が大きくぶれるため、起点のすぐ近くを除く（目的地ルートの前向き木が使う）。
DETOUR_RATIO_MIN_ROAD_M = 1000.0
#: 近い探索範囲をまとめる粒度。bboxを覆うこのズームのタイル集合が同じなら、学習した迂回率を
#: 共有する。z12は東京付近で1辺約8km。
DETOUR_RATIO_SHARING_ZOOM = 12


@dataclass(frozen=True)
class LengthBand:
    """候補にする全長の帯（m）。目標±許容で、帯に入る全長だけを候補にする。"""

    target_m: float
    tolerance_m: float

    @classmethod
    def from_km(cls, distance_km: float, tolerance_km: float) -> "LengthBand":
        return cls(target_m=distance_km * 1000.0, tolerance_m=tolerance_km * 1000.0)

    @property
    def lower_m(self) -> float:
        return self.target_m - self.tolerance_m

    @property
    def upper_m(self) -> float:
        return self.target_m + self.tolerance_m


def turnaround_ring_m(distance_km: float, tolerance_km: float, tuning: Tuning) -> tuple[float, float, float]:
    """折返し点を探すリング（往路の実距離の範囲）の下限・上限と中心（m）。

    周回全長が目標±許容に収まるよう`[(目標-許容)/MIN, (目標+許容)/MAX]`に置き、許容が見込みの幅より狭く
    範囲が反転する場合は`(目標±許容)/比の見込みの中央`へ置き直す——下限で割ると往路が見込みの中央より長くなり、
    継いだ周回のほとんどが目標より長すぎて落ちる。

    中心（並べ方の「リング中心に近い順」の基準）は上下限の平均ではなく、目標を比の見込みの中央で割った値にする——
    許容が目標以上のとき下限が0で頭打ちになり、上下限の平均だと中心が0付近まで下がって極端に短い往路が上位に来る。
    """
    ratio_min, ratio_max = loop_to_outbound_ratios(tuning)
    band = LengthBand.from_km(distance_km, tolerance_km)
    lower_m = max(0.0, band.lower_m / ratio_min)
    upper_m = band.upper_m / ratio_max
    ratio_mid = (ratio_min + ratio_max) / 2.0
    if lower_m > upper_m:
        lower_m = max(0.0, band.lower_m / ratio_mid)
        upper_m = band.upper_m / ratio_mid
    return lower_m, upper_m, band.target_m / ratio_mid


def relay_band(
    fixed_m: float, outbound_m: np.ndarray, return_shortest_m: np.ndarray, distance_km: float, tolerance_km: float,
    tuning: Tuning,
) -> tuple[np.ndarray, np.ndarray]:
    """距離ありで、置いた点を通るか目的地で終わるときの、中継点の帯と並べる鍵（中継点ごと）。

    中継点ごとの全長の見込み（前段`fixed_m`＋往路`outbound_m`＋帰りの最短`return_shortest_m`×帰りの比）が目標±許容に
    収まる中継点を帯に入れる。帰りの比は周回の比の見込み（`loop_to_outbound_ratios`）から1を引いたもので、周回の帰り
    （≈往路×(比−1)）と同じ見込みを置く（別に持つと、周回と目的地で帰りの見込みが食い違う）。ただし1を下回らせない——周回の
    帰りは費用で選んだ往路より短くもなりうるが、ここで掛ける相手は帰りの最短そのもので、帰りがそれより短くなることは無い。
    見込みの幅が許容の幅より広い中継点は、全長を見込みの中央の1点として見る。
    届かない（長さが有限でない）中継点は帯に入らない。鍵は全長の見込みの中央と目標のずれ（m）で、目標より短すぎる経路も
    長すぎる経路も対称に扱う。
    """
    loop_min, loop_max = loop_to_outbound_ratios(tuning)
    return_min, return_max = max(1.0, loop_min - 1.0), max(1.0, loop_max - 1.0)
    band = LengthBand.from_km(distance_km, tolerance_km)
    head_m = fixed_m + np.asarray(outbound_m, dtype=float)
    shortest_m = np.asarray(return_shortest_m, dtype=float)
    low_m = head_m + shortest_m * return_min
    high_m = head_m + shortest_m * return_max
    center_m = head_m + shortest_m * (return_min + return_max) / 2.0
    too_wide = high_m - low_m > 2.0 * band.tolerance_m
    low_m = np.where(too_wide, center_m, low_m)
    high_m = np.where(too_wide, center_m, high_m)
    with np.errstate(invalid="ignore"):
        in_band = (low_m >= band.lower_m) & (high_m <= band.upper_m)
    return in_band, np.abs(center_m - band.target_m)


def turnaround_band(
    outbound_m: np.ndarray, distance_km: float, tolerance_km: float, tuning: Tuning,
) -> tuple[np.ndarray, np.ndarray]:
    """経由地の無い周回の、折返し点の帯と並べる鍵（折返し点ごと）。

    往路の実距離`outbound_m`がリング（`turnaround_ring_m`）に入る点を帯に入れる。届かない（長さが有限でない）点は
    帯に入らない。鍵は往路の実距離とリング中心のずれ（m）で、周回では距離が「短いほど良い」ではなく「目標に近いほど
    良い」ため、目標より短すぎる往路（起点のすぐ近くで折り返す周回）も長すぎる往路も対称に扱う。
    """
    lower_m, upper_m, center_m = turnaround_ring_m(distance_km, tolerance_km, tuning)
    length_m = np.asarray(outbound_m, dtype=float)
    with np.errstate(invalid="ignore"):
        in_band = (length_m >= lower_m) & (length_m <= upper_m)
    return in_band, np.abs(length_m - center_m)


#: 中継点2つの周回（出発→P1→P2→出発）の区間の数。P1・P2は、往路の実距離が全長をこの数で等しく割った帯に置く
#: （3辺がほぼ等しい三角を作る形の定義で、調整する値ではない）。
TWO_RELAY_LEGS = 3


def two_relay_band(
    outbound_m: np.ndarray, distance_km: float, tolerance_km: float,
) -> tuple[np.ndarray, np.ndarray]:
    """中継点2つの周回の、中継点（P1・P2）の帯と並べる鍵（点ごと）。

    往路の実距離`outbound_m`が目標±許容を`TWO_RELAY_LEGS`で割った範囲に入る点を帯に入れる。届かない（長さが有限でない）
    点は帯に入らない。鍵は往路の実距離と帯の中心のずれ（m）で、`turnaround_band`と同じく短すぎる側も長すぎる側も対称に扱う。
    """
    band = LengthBand.from_km(distance_km, tolerance_km)
    length_m = np.asarray(outbound_m, dtype=float)
    with np.errstate(invalid="ignore"):
        in_band = (length_m >= band.lower_m / TWO_RELAY_LEGS) & (length_m <= band.upper_m / TWO_RELAY_LEGS)
    return in_band, np.abs(length_m - band.target_m / TWO_RELAY_LEGS)


def second_relay_fits(
    first_m: float, first: LatLon, outbound_m: np.ndarray, lat: np.ndarray, lon: np.ndarray, detour_ratio: float,
    distance_km: float, tolerance_km: float,
) -> np.ndarray:
    """1つ目の中継点（往路の実距離`first_m`、位置`first`）に対して、2つ目の中継点の候補（往路の実距離`outbound_m`・位置
    `lat`・`lon`）ごとに、周回の全長の見込みが目標±許容に入るか。

    見込みは 往路(P1)＋P1からP2までの直線距離×迂回率`detour_ratio`＋往路(P2)。帰り（P2→出発）の長さを往路(P2)で見込むのは、
    経由地の無い周回の折返し（`turnaround_ring_m`）が帰りを往路の長さで見込むのと同じ。
    """
    band = LengthBand.from_km(distance_km, tolerance_km)
    middle_m = haversine_distance_km_array(lat, lon, first) * 1000.0 * detour_ratio
    estimate_m = first_m + middle_m + np.asarray(outbound_m, dtype=float)
    with np.errstate(invalid="ignore"):
        return (estimate_m >= band.lower_m) & (estimate_m <= band.upper_m)


def two_relay_pool_count(pool_size: int, tuning: Tuning) -> int:
    """折返し点のプール`pool_size`件のうち、中継点2つの周回に割く件数。"""
    share = tuning.checked("search.two_relay_pool_share", lambda v: 0.0 <= v <= 1.0, "0以上1以下")
    return round(pool_size * share)


def retrace_penalized(costs: np.ndarray, travel_seconds: np.ndarray, tuning: Tuning) -> np.ndarray:
    """復路探索の間に、往路の区間（と同じNode対の逆向きの区間）へ置くコスト。罰は区間の所要時間`travel_seconds`（`costs`と
    同じ形）に掛け、費用には掛けない——費用に掛けると、避け方の倍率で費用を下げた「好む」の道ほど罰が縮み、帰りが好む道を
    往復する。倍率は有限でなければ断る——帰りが往路を戻るほかに道が無い区間（袋小路等）は通れる必要がある。1未満も断る
    （費用が負になりうる）。"""
    multiplier = tuning.checked("search.retrace_penalty_multiplier", lambda v: v >= 1, "1以上")
    # 通れない区間（所要時間も費用も無限大）は罰を足さない（倍率がちょうど1のとき 0 × 無限大 が NaN になる）。
    return costs + (multiplier - 1.0) * np.where(np.isinf(travel_seconds), 0.0, travel_seconds)


#: 1kmあたりの費用の秒の、区別する最小の差。候補を選ぶパレート層と周回の並べ方は、この刻みで同点とみなす。刻みは応答に出す秒の桁。
PER_KM_QUANTUM = 10.0 ** -COST_SECONDS_DECIMALS


def _per_km_key(per_km: np.ndarray) -> np.ndarray:
    """1kmあたりの秒を、`PER_KM_QUANTUM`の刻みの数にしたもの（同点の比べに使う）。"""
    return np.rint(np.asarray(per_km, dtype=float) / PER_KM_QUANTUM).astype(np.int64)


@dataclass(frozen=True)
class _CandidateRanking:
    """`rank_by_pareto_layers`の結果。`layer_key`・`cost_key`は渡した候補の位置ごと。"""

    #: 渡した候補の位置を、並べた順に`max_examined`件まで（Noneなら全件）。
    order: np.ndarray
    #: パレート層の番号（層に入らなかった候補は最大値で最後尾）。
    layer_key: np.ndarray
    #: 1kmあたりの費用の秒を`PER_KM_QUANTUM`の刻みの数にした値。
    cost_key: np.ndarray

    def tie_groups(self, ids: np.ndarray) -> list[list[int]]:
        """並べた候補（`ids[order]`）を、層と刻んだ費用がともに等しい連続の組に分ける。

        層を見るのは、非劣解群の末尾と劣解群の先頭が同じ費用を持つとき、両者を同点として
        混ぜると劣解が非劣解より先に試されうるため。
        """
        ranked = ids[self.order]
        group_key = np.stack([self.layer_key[self.order].astype(np.int64), self.cost_key[self.order]])
        return [
            group.tolist()
            for group in np.split(ranked, np.flatnonzero(np.any(np.diff(group_key, axis=1) != 0, axis=0)) + 1)
        ]


def rank_by_pareto_layers(
    ids: np.ndarray,
    distance_key: np.ndarray,
    cost: np.ndarray,
    length_m: np.ndarray,
    *,
    max_items: int,
    max_examined: int | None,
    tie_by_distance: bool,
    tuning: Tuning,
) -> _CandidateRanking:
    """候補（折返し点・経由Node）を「距離の鍵」「1kmあたりの費用の秒」（探索が最小にした費用`cost`（所要時間と代償の和）を、
    そこまでの道のり`length_m`で割ったもの。候補を並べる`candidate_order`と同じく時間も入れて比べる）の2指標で非優越ソートし、
    パレート層の順に並べる。

    費用だけで並べると、1kmあたりの「平均」であるために遠回りして難所を避けた候補が常に上位を占めるため、層の順を
    主キーにする。第1層だけでは2〜3件にしかならないので、`max_items`件が埋まるまで層を重ねる
    （`pareto_layer_index`）。層の中は刻んだ費用の昇順、`tie_by_distance`なら次に距離の鍵の
    昇順、最後に`ids`の昇順で決定的にする。打ち切りは**並べてから**行う——番号順で先に切ると、
    良い候補が後ろの番号に居るだけで検討から外れる。
    """
    per_km = seconds_per_km(cost, length_m)
    keyed = _per_km_key(per_km)
    layer = pareto_layer_index(
        distance_key, per_km,
        quantum_a=tuning.checked("search.pareto_distance_quantum_m", lambda v: v > 0, "0より大きい"), quantum_b=PER_KM_QUANTUM, max_items=max_items,
    )
    layer_key = np.where(layer >= 0, layer, np.iinfo(np.int32).max)
    keys = (ids, distance_key, keyed, layer_key) if tie_by_distance else (ids, keyed, layer_key)
    return _CandidateRanking(np.lexsort(keys)[:max_examined], layer_key, keyed)


def order_by_bearing_spread(
    remaining: Sequence[int],
    selected: list[int],
    bearing_by_node: Mapping[int, float],
    closeness_by_node: Mapping[int, float],
) -> list[int]:
    """同点グループの残り候補（Node index）を、採用済み候補との方位角距離の最小値が大きい順
    （同値はリング中心近さ`closeness`昇順、さらにNode index昇順で決定的）に並べて返す。
    採用済みが無ければリング中心近さ順。`select_diverse_by_overlap`の`prefer`として
    1件採用するたびに呼ばれるため、計算量はO(残り候補数×採用済み件数)を採用回数ぶん。
    """
    if not selected:
        return sorted(remaining, key=lambda node_index: (closeness_by_node[node_index], node_index))
    bearings = np.array([bearing_by_node[node_index] for node_index in remaining], dtype=float)
    placed = np.array([bearing_by_node[node_index] for node_index in selected], dtype=float)
    diffs = np.abs(bearings[:, None] - placed[None, :])
    diffs = np.minimum(diffs, 360.0 - diffs)
    min_dist = diffs.min(axis=1)
    closeness = np.array([closeness_by_node[node_index] for node_index in remaining], dtype=float)
    order = np.lexsort((np.asarray(remaining, dtype=np.int64), closeness, -min_dist))
    return [remaining[i] for i in order]


def turnaround_separation(
    nodes: Sequence[int], node_lat: np.ndarray, node_lon: np.ndarray, origin_lat: float, tuning: Tuning
) -> Callable[[int, list[int]], bool]:
    """`nodes`のどれかが、採用済みのどれとも最小の間隔（較正値`search.min_turnaround_separation_km`）以上離れているかを返す判定。

    緯度経度を起点基準の平面km座標へ1回だけ変換し（bboxの広さなら等距円筒近似で足りる）、
    平方距離をPythonのfloat演算で比べる——候補ごとにnumpyのhaversineを呼ぶと、1回あたりの
    呼び出し費用が候補数ぶん積み上がる。`node_lat`・`node_lon`は`nodes`と同じ並び。
    """
    min_separation_sq = tuning.value("search.min_turnaround_separation_km") ** 2
    node_y = dict(zip(nodes, (node_lat * KM_PER_DEGREE_LATITUDE).tolist()))
    node_x = dict(zip(nodes, (node_lon * km_per_degree_longitude(origin_lat)).tolist()))

    def far_enough(node_index: int, selected: list[int]) -> bool:
        x, y = node_x[node_index], node_y[node_index]
        for other in selected:
            dx = x - node_x[other]
            dy = y - node_y[other]
            if dx * dx + dy * dy < min_separation_sq:
                return False
        return True

    return far_enough


def median_detour_ratio(origin: LatLon, lat: np.ndarray, lon: np.ndarray, length_m: np.ndarray) -> float:
    """起点から各Node（`lat`・`lon`）への道なり距離`length_m`と直線距離の比の中央値。
    対象が無い・直線距離0のみならNaN。"""
    if len(lat) == 0:
        return float("nan")
    straight_km = haversine_distance_km_array(lat, lon, origin)
    with np.errstate(invalid="ignore", divide="ignore"):
        ratios = np.where(straight_km > 0, np.asarray(length_m, dtype=float) / 1000 / straight_km, np.nan)
    if np.all(np.isnan(ratios)):
        return float("nan")
    return float(np.nanmedian(ratios))


def straight_distances_m(node_lat: np.ndarray, node_lon: np.ndarray, target_node: int) -> np.ndarray:
    """全Node（`node_lat`/`node_lon`と同じ行順）からノード`target_node`への直線距離（m）を
    numpyで1回だけベクトル計算する。2点間探索のA*ヒューリスティック（`heuristic_seconds`が
    秒へ直す）の素材になる。
    """
    target = LatLonPoint(float(node_lat[target_node]), float(node_lon[target_node]))
    return haversine_distance_km_array(node_lat, node_lon, target) * 1000


def heuristic_seconds(straight_m: np.ndarray, cruise_speed_kmh: float, cost_scale: float, tuning: Tuning) -> np.ndarray:
    """Nodeごとの直線距離（m）を、費用の下界（秒）へ直す。`cost_scale`は区間の費用が所要時間に対して下がる最小の倍率
    （`domain/leg_costs.py: LegCostComposer.min_cost_scale`）。所要時間で探すときも同じ値で、下界のまま緩むだけ。

    実経路は直線より長く、実際の速度は走行モデルの速度の上限以下のため、直線距離÷速度の上限は真の
    所要時間を上回らない。区間の費用は所要時間に避け方の倍率を掛けて代償（0以上）を足したもので、所要時間の`cost_scale`倍を
    下回らないので、それを掛けた値は費用の下界になる＝A*のヒューリスティックとして使える（admissible）。曲がる所の費用も
    0以上なので、下界のまま。
    """
    return np.asarray(straight_m, dtype=float) / kmh_to_ms(top_speed_kmh(cruise_speed_kmh, tuning)) * cost_scale


def reverse_leg_assignment(leg_of_edge: list[int]) -> list[int]:
    """逆回り候補のレグ割当てを求める（先に走る側が往路配列）。

    レグは走行順に番号を振った時間帯別のコスト配列のため、Edge列の反転と同時にレグ番号自体も
    `max_leg - leg`へ振り直す必要がある（並びだけを反転させると、走り始めを帰着時刻の風、
    走り終わりを出発時刻の風で評価することになる）。
    """
    max_leg = max(leg_of_edge)
    return [max_leg - leg for leg in reversed(leg_of_edge)]


def leg_of_edge_by_half(weights: Sequence[float]) -> list[int]:
    """前向き木・後ろ向き木の境目を持たない経路の区間を、往路（0）と復路（1）へ割り当てる。

    区間より前の重み（走行秒か距離）の累積が全体の半分に届いていなければ往路、届いていれば復路
    ——レグが表す「走り始めの時刻帯／走り終わりの時刻帯」の近似が入れ替わる点として中間を採る。
    """
    half = sum(weights) / 2
    leg_of_edge, travelled = [], 0.0
    for weight in weights:
        leg_of_edge.append(0 if travelled < half else 1)
        travelled += weight
    return leg_of_edge


def leg_duration_hours(route_km: float, speed_kmh: float) -> float:
    """1本のレグの見込み所要時間（時間）。レグは経路の半分なので、全長の半分を巡航速度で走るとみなす。"""
    return cruise_hours(route_km / 2, speed_kmh)


@dataclass(frozen=True)
class EdgePassage:
    """経路の1区間を、探索と同じ規則でたどった時刻（`route_passages`）。"""

    # 探索がこの区間に使った時刻ビン。
    time_bin: int
    # 出発から、この区間に入るまでの秒（走行と、曲がる待ちを含む）。到達予想はこれから出す。
    elapsed_seconds: float
    # この区間を走る秒（探索と同じビンの値。有限でなければ巡航速度で走ったものとして数える）。
    seconds: float
    # この区間の費用（探索と同じビンの値。有限でなければ走る秒）。
    cost: float


def transition_values_along(values: np.ndarray, entries: Sequence[int | None]) -> list[float]:
    """経路に沿った遷移ごとの、遷移の値`values`（`domain/turn_structure.py: TurnExpandedStructure.turn_seconds`・
    `TurnExpandedStructure.turn_kickoffs`）。区間の数−1個で、
    遷移が無ければ0。"""
    return [0.0 if entry is None else float(values[entry]) for entry in entries]


def route_cost(passages: Sequence[EdgePassage], turn_search_seconds: Sequence[float], turn_kickoffs: Sequence[float],
               composer: LegCostComposer) -> float:
    """経路の費用（秒）: 探索と同じ費用の配列から読んだ区間の費用と、曲がる所の費用（`LegCostComposer.transition_costs`。
    `turn_search_seconds`は遷移ごとの探索の重み）の和。帰りの探索が来た道に置く罰（`retrace_penalized`）は探索の中だけの値
    なので含めない。"""
    turns = composer.transition_costs(np.asarray(turn_search_seconds, dtype=np.float64),
                                      np.asarray(turn_kickoffs, dtype=np.float64))
    return sum(passage.cost for passage in passages) + float(turns.sum())


def route_passages(
    legs: Sequence[LegCostArrays],
    turn_waits: Sequence[float],
    path: Sequence[int],
    leg_of_edge: Sequence[int],
) -> list[EdgePassage]:
    """経路を探索と同じ規則でたどり、区間ごとに時刻ビンと出発からの秒を決める。

    `path`は区間の番号（探索の行）、`turn_waits`はその遷移ごとの曲がる待ち（`transition_values_along`）。
    探索（`domain/routing.py`の前向きDijkstra・A*）はレグの中の経過時間でビンを選ぶ: レグの最初の区間は
    ビン0、次の区間は前の区間を抜けた時点（曲がる待ちを足す前）の経過時間のビン。区間ごとの秒は、探索の
    コストの下地になっている配列（`LegCostArrays.travel_bins_lazy`、走行モデル＋停止の待ち）を
    そのビンで読む——表示の時刻と探索の時刻を別々に計算すると、片方だけ直したときに静かに食い違う。
    出発からの秒は、レグをまたいで走行と曲がる待ち（`turn_waits`）を積む。
    """
    passages: list[EdgePassage] = []
    elapsed = 0.0
    leg_elapsed = 0.0
    # この区間へ入るときの曲がる待ち。ビンを選んだあとでレグの経過時間へ足す。
    entry_wait = 0.0
    previous_leg: int | None = None
    for i, (index, leg_index) in enumerate(zip(path, leg_of_edge)):
        leg = legs[leg_index]
        if leg_index != previous_leg:
            leg_elapsed = 0.0
            entry_wait = 0.0
            previous_leg = leg_index
        bin_count = leg.travel_bins_lazy.shape[0]
        time_bin = time_bin_of(leg_elapsed, leg.bin_seconds, bin_count)
        seconds = float(leg.travel_bins_lazy[time_bin, index])
        cost = float(leg.cost_bins_lazy[time_bin, index])
        passages.append(EdgePassage(time_bin=time_bin, elapsed_seconds=elapsed, seconds=seconds, cost=cost))
        leg_elapsed += entry_wait + seconds
        entry_wait = turn_waits[i] if i < len(turn_waits) else 0.0
        elapsed += seconds + entry_wait
    return passages


def best_first(ranked: list[int], best: int) -> list[int]:
    """代替経路の候補の並び`ranked`の先頭へ、最良路の経由Node`best`を置く（最良路は並べ方によらず1本目）。"""
    return [best, *(node for node in ranked if node != best)]


def prefers_reverse(forward_cost: float, reverse_cost: float) -> bool:
    """周回を逆回りで返すか。それぞれの向きの費用（`route_cost`。同じ道のりなので1kmあたりの費用で比べるのと同じ）が
    小さい向きを採る。同じなら順回り。"""
    return reverse_cost < forward_cost


#: `candidate_order`の並べ方を、利用者に言う文（代償を利用者には難所と呼ぶ）。並べ方を変えたら、ここも変える。
CANDIDATE_ORDER_WORDING = f"{COST_WORDING}が小さい順[周回は1kmあたりの和が小さい順]"


def candidate_order(candidate: EvaluatedRoute, *, loop: bool) -> float:
    """候補を返す並びの鍵。どの形も探索が最小にした費用（所要時間と代償の和）で比べ、先頭が最も良い候補という契約で配る。
    目的地は同じ所へ着くので費用の小さい順、周回（出発地へ戻る経路）は距離が目標の幅の中でばらつくので1kmあたりの費用の
    小さい順（`PER_KM_QUANTUM`の刻みで同点）。所要時間か長さの無い候補は、費用に時間が入らず比べられないので周回の末尾へ回す。"""
    if not loop:
        return candidate.cost_seconds
    if candidate.estimated_duration_seconds is None or not candidate.distance_km > 0:
        return float("inf")
    return float(_per_km_key(seconds_per_km(candidate.cost_seconds, candidate.distance_km * 1000.0)))


def quickest_route(drafts: list[EvaluatedRoute]) -> EvaluatedRoute | None:
    """最速の印を付ける1本。見積もりの所要時間がいちばん短い候補（同着は並びの先の方）。所要時間のある候補が2本に満たない
    なら、比べる相手が無いのでNone。"""
    timed = [(draft, draft.estimated_duration_seconds) for draft in drafts if draft.estimated_duration_seconds is not None]
    if len(timed) < 2:
        return None
    return min(timed, key=lambda pair: pair[1])[0]


def keep_routes_with_baseline(
    candidates: list[EvaluatedRoute], baseline: EvaluatedRoute | None, max_routes: int, *, loop: bool
) -> list[EvaluatedRoute]:
    """候補を`candidate_order`で並べて`max_routes`件へ切り、残った候補を返す。

    超えたぶんは並びの後ろから切るが、基準線は並びで最下位でも残す。ただし`max_routes`が1のときは
    残さない。基準線は**比べる相手があって初めて基準**であり、1本だけ返すなら比べる相手が無い。残すと返る
    唯一の候補が常に時間最短になり、軸の倍率が結果に一切現れない（利用者から見ると「設定が効かない」）。
    """
    ordered = sorted(candidates, key=lambda candidate: candidate_order(candidate, loop=loop))
    excess = len(ordered) - max_routes
    if excess > 0:
        keep_baseline = max_routes >= 2
        droppable = [i for i, c in enumerate(ordered) if not (keep_baseline and c is baseline)]
        dropped = set(droppable[-excess:])
        ordered = [c for i, c in enumerate(ordered) if i not in dropped]
    return ordered


def fits_loop_distance(loop_km: float, target_km: float, tolerance_km: float) -> bool:
    """周回の全長が目標±許容に入るか。入らない周回は候補にしない。"""
    band = LengthBand.from_km(target_km, tolerance_km)
    return band.lower_m <= loop_km * 1000.0 <= band.upper_m


def by_closeness_to_target(loops: list[TracedLoop], target_km: float) -> list[TracedLoop]:
    """周回を全長が目標距離に近い順に並べる。評価の前に並べておく——最終の並びは1kmあたりの費用で
    決まるが、同点の候補はこの順で並ぶ。"""
    return sorted(loops, key=lambda loop: abs(loop.distance_km - target_km))


def alternative_via_nodes(cost: np.ndarray, reachable: np.ndarray, tuning: Tuning) -> tuple[int, np.ndarray]:
    """目的地ルートの最良路の経由Node（合成コスト最小）と、代替経路の候補にする経由Node（最良路の費用の
    `search.alternative_max_cost_stretch`倍以内）。`reachable`が1つ以上あること。伸び率を長さで測ると、好む道・避ける道と
    代償で選んだ最良路に対して、同じ長さでも費用のずっと高い道が候補に残る（探索が最小にした量で測る）。"""
    best_index = int(np.argmin(np.where(reachable, cost, np.inf)))
    max_stretch = tuning.checked("search.alternative_max_cost_stretch", lambda v: v >= 1, "1以上")
    within_stretch = reachable & (cost <= float(cost[best_index]) * max_stretch)
    return best_index, np.flatnonzero(within_stretch)

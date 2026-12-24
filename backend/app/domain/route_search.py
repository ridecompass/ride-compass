"""ルート探索が候補を選ぶときの判断（全長の帯、途中の点の並べ方と間隔、費用の下界、候補の並べ方）。値は較正値（`domain/tuning.py`の
`search.*`）で、呼び手が束`Tuning`で渡す。"""

from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np

from app.domain.cycling_speed import top_speed_kmh
from app.domain.geo import (
    KM_PER_DEGREE_LATITUDE,
    LatLon,
    LatLonPoint,
    bearing_between,
    compass_degrees,
    km_per_degree_longitude,
)
from app.domain.leg_costs import LegCostArrays, LegCostComposer
from app.domain.lens_total import LENS_VALUE_DECIMALS
from app.domain.route import EvaluatedRoute, seconds_per_km
from app.domain.tuning import Tuning
from app.domain.wind import kmh_to_ms


def distance_tolerance_km(distance_km: float, tuning: Tuning) -> float:
    """全長の目標からの許容（km）。目標の距離に対する割合の較正値から決め、長い目標ほど広くする。"""
    return distance_km * tuning.value("search.distance_tolerance_ratio")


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

    def contains(self, length_m: np.ndarray | float) -> np.ndarray:
        """全長`length_m`（m。配列か1つの値）が帯に入るか。有限でない長さは入らない。"""
        length = np.asarray(length_m, dtype=float)
        with np.errstate(invalid="ignore"):
            return np.isfinite(length) & (length >= self.lower_m) & (length <= self.upper_m)


def two_relay_first_separation_km(distance_km: float, tuning: Tuning) -> float:
    """1つ目の途中の点どうしを空ける直線の間隔（目標×較正値の割合）。"""
    return distance_km * tuning.checked("search.two_relay_first_separation_ratio", lambda v: v > 0, "0より大きい")


def spaced_in_order(lat: np.ndarray, lon: np.ndarray, separation_km: float) -> np.ndarray:
    """並んだ点（`lat`・`lon`）を先頭から順に見て、先に採った点から直線で`separation_km`より近い点を飛ばした、採った点の位置。"""
    if len(lat) == 0:
        return np.zeros(0, dtype=np.int64)
    # 平面のkm座標へ1回だけ直し、間隔の幅の升目で近くの採った点だけと比べる（点の数×採った点の数にしない）。
    y = (lat * KM_PER_DEGREE_LATITUDE).tolist()
    x = (lon * km_per_degree_longitude(float(np.mean(lat)))).tolist()
    separation_sq = separation_km * separation_km
    cells: dict[tuple[int, int], list[tuple[float, float]]] = {}
    kept: list[int] = []
    for position, (px, py) in enumerate(zip(x, y)):
        cx, cy = int(px // separation_km), int(py // separation_km)
        if any(
            (px - ox) ** 2 + (py - oy) ** 2 < separation_sq
            for dx in (-1, 0, 1) for dy in (-1, 0, 1) for ox, oy in cells.get((cx + dx, cy + dy), ())
        ):
            continue
        cells.setdefault((cx, cy), []).append((px, py))
        kept.append(position)
    return np.asarray(kept, dtype=np.int64)


def alternative_cost_limit(lightest: float, tuning: Tuning) -> float:
    """長さの指定が無いときに、一番軽い道（費用`lightest`）の代わりに出してよい道の費用の上限。"""
    return lightest * tuning.checked("search.alternative_max_cost_stretch", lambda v: v >= 1, "1以上")


def order_by_cost_per_km(ids: np.ndarray, cost: np.ndarray, length_m: np.ndarray) -> np.ndarray:
    """候補`ids`（`cost`・`length_m`は同じ並び）を、1kmあたりの費用の昇順に並べる位置。`PER_KM_QUANTUM`の刻みで同点とみなし、
    同点は`ids`の昇順。"""
    return np.lexsort((np.asarray(ids), _per_km_key(seconds_per_km(cost, length_m))))


def loop_bearing(origin: LatLon, relay: LatLon, second_relay: LatLon | None) -> int:
    """周回の向き（出発地から見た方位、度）。途中の点が2つなら、2つの緯度経度の真ん中の方位にする。"""
    far = relay
    if second_relay is not None:
        far = LatLonPoint(
            (relay.latitude + second_relay.latitude) / 2, (relay.longitude + second_relay.longitude) / 2,
        )
    return compass_degrees(bearing_between(origin, far))


#: 1kmあたりの費用の秒の、区別する最小の差。並べ方は、この刻みで同点とみなす。刻みは応答に出す1kmあたりの秒の桁。
PER_KM_QUANTUM = 10.0 ** -LENS_VALUE_DECIMALS


def _per_km_key(per_km: np.ndarray) -> np.ndarray:
    """1kmあたりの秒を、`PER_KM_QUANTUM`の刻みの数にしたもの（同点の比べに使う）。"""
    return np.rint(np.asarray(per_km, dtype=float) / PER_KM_QUANTUM).astype(np.int64)


def heuristic_seconds_per_m(cruise_speed_kmh: float, cost_scale: float, tuning: Tuning) -> float:
    """直線距離1mあたりの、費用の下界（秒）。`cost_scale`は区間の費用が所要時間に対して下がる最小の倍率
    （`domain/leg_costs.py: LegCostComposer.min_cost_scale`）。所要時間で探すときも同じ値で、下界のまま緩むだけ。

    実経路は直線より長く、実際の速度は走行モデルの速度の上限以下のため、直線距離÷速度の上限は真の所要時間を上回らない。区間の費用は
    所要時間の`cost_scale`倍を下回らず、曲がる所の費用も0以上なので、それを掛けた値は費用の下界になる。
    """
    return cost_scale / kmh_to_ms(top_speed_kmh(cruise_speed_kmh, tuning))


def reverse_leg_assignment(leg_of_edge: list[int]) -> list[int]:
    """逆に回る経路のレグ割当てを求める（先に走る側が、離れるレグの配列）。

    レグは走行順に番号を振った時間帯別のコスト配列のため、Edge列の反転と同時にレグ番号自体も
    `max_leg - leg`へ振り直す必要がある（並びだけを反転させると、走り始めを帰着時刻の風、
    走り終わりを出発時刻の風で評価することになる）。
    """
    max_leg = max(leg_of_edge)
    return [max_leg - leg for leg in reversed(leg_of_edge)]


@dataclass(frozen=True)
class EdgePassage:
    """経路の1区間を、探索と同じ値でたどった時刻（`route_passages`）。"""

    # 出発から、この区間に入るまでの秒（走行と、曲がる待ちを含む）。到達予想はこれから出す。
    elapsed_seconds: float
    # この区間を走る秒。
    seconds: float
    # この区間の費用。
    cost: float


def transition_values_along(values: np.ndarray, entries: Sequence[int | None]) -> list[float]:
    """経路に沿った遷移ごとの、遷移の値`values`（`domain/turn_structure.py: TurnExpandedStructure.turn_seconds`・
    `TurnExpandedStructure.turn_kickoffs`）。区間の数−1個で、
    遷移が無ければ0。"""
    return [0.0 if entry is None else float(values[entry]) for entry in entries]


def route_cost(passages: Sequence[EdgePassage], turn_search_seconds: Sequence[float], turn_kickoffs: Sequence[float],
               composer: LegCostComposer) -> float:
    """経路の費用（秒）: 探索と同じ費用の配列から読んだ区間の費用と、曲がる所の費用（`LegCostComposer.transition_costs`。
    `turn_search_seconds`は遷移ごとの探索の重み）の和。"""
    turns = composer.transition_costs(np.asarray(turn_search_seconds, dtype=np.float64),
                                      np.asarray(turn_kickoffs, dtype=np.float64))
    return sum(passage.cost for passage in passages) + float(turns.sum())


def route_passages(
    legs: Sequence[LegCostArrays], turn_waits: Sequence[float], path: Sequence[int], leg_of_edge: Sequence[int],
) -> list[EdgePassage]:
    """経路の区間ごとの、出発からの秒・走る秒・費用。`path`は区間の番号（探索の行）、`turn_waits`はその遷移ごとの曲がる待ち
    （`transition_values_along`）。区間の値は、探索が読んだのと同じ配列（`LegCostArrays`）から読む。"""
    passages: list[EdgePassage] = []
    elapsed = 0.0
    for index, leg_index, wait in zip(path, leg_of_edge, [*turn_waits, 0.0], strict=True):
        leg = legs[leg_index]
        seconds = float(leg.travel_seconds_lazy[index])
        passages.append(EdgePassage(elapsed_seconds=elapsed, seconds=seconds, cost=float(leg.cost_lazy[index])))
        elapsed += seconds + wait
    return passages


#: `candidate_order`の並べ方を利用者に言う文（長さの指定がある生成と、無い生成）。`candidate_order`の比べ方を変えたら、この文も変える。
CANDIDATE_ORDER_WORDING = {
    "per_km": "所要時間に、負荷と、好む・避ける道、走りたい所、Uターンの分を足した値を、1kmあたりにして少ない順です。",
    "total": "所要時間に、負荷と、好む・避ける道、走りたい所、Uターンの分を足した値の少ない順です。",
}


def candidate_order(candidate: EvaluatedRoute, *, per_km: bool) -> float:
    """候補を返す並びの鍵。どの形も探索が最小にした費用（所要時間と代償の和）で比べ、先頭が最も良い候補という契約で配る。
    長さの指定があれば、長さが目標の幅の中でばらつくので1kmあたり（`per_km`。`PER_KM_QUANTUM`の刻みで同点）、無ければ合計で比べる。
    所要時間か長さの無い候補は、費用に時間が入らず比べられないので1kmあたりの並びの末尾へ回す。"""
    if not per_km:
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
    candidates: list[EvaluatedRoute], baseline: EvaluatedRoute | None, max_routes: int, *, per_km: bool
) -> list[EvaluatedRoute]:
    """候補を`candidate_order`で並べて`max_routes`件へ切り、残った候補を返す。

    超えたぶんは並びの後ろから切るが、基準線は並びで最下位でも残す。ただし`max_routes`が1のときは
    残さない。基準線は**比べる相手があって初めて基準**であり、1本だけ返すなら比べる相手が無い。残すと返る
    唯一の候補が常に時間最短になり、軸の倍率が結果に一切現れない（利用者から見ると「設定が効かない」）。
    """
    ordered = sorted(candidates, key=lambda candidate: candidate_order(candidate, per_km=per_km))
    excess = len(ordered) - max_routes
    if excess > 0:
        keep_baseline = max_routes >= 2
        droppable = [i for i, c in enumerate(ordered) if not (keep_baseline and c is baseline)]
        dropped = set(droppable[-excess:])
        ordered = [c for i, c in enumerate(ordered) if i not in dropped]
    return ordered

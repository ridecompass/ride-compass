"""ルート選びで共通に使う、許容の幅と、そこから決まる値。"""

import math
from dataclasses import dataclass

import numpy as np

from app.domain.tuning import DISTANCE_TOLERANCE_ID, FINISH_GAP_ID, LEAST_GAIN_ID, SAME_PLACE_ID, Tuning


#: 距離の指定がある時、2本のルートのどちらかが、これ以上の割合でもう1本と同じ道を走れば、同じルートとして束ねる。大半が同じ道、という決めごとで、測って選んだ値ではない。
SAME_ROUTE_SHARE = 0.5


def safety_margin(tuning: Tuning) -> float:
    """根拠の立てようがない許容の幅を、全部これ1つにそろえた割合（0.15なら15%）。"""
    return tuning.checked(DISTANCE_TOLERANCE_ID, lambda v: 0 < v < 1, "0より大きく1未満")


def finish_gap(tuning: Tuning) -> float:
    """それ以上軽くしなくてよい、一番軽いルートとの重さの差の割合。"""
    return tuning.checked(FINISH_GAP_ID, lambda v: v >= 0, "0以上")


def longest_detour_share(margin: float) -> float:
    """遠回りを見る長さの上限の、1周に対する割合。まん丸の周回で、弧の長さが両端を結ぶ直線の`1 + margin`倍になる弧。"""
    low, high = 0.0, math.pi
    for _ in range(60):
        half = (low + high) / 2
        # 弧の角度の半分`half`で、弧÷弦は`half / sin(half)`。
        low, high = (half, high) if half < (1 + margin) * math.sin(half) else (low, half)
    return low / math.pi


def directions(x: np.ndarray, y: np.ndarray, count: int) -> np.ndarray:
    """出発地から見た位置`(x, y)`の方位を、北から時計回りに`count`等分した番号。"""
    return (np.degrees(np.arctan2(x, y)) % 360 // (360 / count)).astype(np.int64) % count


def route_direction(x: np.ndarray, y: np.ndarray, count: int) -> int:
    """ルートの方角: 出発地（1つ目の点）から見た、ルート全体の重心の方位（`directions`の番号）。"""
    return int(directions(x.mean() - x[0], y.mean() - y[0], count))


def effective_m(left_m: np.ndarray | float, target_m: float) -> np.ndarray | float:
    """有効距離: 余計に走った分を引いた長さ`left_m`の、目標距離を超えた分を半分だけ数えたもの。"""
    return left_m - np.maximum(0.0, left_m - target_m) / 2


def reach_beyond(length: float, apart: float) -> float:
    """`apart`離れた2点を、`length`以下の長さで結ぶ道が、2点を囲む矩形の外へ届きうる長さ（2点を焦点にする楕円の、短いほうの半径）。"""
    return math.sqrt(max(length**2 - apart**2, 0.0)) / 2


@dataclass(frozen=True)
class RouteRules:
    """ルートを量る・除く・並べる時の決まり。"""

    margin: float
    #: 同じ道とみなす幅（m）。
    same_place_m: float
    #: 前に出したルートが軽くなったとみなす、重さの差の割合。
    least_gain: float

    @classmethod
    def of(cls, tuning: Tuning) -> "RouteRules":
        return cls(safety_margin(tuning), tuning.checked(SAME_PLACE_ID, lambda v: v > 0, "0より大きい"),
                   tuning.checked(LEAST_GAIN_ID, lambda v: 0 <= v < 1, "0以上1未満"))

    def lighter(self, unit: float, shown: float) -> bool:
        """単位コスト`unit`は、前に出したルートの`shown`より、軽くなったとみなすほど軽いか。"""
        return unit < shown * (1 - self.least_gain)

    @property
    def step_m(self) -> float:
        """ルートを点にして比べる間隔。"""
        return self.same_place_m / 2

    @property
    def away_m(self) -> float:
        """一度離れたとみなす、走った長さ。探す間に遠回りを見る所の間隔も、これより細かくしても同じ道の中しか見ないので、同じ長さにする。"""
        return self.same_place_m * 3

    def spacings_m(self, target_m: float) -> list[float]:
        """1区間を通る道への替え方（`route_changes.py: RouteChanges.through`）が、替える所の両端に置く間隔。替える一番長い長さから、
        半分ずつ`away_m`まで。"""
        spacing, wider = longest_detour_share(self.margin) * target_m, list[float]()
        while spacing > self.away_m:
            wider.append(spacing)
            spacing /= 2
        return [*wider, self.away_m]

    def aside_m(self, length_m: float) -> float:
        """長さ`length_m`のルートの道を1回替えて（`route_changes.py: RouteChanges.through`）、元の道から横へ離れうる一番遠い所。"""
        longest_m = longest_detour_share(self.margin) * length_m
        return reach_beyond((1 + self.margin) * longest_m, longest_m)

    def cell_m(self, target_m: float) -> float:
        """ふるい（`route_sieve.py`）のマスの一辺。マスの組から拾うのは1本だけなので、拾わなかった所へ後の1回の替え方で移れるよう、対角線を`aside_m`に
        そろえる。`aside_m`は道がまっすぐな時の最大なので、これより大きいと届かない所が残りうるという上限で、見落としが無い保証ではない。"""
        return self.aside_m(target_m) / math.sqrt(2)

    def longest_m(self, target_m: float) -> float:
        """目標距離`target_m`の、一番長いルートの長さ。"""
        return target_m * (1 + self.margin)

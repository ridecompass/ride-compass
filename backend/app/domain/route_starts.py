"""初めのルート。置いた点の間ごとに、方角ごとの折り返す所まで一番軽い道で行き、できるだけ行きと違う道で次の点へ向かう。"""

from collections.abc import Iterator, Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from itertools import islice

import numpy as np
from numba import njit

from app.domain.road_costs import RoadCosts
from app.domain.route_dots import RoadDots, metres_beside
from app.domain.route_rules import directions
from app.domain.shortcut_costs import Reach, ShortcutCosts


@dataclass(frozen=True)
class Gap:
    """置いた点の間1つ。前後の間は一番軽い道で結ぶ。"""

    before: np.ndarray
    after: np.ndarray
    there: Reach
    back: Reach
    #: 次の点へ着く区間か。
    arriving: np.ndarray
    #: 折り返す所ごとの、来た道をその場で戻るほうが軽いか。
    turning: np.ndarray
    #: 折り返す所ごとの、行って戻る一番軽い道の、ルート全体の重さと長さ。
    cost: np.ndarray
    metres: np.ndarray
    #: ルート全体のうち、この間のほかの長さと重さ。
    rest_m: float
    rest_cost: float
    way: np.ndarray

    def apart(self, table: ShortcutCosts, path: np.ndarray, first: int, must: Sequence[int]) -> np.ndarray:
        """`first`番からがこの間のルート`path`の、この間で必ず通る区間（`must`番。前から順）どうしと次の点を結ぶ道を、この間で戻る回数が一番少なくなるように結び直したもの。"""
        costs, end = table.costs, len(path) - len(self.after)
        inner = path[first:end]
        least = costs.returns(inner)
        if least == int(costs.edge_from[inner[0]] == costs.edge_to[inner[-1]]):
            return path
        whole, made, begin = float(costs.cost[0, path].sum()), inner[:1], 0
        for last in [*(at - first for at in must if at > first), len(inner) - 1]:
            piece, passed, goal, left = inner[begin + 1:last + 1], costs.nodes(made), self.arriving, self.back.cost
            begin, later = last, last < len(inner) - 1
            if later:
                goal, passed = np.zeros(len(goal), dtype=np.bool_), np.append(passed, costs.edge_to[inner[last]])
                goal[inner[last]] = True
            again = costs.returning(passed, goal, whole)
            # もう通った所へ戻らない道は、そのまま使う。
            if len(piece) and (again[piece].any() or costs.returns(piece)):
                if later:
                    left = table.reach(inner[[last]], np.zeros(1), np.zeros(1), np.inf, to_root=True).cost
                piece = costs.onward(int(made[-1]), goal, 0.0, again, left)
                if not len(piece):
                    return path
            made = np.concatenate([made, piece])
        return np.concatenate([path[:first], made, self.after]) if costs.returns(made) < least else path


class RouteStarts:
    def __init__(self, costs: RoadCosts, table: ShortcutCosts, dots: RoadDots, place: tuple[np.ndarray, np.ndarray], margin: float,
                 dead: np.ndarray, fixed: Mapping[int, np.ndarray]):
        """`costs`は着く時刻の値で、通れない所をつなぎ直すのに使う。`place`は区間ごとの真ん中の位置（平面のm）、`dead`は区間ごとの、
        通ると戻るしかない所（袋小路の奥）か。`fixed`は、置いた点の間の番号→その間を走る決まった道。決まった道の間では折り返さない。"""
        self._timed, self._costs, self._table, self._dots, self._place, self._margin = costs, table.costs, table, dots, place, margin
        self._dead, self._fixed = dead, fixed

    def lightest(self, stops: Sequence[int]) -> list[np.ndarray] | None:
        """置いた点を順に結ぶ一番軽い道の、間ごとの区間。同じ点が続く間は空。結べなければNone。"""
        legs = []
        for k, (first, second) in enumerate(zip(stops, stops[1:], strict=False)):
            if k in self._fixed:
                legs.append(self._fixed[k])
                continue
            if first == second:
                legs.append(np.zeros(0, dtype=np.int64))
                continue
            there = self._leaving(stops, k, np.inf)
            ends = self._arriving(stops, k)
            end = int(ends[np.argmin(there.cost[ends])])
            if not np.isfinite(there.cost[end]):
                return None
            legs.append(followed(there.nearer, end)[::-1])
        return legs

    def gaps(self, stops: Sequence[int], target_m: float | None, ways: int, pool: ThreadPoolExecutor) -> list[Gap]:
        """置いた点の間ごとの、行って戻る道。結べなければ空。"""
        legs = self.lightest(stops)
        wanted = [k for k in range(len(legs or [])) if k not in self._fixed]
        return [] if legs is None else list(pool.map(lambda k: self._gap(stops, legs, k, target_m, ways), wanted))

    def begun(self, gaps: Sequence[Gap], stops: Sequence[int], target_m: float, ways: int, pool: ThreadPoolExecutor) -> list[np.ndarray]:
        """間ごと・方角`ways`等分ごとに1か所ずつ折り返す、ルートの区間の列。`stops`は順に通る交差点（決まった道は、その道が通る交差点まで）。"""
        jobs = [(gap, edge) for gap in gaps for way in range(ways) if (edge := self._turn(gap, way, target_m)) is not None]
        if not jobs:
            return []
        # 行きと同じ道を走る分は、有効距離に数えない。見つけた中で一番軽い単位コストの分だけ、その道を重く見る。
        worth = min(float(gap.cost[edge] / gap.metres[edge]) for gap, edge in jobs)
        return [route for route in pool.map(lambda job: self._round(job[0], job[1], worth, stops), jobs) if route is not None]

    def others(self, stops: Sequence[int], count: int, pool: ThreadPoolExecutor) -> list[np.ndarray]:
        """目標距離の無い時の、置いた点の間ごとに、途中で1か所別の所を通る道の、ルートの区間の列。一番軽いルートから安全マージンの中の、互いに違う道を軽い順に
        `count`本まで。"""
        def passing(gap: Gap) -> list[np.ndarray]:
            left = np.isfinite(gap.cost) & ~self._dead
            if not left.any():
                return []
            left &= gap.cost <= gap.cost[left].min() * (1 + self._margin)
            out = ((edge, np.concatenate([gap.before, followed(gap.there.nearer, edge)[::-1]])) for edge in islice(self._apart(gap, left), count))
            return [gap.apart(self._table, np.concatenate([there, self._back(gap, edge), gap.after]), len(gap.before), [len(there) - 1]) for edge, there in out]

        return [path for some in pool.map(passing, self.gaps(stops, None, 1, pool)) for path in some]

    def _gap(self, stops: Sequence[int], legs: list[np.ndarray], k: int, target_m: float | None, ways: int) -> Gap:
        """`k`番目の間。目標距離が無ければ、その場で折り返す道は入れない。"""
        costs, longest = self._costs, np.inf if target_m is None else target_m * (1 + self._margin)
        rest = [leg for index, leg in enumerate(legs) if index != k and len(leg)]
        rest_m, rest_cost = sum((float(costs.length_m[leg].sum()) for leg in rest), 0.0), sum((float(costs.ride(leg).spent[-1]) for leg in rest), 0.0)
        there, arriving = self._leaving(stops, k, longest), self._arriving(stops, k)
        back = self._table.reach(arriving, np.zeros(len(arriving)), np.zeros(len(arriving)), longest, to_root=True)
        # 表には、その場で折り返すつながりが無い。
        opposite, passes = costs.reverse_edge, (costs.reverse_edge >= 0) & (target_m is not None)
        around = np.where(passes, costs.uturn_cost + costs.cost[0, opposite] + back.cost[opposite], np.inf)
        turning = around < back.cost
        onward_m = np.where(turning, costs.length_m[opposite] + back.metres[opposite], back.metres)
        x, y = self._place
        first, last = (np.array([place[costs.leaving(stop)].mean() for place in (x, y)]) for stop in (stops[k], stops[k + 1]))
        middle, goal = (first + last) / 2, np.zeros(len(costs.length_m), dtype=np.bool_)
        goal[arriving] = True
        return Gap(np.concatenate([np.zeros(0, dtype=np.int64), *legs[:k]]), np.concatenate([np.zeros(0, dtype=np.int64), *legs[k + 1:]]), there, back, goal, turning,
                   there.cost + np.minimum(around, back.cost) + rest_cost, there.metres + onward_m + rest_m, rest_m, rest_cost,
                   directions(x - middle[0], y - middle[1], ways))

    def _turn(self, gap: Gap, way: int, target_m: float) -> int | None:
        """方角`way`の、単位コストの一番軽い折り返す所。

        戻るしかない所は、ほかに無い時だけ選ぶ。帰りは別の道になって延びるので、行って戻る長さが目標距離までの所から選び、無い時だけ、それより長い所から選ぶ。"""
        fits = np.isfinite(gap.cost) & (gap.way == way) & (gap.metres >= target_m * (1 - self._margin)) & (gap.metres <= target_m * (1 + self._margin))
        for wanted in (~self._dead, gap.metres <= target_m):
            fits = fits & wanted if (fits & wanted).any() else fits
        among = np.flatnonzero(fits)
        return int(among[np.argmin(gap.cost[among] / gap.metres[among])]) if len(among) else None

    def _apart(self, gap: Gap, left: np.ndarray) -> Iterator[int]:
        """`left`の区間を、そこを通る一番軽い道の軽い順に。そこを通る道が、もう出した道とほとんど同じになる所は飛ばす。"""
        left = left.copy()
        while left.any():
            among = np.flatnonzero(left)
            edge = int(among[np.argmin(gap.cost[among])])
            yield edge
            chosen = np.concatenate([followed(gap.there.nearer, edge), self._back(gap, edge)])
            beside = metres_beside(chosen, self._dots.table, len(left))
            home = _carried(gap.back.order, gap.back.nearer, beside, False)
            left &= gap.rest_m + _carried(gap.there.order, gap.there.nearer, beside, True) + home < (1 - self._margin) * gap.metres
            left[edge] = False

    def _back(self, gap: Gap, edge: int) -> np.ndarray:
        """区間`edge`の終わりから次の点までの、一番軽い道。"""
        return followed(gap.back.nearer, int(self._costs.reverse_edge[edge])) if gap.turning[edge] else followed(gap.back.nearer, edge)[1:]

    def _round(self, gap: Gap, edge: int, worth: float, stops: Sequence[int]) -> np.ndarray | None:
        costs = self._costs
        out = self._timed.opened(np.concatenate([gap.before, followed(gap.there.nearer, edge)[::-1]]), [*stops, int(costs.edge_to[edge])])
        if out is None:
            return None
        # 前の間もつなぎ直すので、この間の始まりは、つなぎ直した後で数える。
        passed = len(costs.placed(gap.before, stops))
        first = int(costs.placed(out, stops)[passed - 1]) + 1 if passed else 0
        beside = metres_beside(out[first:], self._dots.table, len(costs.length_m))
        again = costs.returning(costs.nodes(out[first:]), gap.arriving, float(gap.cost[edge]))
        home = costs.onward(int(out[-1]), gap.arriving, 0.0, worth * beside + again, gap.back.cost)
        return self._timed.opened(gap.apart(self._table, np.concatenate([out, home, gap.after]), first, [len(out) - 1]), stops) if len(home) else None

    def _arriving(self, stops: Sequence[int], k: int) -> np.ndarray:
        """`k`番目の間の終わりへ着く区間。次の間が決まった道なら、その始めの区間へ曲がって入れるもの。"""
        arriving = self._costs.arriving(stops[k + 1])
        return arriving[np.isin(arriving, self._costs.into(int(self._fixed[k + 1][0])))] if k + 1 in self._fixed else arriving

    def _leaving(self, stops: Sequence[int], k: int, longest_m: float) -> Reach:
        """`k`番目の間の始まりから出る道。前の間が決まった道なら、その終わりの区間から曲がって入れる区間から出る。"""
        costs, roots = self._costs, self._costs.leaving(stops[k])
        if k - 1 in self._fixed:
            roots = roots[np.isin(roots, costs.out_of(int(self._fixed[k - 1][-1])))]
        return self._table.reach(roots, costs.cost[0, roots], costs.length_m[roots], longest_m, to_root=False)


def followed(nearer: np.ndarray, edge: int) -> np.ndarray:
    """区間`edge`から、根に1つ近い区間`nearer`を根までたどった区間。"""
    path = []
    while edge >= 0:
        path.append(edge)
        edge = int(nearer[edge])
    return np.array(path, dtype=np.int64)


@njit(cache=True, nogil=True)
def _carried(order, nearer, metres, itself):
    """根からその区間までの道の、`metres`の合計。`itself`でなければ、その区間の分を除く。"""
    total = np.zeros(len(nearer))
    for edge in order:
        if nearer[edge] >= 0:
            total[edge] = total[nearer[edge]] + (0.0 if itself else metres[nearer[edge]])
        if itself:
            total[edge] += metres[edge]
    return total

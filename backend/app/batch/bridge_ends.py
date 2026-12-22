"""橋の端の標高を、道に沿って段差の終わりから決める（`derive_elevation.py`が橋の端の頂点に当てる計算）。

配信元のDEMは橋を取り除いた地面の高さなので、橋の端では川岸や谷へ落ちる段差の途中の値を返す。5mの格子はその段差を格子の幅に
引き伸ばすので、端に続く平らな道に急坂が出る。取り除いた地面は道より低い側にしか外れないので、端は上げるだけにする。

**段差の終わりは、その道自身の少し先の勾配と比べて決める**。端から外へ順に見て、段差の影響が届かない所（`STEP_REACH_M`から
`PROFILE_REACH_M`まで）の一番急な登りより急でなくなる最初の所を終わりとし、そこから端までは外側の道の勾配で延ばす。先も同じ急さで
登る道の坂は段差に数えないので、本当の坂は残る。次の構造物が近くて少し先を読めない道は、登りが止まる所を終わりとし、止まらなければ
本当の坂と区別できないので決めない。
"""

import math
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass

import numpy as np
from numpy.typing import NDArray

#: 段差の影響が届く道のりと、道の勾配を読む道のり（m）。DEM5A の格子（5m）の2つ分より外では、段差のある端と1mの格子（DEM1A）の
#: 高さの差が、端から離れた道と同じ大きさまで下がる（docs/modules/backend/elevation.md「橋・高架・トンネル」）。
STEP_REACH_M = 10
PROFILE_REACH_M = 30
#: 勾配を測る長さ（m）。DEM5A の格子の幅で、これより短いと1つの画素の中の補間の勾配を読む。
WINDOW_M = 5
#: 道がまっすぐ続くとみなす、進む向きの差の上限の余弦（45度）。
_STRAIGHT_COS = math.cos(math.radians(45))


@dataclass(frozen=True, slots=True)
class GroundRoad:
    """頂点に接する地面の区間を、その頂点から見たもの。"""

    edge: tuple[int, int]
    from_start: bool
    node: int
    far: int
    length_m: float
    #: 頂点から等しい間隔の点の標高。先頭は頂点で、値の無い点の手前で切る。
    spacing_m: float
    elevation_m: NDArray[np.float64]
    #: 頂点を出る向きと、向こうの端に着く向き（北からの角度、ラジアン）。
    leaving_rad: float
    arriving_rad: float
    #: 同じ道のりの、揺れを間引いた断面の一番急な勾配（向きを問わない大きさ）。
    steepest: float
    #: 橋から道なりに続く道としてたどるか（階段はたどらない）。
    follow: bool

    def at(self, along_m: float) -> float:
        return float(np.interp(along_m, self.spacing_m * np.arange(len(self.elevation_m)), self.elevation_m))


@dataclass(frozen=True, slots=True)
class StepEnd:
    """段差の終わりの、端からの道のり・標高・外側の道の勾配（外へ登れば正）。"""

    along_m: float
    elevation_m: float
    grade: float

    def at(self, along_m: float) -> float:
        return self.elevation_m - self.grade * (self.along_m - along_m)


@dataclass(frozen=True, slots=True)
class Span:
    """端から構造物だけをたどって着く外側の頂点。標高は、DEM の値と、ほかの手順が置き換えたあとの値。"""

    far: int
    length_m: float
    observed_m: float
    elevation_m: float


#: 端を直した区間の引き直し: 端から直線にする道のりと、その先の標高。鍵は区間と、始まりの側か。
Ramps = dict[tuple[tuple[int, int], bool], tuple[float, float]]


def step_end(along_m: NDArray[np.float64], elevation_m: NDArray[np.float64], *, to_structure: bool = False) -> StepEnd | None:
    """端（先頭の点）から外へ読んだ断面の、段差の終わり。端が段差の下に無い・決められないなら None。

    `to_structure`は断面が次の構造物で終わるか。そこにも段差がありうるので、その手前`STEP_REACH_M`は道の勾配に数えない。"""
    z = np.interp(np.arange(int(min(along_m[-1], PROFILE_REACH_M)) + 1), along_m, elevation_m)
    reach = min(int(along_m[-1]) - STEP_REACH_M, PROFILE_REACH_M) if to_structure else len(z) - 1
    if reach >= STEP_REACH_M + WINDOW_M:
        z = z[:reach + 1]
        rise = z[WINDOW_M:] - z[:-WINDOW_M]
        end = int(np.argmax(rise <= max(rise[STEP_REACH_M:].max(), 0.0) + 1e-9))
        beyond = min(end + STEP_REACH_M, reach)
        grade = float(z[beyond] - z[end]) / (beyond - end)
    else:
        level = np.flatnonzero(np.diff(z) <= 0)
        if not len(level):
            return None
        end, grade = int(level[0]), 0.0
    found = StepEnd(end, float(z[end]), grade)
    return found if found.at(0) > z[0] else None


def _straightest(roads: Iterable[GroundRoad], heading_rad: float) -> tuple[float, GroundRoad] | None:
    """`heading_rad`の向きに一番まっすぐ続く道と、その向きの差の余弦。"""
    return max(((math.cos(r.leaving_rad - heading_rad), r) for r in roads if r.follow), key=lambda c: (c[0], c[1].edge), default=None)


@dataclass(frozen=True)
class BridgeEnds:
    """橋の端のまわりの道路網。"""

    #: 頂点に接する地面の区間（橋の端と、そこから道なりにたどる先の頂点）。
    roads: Mapping[int, list[GroundRoad]]
    #: 橋の端ごとの、橋を渡って端に着く向き（橋の区間ごと）。
    arriving_rad: Mapping[int, list[float]]
    spans: Callable[[int], list[Span]]
    #: 構造物に接する頂点。道なりにたどるのはここまで。
    structure_nodes: frozenset[int]
    #: ほかの手順が既に置き換えた頂点の標高と、引き直しを決めない区間を頂点から引き直す道のり。
    replaced: Mapping[int, float]
    ramp_m: float
    #: 標高の揺れとみなす高さ（m）。端が段差の終わりよりこれを越えて低くなければ直さない。
    tolerance_m: float

    def _path(self, first: GroundRoad) -> list[tuple[float, GroundRoad]]:
        """`first`から道なりにまっすぐ続く区間と、その始まりまでの道のり。"""
        path, start, road = [(0.0, first)], first.length_m, first
        while start < PROFILE_REACH_M and road.far not in self.structure_nodes:
            seen = {r.edge for _, r in path}
            ahead = _straightest((r for r in self.roads.get(road.far, []) if r.edge not in seen), road.arriving_rad)
            if ahead is None or ahead[0] <= _STRAIGHT_COS:
                break
            road = ahead[1]
            path.append((start, road))
            start += road.length_m
        return path

    def _step_end(self, path: list[tuple[float, GroundRoad]]) -> StepEnd | None:
        along, elevation = [], []
        for start, road in path:
            along.append(start + road.spacing_m * np.arange(len(road.elevation_m)))
            elevation.append(road.elevation_m)
            if along[-1][-1] < start + road.length_m - 1e-6:
                break
        return step_end(np.concatenate(along), np.concatenate(elevation), to_structure=path[-1][1].far in self.structure_nodes)

    def _ramp(self, road: GroundRoad) -> tuple[float, float] | None:
        """直した頂点から出る、段差の終わりを決めた道でない区間の引き直し。その区間に段差が無ければ None。"""
        if not (found := self._step_end(self._path(road))):
            return None
        reach = min(found.along_m, road.length_m)
        return reach, road.at(reach)

    def raise_ends(self) -> tuple[dict[int, float], Ramps, int]:
        """上げる頂点の標高・引き直し・取り消した端の数。

        端を上げると、端と、段差の終わりまでの途中の頂点に接する道と橋の勾配が変わる。そのどれかが、直す前のそれらの一番急な勾配より
        急になる端は取り消す（GraphHopper の`BridgeTunnelTowerCorrection`の守りと同じ）。取り消しが出なくなるまで繰り返す。"""
        ends: dict[int, tuple[StepEnd, list[tuple[float, GroundRoad]]]] = {}
        for node, headings in self.arriving_rad.items():
            ahead = [chosen for heading in headings if (chosen := _straightest(self.roads.get(node, []), heading))]
            if ahead:
                path = self._path(max(ahead, key=lambda c: (c[0], c[1].edge))[1])
                found = self._step_end(path)
                if found and found.at(0) - path[0][1].elevation_m[0] > self.tolerance_m:
                    ends[node] = found, path
        considered = len(ends)
        side: dict[tuple[tuple[int, int], bool], tuple[float, float] | None] = {}
        while True:
            raised: dict[int, float] = {}
            ramps: Ramps = {}
            touched: dict[int, list[int]] = {}
            for node, (end, path) in ends.items():
                touched[node] = []
                for start, road in path:
                    if start >= end.along_m:
                        break
                    if (value := end.at(start)) <= road.elevation_m[0]:
                        continue
                    touched[node].append(road.node)
                    reach = min(end.along_m - start, road.length_m)
                    ramp = reach, end.at(start + reach)
                    if value > raised.get(road.node, -math.inf):
                        raised[road.node] = value
                        ramps[road.edge, road.from_start] = ramp
                    else:
                        ramps.setdefault((road.edge, road.from_start), ramp)
            for node in raised:
                for road in self.roads[node]:
                    key = road.edge, road.from_start
                    if key in ramps:
                        continue
                    if key not in side:
                        side[key] = self._ramp(road)
                    if ramp_beside := side[key]:
                        ramps[key] = ramp_beside
            steeper = [node for node, nodes in touched.items() if self._steepens(nodes, raised, ramps)]
            if not steeper:
                return raised, ramps, considered - len(ends)
            for node in steeper:
                del ends[node]

    def _steepens(self, nodes: list[int], raised: Mapping[int, float], ramps: Ramps) -> bool:
        before = after = 0.0
        for node in nodes:
            new, observed = raised[node], float(self.roads[node][0].elevation_m[0])
            for span in self.spans(node) if node in self.structure_nodes else ():
                before = max(before, abs(span.observed_m - observed) / span.length_m)
                after = max(after, abs(raised.get(span.far, span.elevation_m) - new) / span.length_m)
            for road in self.roads[node]:
                before = max(before, road.steepest)
                whole = min(self.ramp_m, road.length_m)
                reach, top = ramps.get((road.edge, road.from_start), (whole, road.at(whole)))
                far_new = raised.get(road.far, self.replaced.get(road.far))
                far_reach = ramps.get((road.edge, not road.from_start), (self.ramp_m, 0.0))[0]
                after = max(after, abs(far_new - new) / road.length_m if far_new is not None and road.length_m <= reach + far_reach
                            else abs(top - new) / reach)
        return after > before + 1e-9

"""線（交通規制の線等）を、局所の道路網の区間の並びへ写す（隠れマルコフモデルの map matching）。

線を一定の間隔の観測の点に細かくし、点ごとに探す半径の中の区間を近い順に候補にする。候補の点数は、点と区間の距離の
正規分布（放射）と、隣の点の候補へ道路網の上を辿る道のりと点どうしの直線の距離の差の指数分布（遷移）で決め、Viterbi で
一番よい並びを選ぶ。区間は両向きに辿れるとして扱う（向きを持たない規制を写すため）。

道路網の外の道（`LocalNetwork`の`others`。形だけを持ち、つながりは持たない）が、観測の点に一番近い道なら、その点は候補を
持たないとして写さない——線がその道の上に描かれていても、照合は近くの道路網の道へ回り込ませて写してしまう。

候補の無い点は飛ばす。隣の点のどの候補へも辿れない所では並びを切り、そこから先を別の並びとして写す（線の一部が道路網に
無い道に沿うときも、前後を写す）。

座標は、局所の平面の m（経度・緯度を、局所の中心の周りで東西・南北の m へ直したもの）で受け取る。
"""

import heapq
import math
from collections.abc import Hashable, Sequence
from dataclasses import dataclass

import numpy as np
import shapely

#: 観測の点1つあたりの候補の数の上限。遠い候補は放射の点数がほぼ0で、並びを選ぶ計算だけを増やす。
MAX_CANDIDATES = 5
#: 隣の点の候補へ辿る道のりを探す上限の、点どうしの直線の距離に対する倍率と足し分（m）。これより遠回りの候補は
#: 遷移の点数がほぼ0なので探さない。
_DETOUR_RATIO, _DETOUR_EXTRA_M = 3.0, 100.0


@dataclass(frozen=True)
class MatchParams:
    """照合の較正値。"""

    #: 観測の点から候補を探す半径（m）。
    radius_m: float
    #: 線を細かくする観測の点の間隔（m）。
    step_m: float
    #: 放射の点数の、距離の正規分布の標準偏差（m）。
    sigma_m: float
    #: 遷移の点数の、道のりと直線の距離の差の指数分布の尺度（m）。
    beta_m: float


@dataclass(frozen=True)
class Segment:
    """局所の道路網の区間1本。`a`・`b`は形の始点・終点の頂点。"""

    key: Hashable
    xy: Sequence[tuple[float, float]]
    a: int
    b: int


@dataclass(frozen=True)
class Match:
    """線1本を写した結果。"""

    #: 区間 → 線が掛かる長さ（m）。区間の途中で始まる・終わる所は、掛かる部分だけを数える。
    covered_m: dict[Hashable, float]
    #: 選んだ候補と観測の点の距離の最大（m）。候補のある点が無ければ None。
    deviation_m: float | None


def _densify(xy: Sequence[tuple[float, float]], step_m: float) -> np.ndarray:
    points = [xy[0]]
    for (x0, y0), (x1, y1) in zip(xy, xy[1:]):
        n = max(1, int(math.hypot(x1 - x0, y1 - y0) // step_m))
        points += [(x0 + (x1 - x0) * k / n, y0 + (y1 - y0) * k / n) for k in range(1, n + 1)]
    return np.asarray(points, dtype=float)


#: 候補1つ（区間の番号, 形の上の位置 m, 観測の点との距離 m）。
_Candidate = tuple[int, float, float]


class LocalNetwork:
    """局所の道路網（区間と、その端点のグラフ）と、道路網の外の道の形（`others`。局所の平面の m の頂点の並び）。1つの局所の
    中で、何本の線を写してもよい。"""

    def __init__(self, segments: Sequence[Segment], others: Sequence[Sequence[tuple[float, float]]] = ()):
        self.segments = list(segments)
        self.others = np.array([shapely.LineString(xy) for xy in others], dtype=object)
        self.others_tree = shapely.STRtree(self.others)
        self.lines = np.array([shapely.LineString(s.xy) for s in self.segments], dtype=object)
        self.lengths = shapely.length(self.lines)
        self.tree = shapely.STRtree(self.lines)
        self.adjacency: dict[int, list[tuple[int, float, int]]] = {}
        for index, segment in enumerate(self.segments):
            length = float(self.lengths[index])
            self.adjacency.setdefault(segment.a, []).append((segment.b, length, index))
            self.adjacency.setdefault(segment.b, []).append((segment.a, length, index))
        self._reached: dict[tuple[int, float], dict[int, float]] = {}

    def _candidates(self, points: np.ndarray, radius_m: float) -> list[list[_Candidate]]:
        found: list[list[_Candidate]] = [[] for _ in range(len(points))]
        if not self.segments:
            return found
        geoms = np.asarray(shapely.points(points), dtype=object)
        point_index, line_index = self.tree.query(geoms, predicate="dwithin", distance=radius_m)
        distances = np.asarray(shapely.distance(geoms[point_index], self.lines[line_index]))
        positions = np.asarray(shapely.line_locate_point(self.lines[line_index], geoms[point_index]))
        for p, i, d, pos in zip(point_index.tolist(), line_index.tolist(), distances.tolist(), positions.tolist()):
            found[p].append((i, pos, d))
        nearest_other = np.full(len(points), math.inf)
        if len(self.others):
            other_point, other_index = self.others_tree.query(geoms, predicate="dwithin", distance=radius_m)
            np.minimum.at(nearest_other, other_point, shapely.distance(geoms[other_point], self.others[other_index]))
        layers = [sorted(layer, key=lambda c: c[2])[:MAX_CANDIDATES] for layer in found]
        return [layer if layer and layer[0][2] <= nearest_other[p] else [] for p, layer in enumerate(layers)]

    def _distances(self, source: int, limit: float) -> dict[int, float]:
        """頂点`source`から、道のり`limit`までに届く頂点への道のり。"""
        key = (source, limit)
        if key in self._reached:
            return self._reached[key]
        dist = {source: 0.0}
        heap = [(0.0, source)]
        while heap:
            d, node = heapq.heappop(heap)
            if d > dist[node]:
                continue
            for other, length, _ in self.adjacency.get(node, ()):
                nd = d + length
                if nd <= limit and nd < dist.get(other, math.inf):
                    dist[other] = nd
                    heapq.heappush(heap, (nd, other))
        self._reached[key] = dist
        return dist

    def _route(self, a: _Candidate, b: _Candidate, limit: float) -> tuple[float, int | None, int | None]:
        """候補`a`から`b`へ道路網の上を辿る道のりと、`a`の区間を出た頂点・`b`の区間へ入った頂点（同じ区間の中なら None）。"""
        (ia, pa, _), (ib, pb, _) = a, b
        if ia == ib:
            return abs(pb - pa), None, None
        sa, sb = self.segments[ia], self.segments[ib]
        best: tuple[float, int | None, int | None] = (math.inf, None, None)
        for node_a, off_a in ((sa.a, pa), (sa.b, float(self.lengths[ia]) - pa)):
            dist = self._distances(node_a, limit)
            for node_b, off_b in ((sb.a, pb), (sb.b, float(self.lengths[ib]) - pb)):
                total = off_a + dist.get(node_b, math.inf) + off_b
                if total < best[0]:
                    best = (total, node_a, node_b)
        return best

    def _path(self, start: int, end: int, limit: float) -> list[int]:
        """頂点`start`から`end`への一番短い道筋の区間の番号の並び。"""
        dist, prev = {start: 0.0}, {}
        heap = [(0.0, start)]
        while heap:
            d, node = heapq.heappop(heap)
            if node == end:
                break
            if d > dist[node]:
                continue
            for other, length, index in self.adjacency.get(node, ()):
                nd = d + length
                if nd <= limit and nd < dist.get(other, math.inf):
                    dist[other], prev[other] = nd, (node, index)
                    heapq.heappush(heap, (nd, other))
        path, node = [], end
        while node != start:
            node, index = prev[node]
            path.append(index)
        return path

    def match(self, xy: Sequence[tuple[float, float]], params: MatchParams) -> Match:
        """線`xy`（局所の平面の m の頂点の並び）を写す。"""
        points = _densify(xy, params.step_m)
        layers = self._candidates(points, params.radius_m)
        kept = [i for i, layer in enumerate(layers) if layer]
        covered: dict[int, tuple[float, float]] = {}
        deviation: float | None = None
        piece: list[int] = []
        scores: list[list[float]] = []
        back: list[list[tuple[int, int | None, int | None]]] = []

        def emission(d: float) -> float:
            return -0.5 * (d / params.sigma_m) ** 2

        def close() -> None:
            nonlocal deviation
            if not piece:
                return
            j = int(np.argmax(scores[-1]))
            chosen = [j]
            links: list[tuple[int | None, int | None]] = []
            for row in reversed(back):
                j, exit_node, entry_node = row[chosen[-1]]
                links.append((exit_node, entry_node))
                chosen.append(j)
            chosen.reverse()
            links.reverse()
            picks = [layers[point][j] for point, j in zip(piece, chosen)]
            deviation = max(deviation or 0.0, max(c[2] for c in picks))
            for k, (index, pos, _) in enumerate(picks):
                segment = self.segments[index]
                ends = [pos]
                for node in (links[k - 1][1] if k > 0 else None, links[k][0] if k < len(links) else None):
                    if node is not None:
                        ends.append(0.0 if node == segment.a else float(self.lengths[index]))
                _cover(covered, index, min(ends), max(ends))
            for k, (exit_node, entry_node) in enumerate(links):
                if exit_node is None or entry_node is None or exit_node == entry_node:
                    continue
                straight = float(np.hypot(*(points[piece[k + 1]] - points[piece[k]])))
                for index in self._path(exit_node, entry_node, straight * _DETOUR_RATIO + _DETOUR_EXTRA_M):
                    _cover(covered, index, 0.0, float(self.lengths[index]))

        for point in kept:
            layer = layers[point]
            if not piece:
                piece, scores, back = [point], [[emission(c[2]) for c in layer]], []
                continue
            previous = layers[piece[-1]]
            straight = float(np.hypot(*(points[point] - points[piece[-1]])))
            limit = straight * _DETOUR_RATIO + _DETOUR_EXTRA_M
            row_scores, row_back = [], []
            for candidate in layer:
                best: tuple[float, int, int | None, int | None] = (-math.inf, -1, None, None)
                for j, before in enumerate(previous):
                    if scores[-1][j] == -math.inf:
                        continue
                    length, exit_node, entry_node = self._route(before, candidate, limit)
                    if length == math.inf:
                        continue
                    score = scores[-1][j] - abs(length - straight) / params.beta_m
                    if score > best[0]:
                        best = (score, j, exit_node, entry_node)
                row_scores.append(best[0] + emission(candidate[2]) if best[1] >= 0 else -math.inf)
                row_back.append(best[1:])
            if all(s == -math.inf for s in row_scores):
                close()
                piece, scores, back = [point], [[emission(c[2]) for c in layer]], []
                continue
            piece.append(point)
            scores.append(row_scores)
            back.append(row_back)
        close()
        return Match({self.segments[i].key: hi - lo for i, (lo, hi) in covered.items()}, deviation)


def _cover(covered: dict[int, tuple[float, float]], index: int, lo: float, hi: float) -> None:
    """区間`index`の掛かる範囲を、形の上の位置`lo`〜`hi`まで広げる。"""
    if index in covered:
        old_lo, old_hi = covered[index]
        lo, hi = min(lo, old_lo), max(hi, old_hi)
    covered[index] = (lo, hi)

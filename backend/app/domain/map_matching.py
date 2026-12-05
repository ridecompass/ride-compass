"""線（交通規制の線等）を、局所の道路網の区間の並びへ写す（隠れマルコフモデルの map matching）。

線を一定の間隔の観測の点に細かくし、点ごとに探す半径の中の区間を近い順に候補にする。候補の点数は、点と区間の距離の
正規分布（放射）と、隣の点の候補へ道路網の上を辿る道のりと点どうしの直線の距離の差の指数分布（遷移）で決め、Viterbi で
一番よい並びを選ぶ。向きを持たない線（通行止め等）は、区間を両向きに辿れるとして写す。向きを持つ線（一方通行）は、点の並びの
向きに辿り、区間は走れる向き（`Segment.forward`・`Segment.backward`）にだけ辿れるとして写す——上下線の片側のように片向きにしか
走れない区間へは、その向きに沿う線だけが写り、反対向きの車線へは写らない。

道路網の外の道（`LocalNetwork`の`others`。形だけを持ち、つながりは持たない）が、観測の点に一番近い道なら、その点は候補を
持たないとして写さない——線がその道の上に描かれていても、照合は近くの道路網の道へ回り込ませて写してしまう。

隣の点の候補どうしを結ぶ道筋（候補から道筋の端の頂点までの区間の部分も）は、線から探す半径の帯の中に収まる区間・部分だけ
当てる——線が道路網の道から離れて描かれていたり
2本の道の間に描かれていたりすると、候補が2本を行き来し、結ぶ道筋が街区を回って線から離れた道を通る。

候補の無い点は飛ばす。隣の点のどの候補へも辿れない所では並びを切り、そこから先を別の並びとして写す（線の一部が道路網に
無い道に沿うときも、前後を写す）。

線の配布が段（高架・地上・地下）を持たないとき、線は真上・真下に重なる別の段の道の両方へ写りうる。写した区間に、橋・トンネルの
区間と地面の区間が、区間どうしでつながらない別の塊の別の道として探す半径の中を並走していれば（`stacked_apart`）、どちらの段の線か
決められない。

座標は、局所の平面の m（経度・緯度を、局所の中心の周りで東西・南北の m へ直したもの）で受け取る。
"""

import heapq
import math
from collections.abc import Hashable, Mapping, Sequence
from dataclasses import dataclass

import numpy as np
import shapely
from shapely.ops import substring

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
    """局所の道路網の区間1本。`a`・`b`は形の始点・終点の頂点。`forward`・`backward`は、形の向き（`a`→`b`）・逆向きに走れるか
    （向きを持つ線を写すときだけ読む）。"""

    key: Hashable
    xy: Sequence[tuple[float, float]]
    a: int
    b: int
    forward: bool = True
    backward: bool = True


@dataclass(frozen=True)
class Match:
    """線1本を写した結果。"""

    #: (区間, 線が区間を辿った向き) → 線が掛かる長さ（m）。向きは、形の向きに辿れば真・逆なら偽で、向きを持たない線は None。
    #: 区間の途中で始まる・終わる所は、掛かる部分だけを数える。
    covered_m: dict[tuple[Hashable, bool | None], float]
    #: 選んだ候補と観測の点の距離の最大（m）。候補のある点が無ければ None。
    deviation_m: float | None


def _densify(xy: Sequence[tuple[float, float]], step_m: float) -> np.ndarray:
    points = [xy[0]]
    for (x0, y0), (x1, y1) in zip(xy, xy[1:]):
        n = max(1, int(math.hypot(x1 - x0, y1 - y0) // step_m))
        points += [(x0 + (x1 - x0) * k / n, y0 + (y1 - y0) * k / n) for k in range(1, n + 1)]
    return np.asarray(points, dtype=float)


#: 候補1つ（区間の番号, 形の上の位置 m, 観測の点との距離 m, 辿る向き）。向きは、形の向きに辿るなら1・逆なら-1・向きを持たない
#: 線なら0。
_Candidate = tuple[int, float, float, int]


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
        #: 頂点 → (隣の頂点, 区間の長さ, 区間の番号, 辿る向き（形の向きなら1・逆なら-1）, その向きに走れるか)。
        self.adjacency: dict[int, list[tuple[int, float, int, int, bool]]] = {}
        for index, segment in enumerate(self.segments):
            length = float(self.lengths[index])
            self.adjacency.setdefault(segment.a, []).append((segment.b, length, index, 1, segment.forward))
            self.adjacency.setdefault(segment.b, []).append((segment.a, length, index, -1, segment.backward))
        self._reached: dict[tuple[int, float, bool], dict[int, float]] = {}

    def _steps(self, node: int, directed: bool) -> list[tuple[int, float, int, int, bool]]:
        """頂点`node`から辿れる区間。向きを持つ線では、走れる向きだけ。"""
        steps = self.adjacency.get(node, [])
        return [step for step in steps if step[4]] if directed else steps

    def _candidates(self, points: np.ndarray, radius_m: float, directed: bool) -> list[list[_Candidate]]:
        found: list[list[tuple[int, float, float]]] = [[] for _ in range(len(points))]
        if not self.segments:
            return [[] for _ in found]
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
        return [[(i, pos, d, way) for i, pos, d in layer for way in self._ways(i, directed)]
                if layer and layer[0][2] <= nearest_other[p] else [] for p, layer in enumerate(layers)]

    def _ways(self, index: int, directed: bool) -> tuple[int, ...]:
        """区間`index`を辿る向きの候補。"""
        if not directed:
            return (0,)
        segment = self.segments[index]
        return (*((1,) if segment.forward else ()), *((-1,) if segment.backward else ()))

    def _distances(self, source: int, limit: float, directed: bool) -> dict[int, float]:
        """頂点`source`から、道のり`limit`までに届く頂点への道のり。"""
        key = (source, limit, directed)
        if key in self._reached:
            return self._reached[key]
        dist = {source: 0.0}
        heap = [(0.0, source)]
        while heap:
            d, node = heapq.heappop(heap)
            if d > dist[node]:
                continue
            for other, length, _, _, _ in self._steps(node, directed):
                nd = d + length
                if nd <= limit and nd < dist.get(other, math.inf):
                    dist[other] = nd
                    heapq.heappush(heap, (nd, other))
        self._reached[key] = dist
        return dist

    def _exits(self, candidate: _Candidate) -> tuple[tuple[int, float], ...]:
        """候補から区間を出る頂点と、そこまでの道のり。向きを持つ候補は、辿る向きの先の頂点だけ。"""
        index, pos, _, way = candidate
        segment, rest = self.segments[index], float(self.lengths[index]) - pos
        return {0: ((segment.a, pos), (segment.b, rest)), 1: ((segment.b, rest),), -1: ((segment.a, pos),)}[way]

    def _entries(self, candidate: _Candidate) -> tuple[tuple[int, float], ...]:
        """候補の区間へ入る頂点と、そこから候補までの道のり。向きを持つ候補は、辿る向きの手前の頂点だけ。"""
        index, pos, _, way = candidate
        segment, rest = self.segments[index], float(self.lengths[index]) - pos
        return {0: ((segment.a, pos), (segment.b, rest)), 1: ((segment.a, pos),), -1: ((segment.b, rest),)}[way]

    def _route(self, a: _Candidate, b: _Candidate, limit: float) -> tuple[float, int | None, int | None]:
        """候補`a`から`b`へ道路網の上を辿る道のりと、`a`の区間を出た頂点・`b`の区間へ入った頂点（同じ区間の中なら None）。
        向きを持つ候補は、辿る向きに進む道筋だけを辿り、同じ区間の上で向きを変えない（線の端が区間の端に乗ると、そこで折り返す
        道筋が遠回りにならず、区間を両向きに辿ったことになる）。"""
        (ia, pa, _, way_a), (ib, pb, _, way_b) = a, b
        if ia == ib and way_a != way_b:
            return math.inf, None, None
        if ia == ib and (way_a == 0 or (pb - pa) * way_a >= 0):
            return abs(pb - pa), None, None
        best: tuple[float, int | None, int | None] = (math.inf, None, None)
        for node_a, off_a in self._exits(a):
            dist = self._distances(node_a, limit, way_a != 0)
            for node_b, off_b in self._entries(b):
                total = off_a + dist.get(node_b, math.inf) + off_b
                if total < best[0]:
                    best = (total, node_a, node_b)
        return best

    def _path(self, start: int, end: int, limit: float, directed: bool) -> list[tuple[int, int]]:
        """頂点`start`から`end`への一番短い道筋の、区間の番号と辿る向き（形の向きなら1・逆なら-1）の並び。"""
        dist, prev = {start: 0.0}, {}
        heap = [(0.0, start)]
        while heap:
            d, node = heapq.heappop(heap)
            if node == end:
                break
            if d > dist[node]:
                continue
            for other, length, index, way, _ in self._steps(node, directed):
                nd = d + length
                if nd <= limit and nd < dist.get(other, math.inf):
                    dist[other], prev[other] = nd, (node, index, way)
                    heapq.heappush(heap, (nd, other))
        path, node = [], end
        while node != start:
            node, index, way = prev[node]
            path.append((index, way))
        return path

    def match(self, xy: Sequence[tuple[float, float]], params: MatchParams, *, directed: bool = False) -> Match:
        """線`xy`（局所の平面の m の頂点の並び）を写す。`directed`なら、向きを持つ線として点の並びの向きに辿る。"""
        points = _densify(xy, params.step_m)
        layers = self._candidates(points, params.radius_m, directed)
        band = shapely.buffer(shapely.LineString(points) if len(points) > 1 else shapely.Point(points[0]), params.radius_m)
        kept = [i for i, layer in enumerate(layers) if layer]
        covered: dict[tuple[int, int], tuple[float, float]] = {}
        deviation: float | None = None
        piece: list[int] = []
        scores: list[list[float]] = []
        back: list[list[tuple[int, int | None, int | None]]] = []

        def emission(d: float) -> float:
            return -0.5 * (d / params.sigma_m) ** 2

        def close() -> None:
            nonlocal deviation
            # 向きを持つ線で点1つだけの並びは、どちら向きに辿ったかを示さない（走れない向きの線は、点ごとに切れて残る）。
            if not piece or (directed and len(piece) < 2):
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
            for k, (index, pos, _, way) in enumerate(picks):
                segment = self.segments[index]
                ends = [pos]
                for node in (links[k - 1][1] if k > 0 else None, links[k][0] if k < len(links) else None):
                    end = None if node is None else 0.0 if node == segment.a else float(self.lengths[index])
                    if end is not None and shapely.covers(band, substring(self.lines[index], min(pos, end), max(pos, end))):
                        ends.append(end)
                _cover(covered, (index, way), min(ends), max(ends))
            for k, (exit_node, entry_node) in enumerate(links):
                if exit_node is None or entry_node is None or exit_node == entry_node:
                    continue
                straight = float(np.hypot(*(points[piece[k + 1]] - points[piece[k]])))
                for index, way in self._path(exit_node, entry_node, straight * _DETOUR_RATIO + _DETOUR_EXTRA_M, directed):
                    if shapely.covers(band, self.lines[index]):
                        _cover(covered, (index, way if directed else 0), 0.0, float(self.lengths[index]))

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
        return Match({(self.segments[i].key, None if way == 0 else way > 0): hi - lo
                      for (i, way), (lo, hi) in covered.items()}, deviation)


def _cover(covered: dict[tuple[int, int], tuple[float, float]], at: tuple[int, int], lo: float, hi: float) -> None:
    """区間と辿る向き`at`の掛かる範囲を、形の上の位置`lo`〜`hi`まで広げる。"""
    if at in covered:
        old_lo, old_hi = covered[at]
        lo, hi = min(lo, old_lo), max(hi, old_hi)
    covered[at] = (lo, hi)


@dataclass(frozen=True)
class Level:
    """区間の道の段と名前。"""

    #: 橋かトンネルの上か（地面なら偽）。
    on_structure: bool
    name: str | None
    ref: str | None


def _same_road(a: Level, b: Level) -> bool:
    """同じ道か。名前があれば名前で、両方に名前が無ければ路線番号で比べ、どちらも無ければ別の道とする（路線番号は道の種類ごとに
    振られ、名前のある道どうしでは別の道が同じ番号を持つ）。"""
    if a.name or b.name:
        return a.name == b.name
    return bool(a.ref) and a.ref == b.ref


def stacked_apart(segments: Sequence[Segment], levels: Mapping[Hashable, Level], radius_m: float, share: float) -> bool:
    """線を写した区間`segments`に、橋かトンネルの区間と地面の区間の組で、区間どうしの頂点でつながらない別の塊にあり、別の道で、
    地面の区間の長さの`share`以上が橋かトンネルの区間から`radius_m`（照合の探す半径。この中の道は線の同じ点の候補になり、
    照合は形で見分けない）の中にあるものがあるか。段の分からない区間（`levels`に無い）は組にしない。"""
    # 線1本が写った区間を頂点で塊に分けるだけなので、グラフの依存を足さずに素集合で持つ。
    parent: dict[int, int] = {}

    def find(node: int) -> int:
        while parent.setdefault(node, node) != node:
            parent[node] = parent[parent[node]]
            node = parent[node]
        return node

    for segment in segments:
        parent[find(segment.a)] = find(segment.b)
    known = [(segment, levels[segment.key]) for segment in segments if segment.key in levels]
    raised = [(segment, level, shapely.buffer(shapely.LineString(segment.xy), radius_m)) for segment, level in known if level.on_structure]
    grounds = [(segment, level, shapely.LineString(segment.xy)) for segment, level in known if not level.on_structure]
    return any(find(ground.a) != find(segment.a) and not _same_road(level, up)
               and shapely.length(shapely.intersection(line, area)) >= share * shapely.length(line)
               for ground, level, line in grounds for segment, up, area in raised)

"""道の点。ルートどうし・ルートの中の「同じ道」を、道を一定の間隔で置いた点の近さで見る。"""

from dataclasses import dataclass

import numpy as np
from numba import njit


@njit(cache=True, nogil=True)
def same_place(x, y, other_x, other_y, width):
    """2つの点が同じ所（同じ道）か。"""
    return (x - other_x) ** 2 + (y - other_y) ** 2 <= width * width


@dataclass(frozen=True)
class RoadDots:
    """全部の区間の点を、区間の順に並べたものと、升目から引く表。升の一辺は、同じ道とみなす幅。"""

    x: np.ndarray
    y: np.ndarray
    #: `i`番の区間の点は`start[i]:start[i + 1]`。
    start: np.ndarray
    #: 点ごとの区間と、点1つが代わりをする長さ（m）。
    edge: np.ndarray
    metres: np.ndarray
    #: 点ごとの升と、升ごとの点。
    cell: np.ndarray
    cell_start: np.ndarray
    cell_dots: np.ndarray
    columns: int
    width_m: float

    @classmethod
    def of(cls, x: np.ndarray, y: np.ndarray, start: np.ndarray, length_m: np.ndarray, *, step_m: float, width_m: float) -> "RoadDots":
        """`x`・`y`・`start`は区間の線（平面のm）。`step_m`より広い間を空けずに点を置く。"""
        dots = np.maximum(1, np.ceil(length_m / step_m)).astype(np.int64)
        first = np.concatenate([[0], np.cumsum(dots)])
        dot_x, dot_y, edge = _placed(np.asarray(x, dtype=np.float64), np.asarray(y, dtype=np.float64), np.asarray(start, dtype=np.int64), first)
        column = ((dot_x - dot_x.min()) // width_m).astype(np.int64) + 1
        row = ((dot_y - dot_y.min()) // width_m).astype(np.int64) + 1
        columns = int(column.max()) + 2
        cell = row * columns + column
        cell_start = np.concatenate([[0], np.cumsum(np.bincount(cell, minlength=columns * (int(row.max()) + 2)))])
        return cls(dot_x, dot_y, first, edge, (length_m / dots)[edge].astype(np.float32), cell.astype(np.int32), cell_start,
                   _by_cell(cell, cell_start), columns, width_m)

    @property
    def table(self) -> tuple:
        """計算へ渡す欄。"""
        return self.x, self.y, self.start, self.edge, self.metres, self.cell, self.cell_start, self.cell_dots, self.columns, self.width_m


@njit(cache=True, nogil=True)
def _placed(x, y, start, first):
    dot_x, dot_y = np.empty(first[-1], dtype=np.float32), np.empty(first[-1], dtype=np.float32)
    of_edge = np.empty(first[-1], dtype=np.int32)
    for edge in range(len(first) - 1):
        whole = 0.0
        for i in range(start[edge], start[edge + 1] - 1):
            whole += np.hypot(x[i + 1] - x[i], y[i + 1] - y[i])
        i, passed, count = start[edge], 0.0, first[edge + 1] - first[edge]
        for dot in range(count):
            at = (dot + 0.5) / count * whole
            piece = np.hypot(x[i + 1] - x[i], y[i + 1] - y[i])
            while passed + piece < at and i < start[edge + 1] - 2:
                passed, i = passed + piece, i + 1
                piece = np.hypot(x[i + 1] - x[i], y[i + 1] - y[i])
            part = min(1.0, (at - passed) / piece) if piece > 0 else 0.0
            dot_x[first[edge] + dot], dot_y[first[edge] + dot] = x[i] + (x[i + 1] - x[i]) * part, y[i] + (y[i + 1] - y[i]) * part
            of_edge[first[edge] + dot] = edge
    return dot_x, dot_y, of_edge


@njit(cache=True, nogil=True)
def _by_cell(cell, start):
    """升ごとに続けて並べた点（升の中は番号の順）。`cell`は点ごとの升、`start`は升ごとの始まり。升の数は決まっているので、比べて並べず（`np.argsort`）、
    数えて置く。"""
    free, dots = start[:-1].copy(), np.empty(len(cell), dtype=np.int32)
    for dot in range(len(cell)):
        dots[free[cell[dot]]] = dot
        free[cell[dot]] += 1
    return dots


@njit(cache=True, nogil=True)
def metres_beside(path, dots, count):
    """`count`本の区間ごとの、`path`と同じ道とみなす長さ。"""
    x, y, start, edge_of, metres, cell, cell_start, cell_dots, columns, width = dots
    beside, seen = np.zeros(count, dtype=np.float32), np.zeros(len(x), dtype=np.bool_)
    for edge in path:
        for dot in range(start[edge], start[edge + 1]):
            for row in (-columns, 0, columns):
                for at in range(cell_start[cell[dot] + row - 1], cell_start[cell[dot] + row + 2]):
                    other = cell_dots[at]
                    if not seen[other] and same_place(x[other], y[other], x[dot], y[dot], width):
                        seen[other] = True
                        beside[edge_of[other]] += metres[other]
    return beside


@njit(cache=True, nogil=True)
def metres_again(paths, begin, dots, away_m):
    """続けて並べた道`paths`（`i`番は`begin[i]:begin[i + 1]`）ごとの、`away_m`以上走ってから、もう走った所と同じ道を走る長さ。"""
    x, y, start, _, metres, cell, cell_start, _, columns, width = dots
    again = np.zeros(len(begin) - 1)
    # 升ごとの、その升を最後に通った番号と、番号ごとの、点・走った長さ・同じ升を1つ前に通った番号。番号は、前のルートの続きから付ける。
    latest, passed, first = np.full(len(cell_start), -1, dtype=np.int64), [(0, 0.0, np.int64(0)) for _ in range(0)], 0
    for index in range(len(begin) - 1):
        along, first = 0.0, len(passed)
        for edge in paths[begin[index]:begin[index + 1]]:
            for dot in range(start[edge], start[edge + 1]):
                along += metres[dot]
                found = False
                for row in (-columns, 0, columns):
                    for beside in range(cell[dot] + row - 1, cell[dot] + row + 2):
                        at = latest[beside]
                        while at >= first and not found:
                            other, there, at = passed[at]
                            found = along - there >= away_m and same_place(x[other], y[other], x[dot], y[dot], width)
                if found:
                    again[index] += metres[dot]
                passed.append((dot, along, latest[cell[dot]]))
                latest[cell[dot]] = len(passed) - 1
    return again


@njit(cache=True, nogil=True)
def indices_beside(path, dots, count):
    """`count`本の区間ごとの、同じ道とみなす`path`の区間の、一番小さい番号と一番大きい番号（無ければ、番号の外の値）。"""
    x, y, start, edge_of, metres, cell, cell_start, cell_dots, columns, width = dots
    lowest, highest = np.full(count, len(path), dtype=np.int32), np.full(count, -1, dtype=np.int32)
    for index in range(len(path)):
        for dot in range(start[path[index]], start[path[index] + 1]):
            for row in (-columns, 0, columns):
                for at in range(cell_start[cell[dot] + row - 1], cell_start[cell[dot] + row + 2]):
                    other = cell_dots[at]
                    if highest[edge_of[other]] < index and same_place(x[other], y[other], x[dot], y[dot], width):
                        lowest[edge_of[other]], highest[edge_of[other]] = min(lowest[edge_of[other]], index), index
    return lowest, highest


@njit(cache=True, nogil=True)
def mark_edges_beside(marked, path, dots):
    """`path`のどれかの区間と同じ道とみなす区間を、`marked`（区間ごとの真偽）に印す。"""
    x, y, start, edge_of, _, cell, cell_start, cell_dots, columns, width = dots
    for edge in path:
        for dot in range(start[edge], start[edge + 1]):
            for row in (-columns, 0, columns):
                for at in range(cell_start[cell[dot] + row - 1], cell_start[cell[dot] + row + 2]):
                    other = cell_dots[at]
                    if not marked[edge_of[other]] and same_place(x[other], y[other], x[dot], y[dot], width):
                        marked[edge_of[other]] = True


@njit(cache=True, nogil=True)
def beside_share(x, y, other_x, other_y, width):
    """点`(x, y)`のうち、`(other_x, other_y)`のどれかと同じ所にあるものの割合。"""
    # 相手の点を、一辺`width`の升ごとの連なりにする。
    left, bottom = other_x.min(), other_y.min()
    columns, rows = int((other_x.max() - left) // width) + 1, int((other_y.max() - bottom) // width) + 1
    latest, earlier = np.full(columns * rows, -1, dtype=np.int32), np.empty(len(other_x), dtype=np.int32)
    for j in range(len(other_x)):
        cell = int((other_y[j] - bottom) // width) * columns + int((other_x[j] - left) // width)
        earlier[j], latest[cell] = latest[cell], j
    marked = np.zeros(len(x), dtype=np.bool_)
    for i in range(len(x)):
        column, row = int((x[i] - left) // width), int((y[i] - bottom) // width)
        for beside_row in range(max(row - 1, 0), min(row + 2, rows)):
            for beside in range(max(column - 1, 0), min(column + 2, columns)):
                j = -1 if marked[i] else latest[beside_row * columns + beside]
                while j >= 0:
                    if same_place(x[i], y[i], other_x[j], other_y[j], width):
                        marked[i] = True
                        break
                    j = earlier[j]
    return marked.sum() / len(x)


@njit(cache=True, nogil=True)
def cells_around(x, y, width):
    """点ごとの、一辺`width`の升（列・行）と、どれかの点の升かその隣の升か（列・行の始まりと、升の表）。"""
    column, row = np.empty(len(x), dtype=np.int64), np.empty(len(x), dtype=np.int64)
    for i in range(len(x)):
        column[i], row[i] = int(np.floor(x[i] / width)), int(np.floor(y[i] / width))
    left, bottom = column.min() - 1, row.min() - 1
    near = np.zeros((row.max() - bottom + 2, column.max() - left + 2), dtype=np.bool_)
    for i in range(len(x)):
        near[row[i] - bottom - 1:row[i] - bottom + 2, column[i] - left - 1:column[i] - left + 2] = True
    return column, row, left, bottom, near


@njit(cache=True, nogil=True)
def share_at_most(one, other):
    """`beside_share`がこれより大きくならない割合。`one`・`other`は、それぞれの`cells_around`。"""
    (column, row, _, _, _), (_, _, left, bottom, near) = one, other
    count = 0
    for i in range(len(column)):
        beside, up = column[i] - left, row[i] - bottom
        count += 0 <= up < near.shape[0] and 0 <= beside < near.shape[1] and near[up, beside]
    return count / len(column)

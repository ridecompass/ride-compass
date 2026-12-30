"""区間の線。1回の検索の、同じ道かの見方・量る点・置いた点に一番近い道は、どれもこの線から測る。"""

from dataclasses import dataclass

import numpy as np
from numba import njit

from app.domain.geo import LatLon, plane_m
from app.domain.road_network import RoadNetwork, outline_points


@dataclass(frozen=True)
class RoadShapes:
    """区間の線（平面のm）。`i`番の区間の点は`x[start[i]:start[i + 1]]`。"""

    x: np.ndarray
    y: np.ndarray
    start: np.ndarray

    @classmethod
    def of(cls, network: RoadNetwork, rows: np.ndarray, origin: LatLon) -> "RoadShapes":
        """道路網の行`rows`の区間の、走る向きに並べた線。平面は`origin`を原点にする。"""
        latitudes, longitudes, counts = outline_points(network, rows)
        x, y = plane_m(latitudes, longitudes, origin)
        return cls(np.ascontiguousarray(x, dtype=np.float64), np.ascontiguousarray(y, dtype=np.float64),
                   np.concatenate([[0], np.cumsum(counts, dtype=np.int64)]))

    def away_m(self, x: float, y: float) -> np.ndarray:
        """点`(x, y)`から、区間ごとの一番近い所までの長さ（m）。"""
        return _away(self.x, self.y, self.start, x, y)


@njit(cache=True, nogil=True)
def _away(line_x, line_y, start, x, y):
    away = np.full(len(start) - 1, np.inf)
    for edge in range(len(away)):
        for i in range(start[edge], start[edge + 1] - 1):
            across, up = line_x[i + 1] - line_x[i], line_y[i + 1] - line_y[i]
            whole = across * across + up * up
            part = 0.0 if whole == 0 else min(1.0, max(0.0, ((x - line_x[i]) * across + (y - line_y[i]) * up) / whole))
            away[edge] = min(away[edge], np.hypot(line_x[i] + across * part - x, line_y[i] + up * part - y))
    return away

"""道の標高を、道に沿った`GRADE_LENGTH_M`の平均に置き換える計算。

標高のデータの点は約5m おきなので、隣り合う点の差で測った勾配には、点ごとの誤差がそのまま急坂として出る。道に沿った平均の傾きは、平均の
長さだけ離れた2点の間の勾配に等しいので、断面を平均に置き換えると、点の間のどの勾配もその長さで測った値になる。生の標高は変えない。
"""

import numpy as np
from numba import njit

#: 勾配を測る道のり（m）。道路の縦断の勾配が変わる所に要る曲線の長さの、いちばん短い値（道路構造令第22条、設計速度20km/h。
#: https://laws.e-gov.go.jp/law/345CO0000000320 ）で、道の勾配はこれより短い間には変わらない。
GRADE_LENGTH_M = 20.0


@njit(cache=True, nogil=True)
def _read(x: np.ndarray, z: np.ndarray, area: np.ndarray, i: int, at: float) -> tuple[float, float]:
    """点`i`と次の点の間の位置`at`の、標高（最初の点からの差）と、最初の点からの面積。"""
    d = at - x[i]
    slope = (z[i + 1] - z[i]) / (x[i + 1] - x[i])
    height = z[i] - z[0]
    return height + slope * d, area[i] + (height + slope * d / 2) * d


@njit(cache=True, nogil=True)
def _averaged_run(x: np.ndarray, z: np.ndarray) -> np.ndarray:
    """値の続く点（位置`x`・標高`z`）ごとの、その点を中心にした`GRADE_LENGTH_M`の平均。端の近くでは、中に収まるいちばん端の平均から、
    その傾きのまま延ばす。続きが`GRADE_LENGTH_M`に届かなければ、続き全部の平均と傾きを使う。"""
    n = len(x)
    width = min(GRADE_LENGTH_M, x[-1] - x[0])
    if not width > 0:
        return z.copy()
    area = np.zeros(n)
    for k in range(1, n):
        area[k] = area[k - 1] + (z[k - 1] + z[k] - 2 * z[0]) / 2 * (x[k] - x[k - 1])
    averaged = np.empty(n)
    low = high = 0
    for k in range(n):
        center = min(max(x[k], x[0] + width / 2), x[-1] - width / 2)
        while low < n - 2 and x[low + 1] <= center - width / 2:
            low += 1
        while high < n - 2 and x[high + 1] <= center + width / 2:
            high += 1
        low_height, low_area = _read(x, z, area, low, center - width / 2)
        high_height, high_area = _read(x, z, area, high, center + width / 2)
        averaged[k] = z[0] + (high_area - low_area) / width + (high_height - low_height) / width * (x[k] - center)
    return averaged


@njit(cache=True, nogil=True)
def averaged_elevations(start: np.ndarray, along_m: np.ndarray, elevation_m: np.ndarray, beyond_start: np.ndarray,
                        beyond_road: np.ndarray, beyond_forward: np.ndarray, max_grade: float) -> np.ndarray:
    """道ごとの点の標高を、続く先の道まで含めて道に沿った平均に置き換えた値（値の無い点は NaN のまま）。

    道`r`の点は`start[r]`から`start[r + 1]`の前まで（`along_m`は道の始まりからの道のりで、0から道の長さまで）。続く先の道は、道`r`の
    始まりの先が`beyond_start[2 * r]`から、終わりの先が`beyond_start[2 * r + 1]`から、それぞれ次の位置の前まで、離れていく順に並ぶ
    （`beyond_forward`は、離れていく向きがその道の始まりから終わりか）。値の無い点と、道の起伏としてありえない段差
    （隣り合う点の間の勾配が`max_grade`（小数）を超える所）をまたいで平均しない——段差をならすと、ありうる坂に見える。"""
    averaged = np.empty(len(elevation_m))
    for r in range(len(start) - 1):
        first, last = start[r], start[r + 1]
        points = last - first
        size = points
        for b in range(beyond_start[2 * r], beyond_start[2 * r + 2]):
            size += start[beyond_road[b] + 1] - start[beyond_road[b]]
        x = np.empty(size)
        z = np.empty(size)
        # 始まりの先を後ろから、道の点、終わりの先の順に詰める。
        found = own = 0
        for side in range(2):
            end = 0.0 if side == 0 else along_m[last - 1]
            sign = -1.0 if side == 0 else 1.0
            reached = 0.0
            for b in range(beyond_start[2 * r + side], beyond_start[2 * r + side + 1]):
                road = beyond_road[b]
                p, q = start[road], start[road + 1]
                length = along_m[q - 1]
                for k in range(1, q - p):  # 最初の点は、手前の道の最後の点と同じ頂点
                    i = p + k if beyond_forward[b] else q - 1 - k
                    x[found] = end + sign * (reached + (along_m[i] if beyond_forward[b] else length - along_m[i]))
                    z[found] = elevation_m[i]
                    found += 1
                reached += length
            if side == 0:
                x[:found] = x[:found][::-1].copy()
                z[:found] = z[:found][::-1].copy()
                own = found
                x[found:found + points] = along_m[first:last]
                z[found:found + points] = elevation_m[first:last]
                found += points
        k = 0
        while k < found:
            if np.isnan(z[k]):
                k += 1
                continue
            to = k
            while to < found and not np.isnan(z[to]) and (to == k or abs(z[to] - z[to - 1]) <= max_grade * (x[to] - x[to - 1])):
                to += 1
            z[k:to] = _averaged_run(x[k:to], z[k:to])
            k = to
        averaged[first:last] = z[own:own + points]
    return averaged

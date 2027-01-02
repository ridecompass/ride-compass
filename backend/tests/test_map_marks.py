"""ルートが走りたい帯に沿って進む長さと、所要時間の割り引き（`domain/map_marks.py: RideBandRows`）。"""

import numpy as np
import pytest

from app.domain.geo import KM_PER_DEGREE_LATITUDE, km_per_degree_longitude
from app.domain.map_marks import RideBandMark, RideBandRows
from app.domain.route import Coordinates

LAT, LON = 35.7, 139.7
#: 東西に1度あたりの m（帯の始まりの緯度）と、南北に1度あたりの m。
X_M, Y_M = km_per_degree_longitude(LAT) * 1000.0, KM_PER_DEGREE_LATITUDE * 1000.0


def _at(east_m: float, north_m: float) -> tuple[float, float]:
    return LAT + north_m / Y_M, LON + east_m / X_M


#: 西から東へ1km描いた幅200mの帯。
BAND = RideBandMark(kind="ride_band", width_m=200.0,
                    path=[Coordinates(latitude=lat, longitude=lon) for lat, lon in (_at(0, 0), _at(1000, 0))])


def _rows(bands: list[RideBandMark], *edges: tuple[tuple[float, float], tuple[float, float], float]) -> RideBandRows:
    """区間ごとの（始点, 終点, 長さm）から。"""
    starts, stops, lengths = zip(*edges, strict=True)
    from_lat, from_lon = np.array([_at(*start) for start in starts]).T
    to_lat, to_lon = np.array([_at(*stop) for stop in stops]).T
    return RideBandRows.of(bands, (from_lat, from_lon, to_lat, to_lon), np.array(lengths), 0.6)


@pytest.mark.parametrize(("start", "end", "along_m"), [
    # 帯の近くを描いた向きに走る区間（帯の線から少し離れていても、両端が幅の半分以内なら近い）。
    ((200, 50), (400, 60), 200),
    # 同じ道を反対向きに走る区間。
    ((400, 60), (200, 50), 0),
    # 片方の端が幅の半分（100m）より離れた区間。
    ((200, 50), (400, 150), 0),
    # 帯を真横に横切る区間。
    ((500, -80), (500, 80), 0),
    # 斜めに進む区間は、線に沿って前へ進んだ分だけ。
    ((500, -80), (560, 80), 60),
])
def test_only_the_length_moved_forward_along_the_band_counts(start, end, along_m):
    length_m = float(np.hypot(end[0] - start[0], end[1] - start[1]))

    rows = _rows([BAND], (start, end, length_m))

    assert rows.km_on([0]) == [pytest.approx(along_m / 1000, abs=1e-6)]
    assert rows.band_length_m.tolist() == [pytest.approx(1000, abs=1e-3)]
    assert rows.cost_scale.tolist() == [pytest.approx(1 - 0.4 * along_m / length_m, abs=1e-5)]


def test_the_same_stretch_ridden_twice_counts_once():
    first, overlapping = ((200, 0), (400, 0), 200.0), ((300, 20), (500, 20), 200.0)

    rows = _rows([BAND], first, overlapping)

    assert rows.km_on([0, 0]) == [pytest.approx(0.2, abs=1e-5)]
    assert rows.km_on([1, 0, 1]) == [pytest.approx(0.3, abs=1e-5)]


def test_roads_near_two_bands_are_lowered_once_and_counted_for_each_band():
    """帯が重なる区間の割り引きは1回だけで、沿った長さは帯ごとに数える。"""
    rows = _rows([BAND, BAND], ((200, 0), (400, 0), 200.0))

    assert rows.cost_scale.tolist() == [pytest.approx(0.6)]
    assert rows.km_on([0]) == [pytest.approx(0.2), pytest.approx(0.2)]

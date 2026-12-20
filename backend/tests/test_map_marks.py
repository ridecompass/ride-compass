"""走りたい帯が、どの区間を安くするか（`domain/map_marks.py: RideBandRows`）。"""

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


def _ends(
    from_lat: float, from_lon: float, to_lat: float, to_lon: float
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """1区間の両端を、`RoadSlice.edge_ends`と同じ形（緯度・経度の列の組）にする。"""
    return np.array([from_lat]), np.array([from_lon]), np.array([to_lat]), np.array([to_lon])


@pytest.mark.parametrize(("start", "end", "hit"), [
    # 帯の近くを描いた向きに走る区間（帯の線から少し離れていても、両端が幅の半分以内なら近い）。
    ((200, 50), (400, 60), True),
    # 同じ道を反対向きに走る区間。
    ((400, 60), (200, 50), False),
    # 片方の端が幅の半分（100m）より離れた区間。
    ((200, 50), (400, 150), False),
    # 帯を横切る区間（両端は幅の半分以内でも、向きが沿わない）。
    ((500, -80), (510, 80), False),
])
def test_a_band_lowers_only_the_roads_near_it_ridden_in_the_direction_it_was_drawn(start, end, hit):
    from_lat, from_lon = _at(*start)
    to_lat, to_lon = _at(*end)

    rows = RideBandRows.of([BAND], _ends(from_lat, from_lon, to_lat, to_lon), 0.6)

    assert rows.hits.tolist() == [[hit]]
    assert rows.cost_scale.tolist() == [0.6 if hit else 1.0]


def test_roads_near_two_bands_are_lowered_once_and_counted_for_each_band():
    """帯が重なる区間の倍率は1回だけ掛かり、通った長さは帯ごとに数える。"""
    from_lat, from_lon = _at(200, 0)
    to_lat, to_lon = _at(400, 0)

    rows = RideBandRows.of([BAND, BAND], _ends(from_lat, from_lon, to_lat, to_lon), 0.6)

    assert rows.cost_scale.tolist() == [0.6]
    assert rows.km_on([0], np.array([200.0])) == [pytest.approx(0.2), pytest.approx(0.2)]

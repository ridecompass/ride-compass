"""ルートの難所: 自転車で走る負荷の重い所を、ルートの区間の負荷から取り出す。"""

from collections.abc import Sequence
from itertools import groupby

from app.domain.cost_axes import HARD_SPOT_SECONDS_PER_KM
from app.domain.route import HardSpot, RouteSegmentDetail


def hard_spots_of(bins: Sequence[RouteSegmentDetail], bounds_km: Sequence[float]) -> list[HardSpot]:
    """ルートの区間（境の道のりは`bounds_km`）から、難所を取り出す。"""

    def axis_of(index: int) -> str | None:
        penalty = bins[index].penalty
        heavy = penalty.burden_seconds >= HARD_SPOT_SECONDS_PER_KM * (bounds_km[index + 1] - bounds_km[index])
        return max(penalty.axis_seconds, key=penalty.axis_seconds.__getitem__) if heavy and penalty.axis_seconds else None

    spots = []
    for axis_id, indexes in groupby(range(len(bins)), key=axis_of):
        first, *_ = run = list(indexes)
        if axis_id is not None:
            spots.append(HardSpot(
                axis_id=axis_id, start_km=bounds_km[first], end_km=bounds_km[run[-1] + 1],
                elevation_gain_m=sum(bins[index].elevation_gain_m or 0.0 for index in run),
                steepest_percent=max(max(bins[index].sustained_gradient_percent or 0.0, 0.0) for index in run),
                stop_count=sum(stop.count for index in run for stop in bins[index].stops)))
    return spots

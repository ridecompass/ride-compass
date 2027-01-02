"""ルートの道の内訳に出す、道の大まかな種類（OSMの`highway`の値から決める）。"""

from collections.abc import Iterable
from typing import Literal

from app.domain.footpaths import FOOTPATH_HIGHWAYS
from app.domain.traffic import HIGHWAY_RANK, highway_rank

#: `main`は国道・県道、`path`は自転車道・歩道、`local`はそのほかの車道。
RoadKind = Literal["main", "local", "path"]

_PATH_HIGHWAYS = frozenset({"cycleway", *FOOTPATH_HIGHWAYS})


def road_kind(highway: str | None) -> RoadKind:
    """車道の脇の自転車レーンは、その車道の種類に入る。種類の値が無い道は車道とみなす。"""
    if highway in _PATH_HIGHWAYS:
        return "path"
    return "main" if highway is not None and highway_rank(highway) >= HIGHWAY_RANK["secondary"] else "local"


def road_kind_lengths_m(highways: Iterable[str | None], lengths_m: Iterable[float]) -> dict[RoadKind, float]:
    """道の並びの、種類ごとの長さ（m）。通らない種類は持たない。並びは`RoadKind`の宣言の順。"""
    total: dict[RoadKind, float] = {"main": 0.0, "local": 0.0, "path": 0.0}
    for highway, length_m in zip(highways, lengths_m, strict=True):
        total[road_kind(highway)] += length_m
    return {kind: length_m for kind, length_m in total.items() if length_m > 0}

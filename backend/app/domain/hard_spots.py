"""ルートの難所: ロードバイクで降りる・転びやすい・きつい・車が危ない所を、ルートの道の区分と負荷から取り出す。

乗る人の感じ方や、アプリの知らない条件（雨・門の開け閉め）で変わるものは入れない。
"""

from collections import defaultdict
from collections.abc import Sequence
from itertools import groupby

from app.domain.cost_axes import EFFORT_AXES, EffortItem, HARD_SPOT_SECONDS_PER_KM
from app.domain.road_classes import RoadClassDefinitions
from app.domain.route import EdgeSegment, HardSpot, HardSpotKind, elevation_gain

#: きつい所に数える体力の費目。
_EFFORT_KINDS: dict[EffortItem, HardSpotKind] = {"gravity": "climb", "air": "headwind"}
_EFFORT_KIND_OF_AXIS = {axis_id: _EFFORT_KINDS[item] for axis_id, item in EFFORT_AXES.items() if item in _EFFORT_KINDS}
#: 難所に出す幹線のトンネルの長さの下限（km）。短いものは線路や道の下をくぐる所で、すぐ抜ける。
_MIN_TUNNEL_KM = 0.05


def _hazard_of(edge: EdgeSegment, definitions: RoadClassDefinitions) -> tuple[HardSpotKind | None, str | None]:
    """道`edge`の区分だけで決まる難所の種類と、その区分の行の鍵。いくつも当たれば、降りる・トンネル・転びやすいの順に1つ。"""
    def row_of(*selections: dict[str, list[str]]) -> str | None:
        return next((f"{key}.{value}" for selection in selections for key, class_keys in selection.items()
                     if (value := edge.road_classes.get(key)) in class_keys), None)

    if (walked := row_of(definitions.carrying_classes, definitions.walking_classes)) is not None:
        return "walk", walked
    if (tunnel := row_of(definitions.tunnel_classes)) is not None and row_of(definitions.arterial_classes) is not None:
        return "tunnel", tunnel
    slippery = row_of(definitions.slippery_classes)
    return (None if slippery is None else "slip"), slippery


def hard_spots_of(edges: Sequence[EdgeSegment], bin_slices: Sequence[slice], along_km: Sequence[float],
                  definitions: RoadClassDefinitions) -> list[HardSpot]:
    """ルートの道`edges`（境の道のりは`along_km`）の難所を、通る順に。道の区分で決まるものは道の続く所ごと、坂と向かい風は
    `bin_slices`の区間ごとに見る。"""
    hazards = [_hazard_of(edge, definitions) for edge in edges]

    def spot(kind: HardSpotKind, indexes: Sequence[int], axis_id: str | None, road_class: str | None) -> HardSpot:
        return HardSpot(
            kind=kind, axis_id=axis_id, road_class=road_class, start_km=along_km[indexes[0]], end_km=along_km[indexes[-1] + 1],
            elevation_gain_m=elevation_gain(edges[index].elevation_gain_m for index in indexes) or 0.0,
            steepest_percent=max(0.0, *(edges[index].sustained_gradient_percent or 0.0 for index in indexes)))

    def hard_axis(part: tuple[list[int], float]) -> str | None:
        indexes, km = part
        # 降りて進む道の負荷は、その道の難所が言う。
        if hazards[indexes[0]][0] == "walk":
            return None
        seconds = {axis_id: sum(edges[index].axis_seconds.get(axis_id, 0.0) for index in indexes) for axis_id in _EFFORT_KIND_OF_AXIS}
        return max(seconds, key=seconds.__getitem__) if sum(seconds.values()) >= HARD_SPOT_SECONDS_PER_KM * km else None

    # 坂と向かい風は、区間を、乗って走る続きと降りて進む続きに分けて見る。重いかは区間の長さで割って決める——続きの長さで割ると、
    # 短い坂が1つあるだけで難所になる。
    parts = [(list(run), along_km[chunk.stop] - along_km[chunk.start]) for chunk in bin_slices for _, run in
             groupby(range(chunk.start, chunk.stop), key=lambda index: hazards[index][0] == "walk")]
    spots = []
    for kind, run in groupby(range(len(edges)), key=lambda index: hazards[index][0]):
        there = list(run)
        if kind is None or (kind == "tunnel" and along_km[there[-1] + 1] - along_km[there[0]] < _MIN_TUNNEL_KM):
            continue
        m_by_class: defaultdict[str | None, float] = defaultdict(float)
        for index in there:
            m_by_class[hazards[index][1]] += edges[index].length_m
        spots.append(spot(kind, there, None, max(m_by_class, key=m_by_class.__getitem__)))
    for axis_id, heavy in groupby(parts, key=hard_axis):
        if axis_id is not None:
            spots.append(spot(_EFFORT_KIND_OF_AXIS[axis_id], [index for indexes, _ in heavy for index in indexes], axis_id, None))
    return sorted(spots, key=lambda found: found.start_km)

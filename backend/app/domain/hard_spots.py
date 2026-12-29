"""ルートの難所: ロードバイクで降りる・転びやすい・車が危ない所のうち、標高のグラフを見ても分からないものを、道の区分と道の上の柵から取り出す。

乗る人の感じ方や、アプリの知らない条件（雨・門の開け閉め）で変わるものは入れない。
"""

from collections import defaultdict
from collections.abc import Sequence
from itertools import groupby

from app.domain.attributes import CategoricalColumn, value_members
from app.domain.road_classes import RoadClassDefinitions
from app.domain.route import EdgeSegment, HardSpot, HardSpotKind
from app.domain.traffic import BARRIER_VALUES

#: 自転車を降りるか、ほとんど止まって抜ける柵（道の上の柵等の値）。
_DISMOUNT_BARRIER = "cycle_barrier"
#: 難所に出す長さの下限（km）。短いトンネルは線路や道の下をくぐる所で、短い未舗装は歩道の継ぎ目等で、どちらもすぐ抜ける。
_MIN_KM: dict[HardSpotKind, float] = {"tunnel": 0.05, "slip": 0.05}
#: 同じ種類の難所の間がこの長さ（km）までなら、1つにまとめる。街を見渡す縮尺の地図で印どうしが重なる近さ。
_TOGETHER_KM = 0.1


def _hazard_of(edge: EdgeSegment, definitions: RoadClassDefinitions) -> tuple[HardSpotKind, str] | None:
    """道`edge`の区分で決まる難所の種類と、その区分の名前。いくつも当たれば、降りる・トンネル・転びやすいの順に1つ。"""
    def label_of(*selections: dict[str, list[str]]) -> str | None:
        return next((definitions.classifications[key].classes[value].label for selection in selections
                     for key, class_keys in selection.items() if (value := edge.road_classes.get(key)) in class_keys), None)

    if (walked := label_of(definitions.carrying_classes, definitions.walking_classes)) is not None:
        return "walk", walked
    if (tunnel := label_of(definitions.tunnel_classes)) is not None and label_of(definitions.arterial_classes) is not None:
        return "tunnel", tunnel
    slippery = label_of(definitions.slippery_classes)
    return None if slippery is None else ("slip", slippery)


def hard_spots_of(edges: Sequence[EdgeSegment], barriers: CategoricalColumn, along_km: Sequence[float],
                  definitions: RoadClassDefinitions) -> list[HardSpot]:
    """ルートの道`edges`（道の上の柵等の値は`barriers`、境の道のりは`along_km`）の難所を、通る順に。"""
    # （難所の種類, 柵か）→ 道の番号 → 名前。柵は、降りて進む道の上のもののほかは、区分で決まる難所と同じ道にあっても別に言う。
    names: defaultdict[tuple[HardSpotKind, bool], dict[int, str]] = defaultdict(dict)
    for index, edge in enumerate(edges):
        kind, name = _hazard_of(edge, definitions) or (None, "")
        if kind is not None:
            names[kind, False][index] = name
        if kind != "walk" and _DISMOUNT_BARRIER in value_members(barriers.value_at(index) or ""):
            names["walk", True][index] = BARRIER_VALUES[_DISMOUNT_BARRIER].label

    spots = []
    for (kind, is_barrier), name_of in names.items():
        stretches: list[list[int]] = []
        for _, run in groupby(enumerate(name_of), key=lambda at: at[1] - at[0]):
            there = [index for _, index in run]
            if along_km[there[-1] + 1] - along_km[there[0]] < _MIN_KM.get(kind, 0.0):
                continue
            if stretches and along_km[there[0]] - along_km[stretches[-1][-1] + 1] <= _TOGETHER_KM:
                stretches[-1] += there
            else:
                stretches.append(there)
        for stretch in stretches:
            m_by_name: defaultdict[str, float] = defaultdict(float)
            for index in stretch:
                m_by_name[name_of[index]] += edges[index].length_m
            spots.append(HardSpot(kind=kind, name=max(m_by_name, key=m_by_name.__getitem__),
                                  scattered=is_barrier or stretch[-1] - stretch[0] >= len(stretch),
                                  start_km=along_km[stretch[0]], end_km=along_km[stretch[-1] + 1]))
    return sorted(spots, key=lambda found: found.start_km)

"""ルートの難所: ロードバイクで降りる・転びやすい・車が危ない所のうち、標高のグラフを見ても分からないものを、道の区分と道の上の点から取り出す。

乗る人の感じ方や、アプリの知らない条件（雨・時間で開け閉めする門）で変わるものは入れない。
"""

from collections import defaultdict
from collections.abc import Mapping, Sequence
from itertools import groupby

import numpy as np

from app.domain.attributes import value_members
from app.domain.osm_regulations import Conditionals, always_closed
from app.domain.road_classes import RoadClassDefinitions
from app.domain.road_network import RoadNetwork, edge_key
from app.domain.route import EdgeSegment, HardSpot, HardSpotKind
from app.domain.traffic import BARRIER_TAG, BARRIER_VALUES

#: 自転車を降りるか、ほとんど止まって抜けるか、通れない点の種類 → 画面の名前。1つの点にいくつも当たれば、難所は先のものを言う。
DISMOUNT_POINTS = {
    "elevator": "エレベーター",
    "locked": "鍵のかかった門",
    "closed": "通行止めの門・車止め",
    "cycle_barrier": BARRIER_VALUES["cycle_barrier"].label,
}
#: 難所に出す長さの下限（km）。短いトンネルは線路や道の下をくぐる所で、短い未舗装は歩道の継ぎ目等で、どちらもすぐ抜ける。
_MIN_KM: dict[HardSpotKind, float] = {"tunnel": 0.05, "slip": 0.05}
#: 同じ種類の難所の間がこの長さ（km）までなら、1つにまとめる。街を見渡す縮尺の地図で印どうしが重なる近さ。
_TOGETHER_KM = 0.1


def dismount_points(tags: Mapping[str, str], conditionals: Conditionals) -> list[str]:
    """OSM の点のタグ`tags`（値は前後の空白を落とした小文字）と時間帯つきの値から決まる、当たる全部の降りる点の種類
    （`DISMOUNT_POINTS`）。鍵のかかった柵等は、自転車を許すと書いてなければ通れない。"""
    barriers = value_members(tags.get(BARRIER_TAG, ""))
    met = {
        "elevator": tags.get("highway") == "elevator",
        "locked": bool(barriers) and tags.get("locked") == "yes" and always_closed({**tags, "access": "no"}, conditionals),
        "closed": bool(barriers) and always_closed(tags, conditionals),
        "cycle_barrier": "cycle_barrier" in barriers,
    }
    return [kind for kind in DISMOUNT_POINTS if met[kind]]


def _hazard_of(edge: EdgeSegment, definitions: RoadClassDefinitions) -> tuple[HardSpotKind, str] | tuple[None, str]:
    """道`edge`の区分で決まる難所の種類（無ければNone）と、その区分の名前。いくつも当たれば、降りる・トンネル・転びやすいの順に1つ。"""
    def label_of(*selections: dict[str, list[str]]) -> str | None:
        return next((definitions.classifications[key].classes[value].label for selection in selections
                     for key, class_keys in selection.items() if (value := edge.road_classes.get(key)) in class_keys), None)

    if (walked := label_of(definitions.carrying_classes, definitions.walking_classes)) is not None:
        return "walk", walked
    if (tunnel := label_of(definitions.tunnel_classes)) is not None and label_of(definitions.arterial_classes) is not None:
        return "tunnel", tunnel
    slippery = label_of(definitions.slippery_classes)
    return (None, "") if slippery is None else ("slip", slippery)


def hard_spots_of(edges: Sequence[EdgeSegment], network: RoadNetwork, rows: np.ndarray, along_km: Sequence[float],
                  definitions: RoadClassDefinitions) -> list[HardSpot]:
    """ルートの道`edges`（道路網の区間の行は`rows`、境の道のりは`along_km`）の難所を、通る順に。"""
    hazards = [_hazard_of(edge, definitions) for edge in edges]
    # （難所の種類, 点の種類。道ならNone）→ 通る順の（始まりのkm, 終わりのkm, 名前ごとの長さ）。
    found: defaultdict[tuple[HardSpotKind, str | None], list[tuple[float, float, dict[str, float]]]] = defaultdict(list)
    for kind, run in groupby(range(len(edges)), key=lambda index: hazards[index][0]):
        there = list(run)
        start, end = along_km[there[0]], along_km[there[-1] + 1]
        if kind is not None and end - start >= _MIN_KM.get(kind, 0.0):
            names: dict[str, float] = defaultdict(float)
            for index in there:
                names[hazards[index][1]] += edges[index].length_m
            found[kind, None].append((start, end, names))

    keys = edge_key(network.edge_way_id[rows], network.edge_segment[rows])
    ranges = zip(*(np.searchsorted(network.dismount_key, keys, side=side).tolist() for side in ("left", "right")), strict=True)
    for index, (first, last) in enumerate(ranges):
        forward = network.edge_forward[rows[index]]
        codes: dict[float, int] = {}
        for at in range(first, last):
            share = float(network.dismount_position[at] if forward else 1 - network.dismount_position[at])
            codes[share] = min(codes.get(share, len(DISMOUNT_POINTS)), int(network.dismount_kind[at]))
        for share, code in sorted(codes.items()):
            point = list(DISMOUNT_POINTS)[code]
            # 道の始まりにある点は、前の道の終わりで数えている。押して歩く道の上の自転車止めの柵は、もう降りている。
            if share > 0 and not (point == "cycle_barrier" and hazards[index][0] == "walk"):
                km = along_km[index] + (along_km[index + 1] - along_km[index]) * share
                found["walk", point].append((km, km, {DISMOUNT_POINTS[point]: 0.0}))

    spots = []
    for (kind, _), stretches in found.items():
        together: list[tuple[float, float, dict[str, float], bool]] = []
        for start, end, names in stretches:
            if together and start - together[-1][1] <= _TOGETHER_KM:
                first_start, _, before, _ = together[-1]
                together[-1] = (first_start, end, {name: before.get(name, 0.0) + names.get(name, 0.0) for name in before | names}, True)
            else:
                together.append((start, end, names, False))
        spots += [HardSpot(kind=kind, name=max(names, key=names.__getitem__), scattered=scattered, start_km=start, end_km=end)
                  for start, end, names, scattered in together]
    return sorted(spots, key=lambda spot: spot.start_km)

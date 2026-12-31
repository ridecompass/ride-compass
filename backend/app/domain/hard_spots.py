"""ルートの難所: ロードバイクで降りる・転びやすい・車が危ない所のうち、標高のグラフを見ても分からないものを、道の区分と道の上の点から取り出す。

乗る人の感じ方や、アプリの知らない条件（雨・時間で開け閉めする門）で変わるものは入れない。
"""

from collections import defaultdict
from collections.abc import Mapping, Sequence
from itertools import groupby
from typing import Literal

import numpy as np

from app.domain.attributes import CategoricalColumn, value_members
from app.domain.footpaths import STEPS_HIGHWAY
from app.domain.material_catalog import HIGHWAY
from app.domain.osm_regulations import Conditionals, always_closed
from app.domain.road_classes import RoadClassDefinitions
from app.domain.road_network import RoadNetwork, edge_key
from app.domain.route import Dismount, DismountPoint, EdgeSegment, HardSpot, HardSpotKind
from app.domain.traffic import BARRIER_TAG, BARRIER_VALUES

#: 区間の上の点の種類: 自転車を降りる点と、自転車では通れない点。
type EdgePoint = DismountPoint | Literal["locked", "closed"]
#: 降りる点の種類 → 画面の名前。
_DISMOUNT_NAMES: dict[DismountPoint, str] = {
    "elevator": "エレベーター", "cycle_barrier": BARRIER_VALUES["cycle_barrier"].label, "stile": BARRIER_VALUES["stile"].label}
#: 自転車では通れない点の種類。難所には出さない。
CLOSING_POINTS: tuple[EdgePoint, ...] = ("locked", "closed")
#: 区間の上の点の種類の並び（道路網は種類をこの並びの番号で持つ）。1つの点に降りる点がいくつも当たれば、難所は先のものを言う。
DISMOUNT_POINTS: tuple[EdgePoint, ...] = ("elevator", *CLOSING_POINTS, "cycle_barrier", "stile")
#: 道をふさぐ柵等。鍵のかかったものと同じに、自転車を許すと書いてなければ通れない。
_SHUTTING_BARRIERS = frozenset({"fence", "wall"})
#: 降りる点の、`DISMOUNT_POINTS`での番号 → 種類。
_DISMOUNT_OF_CODE: dict[int, DismountPoint] = {DISMOUNT_POINTS.index(point): point for point in _DISMOUNT_NAMES}
#: 難所に出す長さの下限（km）。短いトンネルは線路や道の下をくぐる所で、短い未舗装は歩道の継ぎ目等で、どちらもすぐ抜ける。
_MIN_KM: dict[HardSpotKind, float] = {"tunnel": 0.05, "slip": 0.05}
#: 同じ種類の難所の間がこの長さ（km）までなら、1つにまとめる。街を見渡す縮尺の地図で印どうしが重なる近さ。
_TOGETHER_KM = 0.1

#: 難所の降りる理由と、画面の名前。
type _Label = tuple[Dismount | None, str]


def dismount_points(tags: Mapping[str, str], conditionals: Conditionals) -> list[EdgePoint]:
    """OSM の点のタグ`tags`（値は前後の空白を落とした小文字）と時間帯つきの値から決まる、当たる全部の点の種類
    （`DISMOUNT_POINTS`）。鍵のかかった柵等と道をふさぐ柵・壁は、自転車を許すと書いてなければ通れない。"""
    barriers = value_members(tags.get(BARRIER_TAG, ""))
    closed_unless_allowed = always_closed({**tags, "access": "no"}, conditionals)
    met: dict[EdgePoint, bool] = {
        "elevator": tags.get("highway") == "elevator",
        "locked": bool(barriers) and tags.get("locked") == "yes" and closed_unless_allowed,
        "closed": bool(barriers) and always_closed(tags, conditionals)
                  or not _SHUTTING_BARRIERS.isdisjoint(barriers) and closed_unless_allowed,
        "cycle_barrier": "cycle_barrier" in barriers,
        "stile": "stile" in barriers,
    }
    return [kind for kind in DISMOUNT_POINTS if met[kind]]


def closing_point_keys(dismount_key: np.ndarray, dismount_kind: np.ndarray) -> np.ndarray:
    """自転車では通れない点（`CLOSING_POINTS`）がある区間の鍵（`domain/road_network.py: edge_key`）。`dismount_key`・`dismount_kind`は
    `domain/road_network.py: RoadNetwork`の同じ名前の欄。"""
    return np.asarray(dismount_key)[np.isin(dismount_kind, [DISMOUNT_POINTS.index(kind) for kind in CLOSING_POINTS])]


def _hazard_of(edge: EdgeSegment, stairs: bool, definitions: RoadClassDefinitions) -> tuple[HardSpotKind | None, _Label]:
    """道`edge`（階段なら`stairs`）の区分で決まる難所の種類（無ければNone）と、降りる理由と区分の名前。いくつも当たれば、降りる・トンネル・転びやすいの順に1つ。"""
    def label_of(*selections: dict[str, list[str]]) -> str | None:
        return next((definitions.classifications[key].classes[value].label for selection in selections
                     for key, class_keys in selection.items() if (value := edge.road_classes.get(key)) in class_keys), None)

    if (carried := label_of(definitions.carrying_classes)) is not None:
        return "walk", ("carry", carried)
    if (walked := label_of(definitions.walking_classes)) is not None:
        return "walk", ("carry" if stairs else None, walked)
    if (tunnel := label_of(definitions.tunnel_classes)) is not None and label_of(definitions.arterial_classes) is not None:
        return "tunnel", (None, tunnel)
    slippery = label_of(definitions.slippery_classes)
    return (None, (None, "")) if slippery is None else ("slip", (None, slippery))


def hard_spots_of(edges: Sequence[EdgeSegment], network: RoadNetwork, rows: np.ndarray, along_km: Sequence[float],
                  definitions: RoadClassDefinitions) -> list[HardSpot]:
    """ルートの道`edges`（道路網の区間の行は`rows`、境の道のりは`along_km`）の難所を、通る順に。"""
    column = network.categorical_ids.index(HIGHWAY)
    highway = CategoricalColumn(network.categorical_codes[rows, column], network.categorical_vocab[column])
    hazards = [_hazard_of(edge, highway.value_at(index) == STEPS_HIGHWAY, definitions) for index, edge in enumerate(edges)]
    # （難所の種類, 点の種類。道ならNone）→ 通る順の（始まりのkm, 終わりのkm, 名前ごとの長さ）。
    found: defaultdict[tuple[HardSpotKind, DismountPoint | None], list[tuple[float, float, dict[_Label, float]]]] = defaultdict(list)
    for kind, run in groupby(range(len(edges)), key=lambda index: hazards[index][0]):
        there = list(run)
        start, end = along_km[there[0]], along_km[there[-1] + 1]
        if kind is not None and end - start >= _MIN_KM.get(kind, 0.0):
            names: dict[_Label, float] = defaultdict(float)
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
            if (code := int(network.dismount_kind[at])) in _DISMOUNT_OF_CODE:
                codes[share] = min(codes.get(share, code), code)
        for share, code in sorted(codes.items()):
            point = _DISMOUNT_OF_CODE[code]
            # 道の始まりにある点は、前の道の終わりで数えている。押して歩く道の上の自転車止めの柵と踏み越し段は、もう降りている。
            if share > 0 and not (point != "elevator" and hazards[index][0] == "walk"):
                km = along_km[index] + (along_km[index + 1] - along_km[index]) * share
                found["walk", point].append((km, km, {(point, _DISMOUNT_NAMES[point]): 0.0}))

    spots = []
    for (kind, _), stretches in found.items():
        together: list[tuple[float, float, dict[_Label, float], bool]] = []
        for start, end, names in stretches:
            if together and start - together[-1][1] <= _TOGETHER_KM:
                first_start, _, before, _ = together[-1]
                together[-1] = (first_start, end, {name: before.get(name, 0.0) + names.get(name, 0.0) for name in before | names}, True)
            else:
                together.append((start, end, names, False))
        for start, end, names, scattered in together:
            dismount, name = max(names, key=names.__getitem__)
            spots.append(HardSpot(kind=kind, dismount=dismount, name=name, scattered=scattered, start_km=start, end_km=end))
    return sorted(spots, key=lambda spot: spot.start_km)

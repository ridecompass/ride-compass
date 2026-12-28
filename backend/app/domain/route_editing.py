"""ルート編集: 今のルートをどう変えるか（要求の`edit`）と、変えたルートに添える値。描いた線が今のルートのどこに当たるかと、
変える前と後の道の対応も、ここで決める。道を選ぶことは持たない（`services/route_editing.py`が、生成と同じ道の選びを呼ぶ）。"""

from collections.abc import Hashable, Sequence
from dataclasses import dataclass
from datetime import datetime
from difflib import SequenceMatcher
from itertools import product
from typing import Annotated, Literal

import numpy as np
from pydantic import Field

from app.domain.map_marks import RideBandMark
from app.domain.route import EvaluatedRoute, RoadSpan, SectionFigures
from app.domain.strict_model import StrictModel

# 要求で受け取るルート1本の道（Edge）の数の上限。1本の候補が数百Edgeで、直しても2本ぶんの長さを超えることはない。
MAX_EDITED_EDGES = 5000
_EdgeIds = Annotated[list[str], Field(min_length=1, max_length=MAX_EDITED_EDGES)]


class MarkedChange(StrictModel):
    """走りたい帯`band`の近くを走る道に替える。`draw`は描いた所だけを、`reverse`は今のルートを逆にたどった帯で全体を。"""

    kind: Literal["draw", "reverse"]
    band: RideBandMark


class RestoreChange(StrictModel):
    """変えた所（`RouteEditResult.changes`の`index`番目）を、元の道へ戻す。"""

    kind: Literal["restore"]
    index: int = Field(ge=0)


class RouteEdit(StrictModel):
    """今のルートへの変更1つ。`base_edge_ids`は、変えた所を数える元のルート（まだ変えていなければ今のルートと同じ）。"""

    edge_ids: _EdgeIds
    base_edge_ids: _EdgeIds
    change: MarkedChange | RestoreChange = Field(discriminator="kind")


def edited_bands(edit: RouteEdit | None) -> tuple[RideBandMark, ...]:
    """変更が道の費用に足す、走りたい帯。"""
    return (edit.change.band,) if edit is not None and isinstance(edit.change, MarkedChange) else ()


@dataclass(frozen=True)
class MatchedRoads:
    """2つの道の並びの、対応する範囲（番号。終わりを含まない）。"""

    same: bool
    before: tuple[int, int]
    after: tuple[int, int]

    def on(self, before_km: np.ndarray, after_km: np.ndarray) -> RoadSpan:
        (a, b), (c, d) = self.before, self.after
        return RoadSpan(same=self.same, before=(before_km[a], before_km[b]), after=(after_km[c], after_km[d]))


def match_roads(before: Sequence[Hashable], after: Sequence[Hashable], after_m: np.ndarray, join_m: float) -> list[MatchedRoads]:
    """2つの道の並びを、端から端まで対応づける。`after_m`は`after`の境ごとの道のり。
    違う所に挟まれた`join_m`より短い同じ道は、離れてまた戻ったと数えず、違う所に含める。"""
    matched: list[MatchedRoads] = []
    for tag, a, b, c, d in SequenceMatcher(None, before, after, autojunk=False).get_opcodes():
        at_end = c == 0 or d == len(after)
        same = tag == "equal" and (at_end or after_m[d] - after_m[c] >= join_m)
        if matched and matched[-1].same == same:
            last = matched.pop()
            a, c = last.before[0], last.after[0]
        matched.append(MatchedRoads(same, (a, b), (c, d)))
    return matched


def place_drawn(ends_m: Sequence[np.ndarray], drawn_m: float, at_m: np.ndarray, closes: bool, same_place_m: float) -> tuple[int, int] | None:
    """描いた線が当たる、今のルートの範囲（道の境の番号）: 線の両端に近い所のうち、ルートの上で一番近い組。`ends_m`は線の始まりと
    終わりからの、道の境ごとの距離。描いた向きは問わない。周回（`closes`）の出発地をまたいで描いた線は1つの範囲に当たらないので、None。"""
    near = [np.flatnonzero(gap <= gap.min() + same_place_m).tolist() for gap in ends_m]
    # 同じ道を行き帰りする所では、行きと帰りの両方が近い。同じ側どうしの組が一番短く、長さが同じなら描いた向きに走る側にする。
    first, last = min(product(*near), key=lambda pair: (round(abs(at_m[pair[1]] - at_m[pair[0]])), pair[0] > pair[1]))
    start, stop = sorted((first, last))
    inside_m = float(at_m[stop] - at_m[start])
    # 出発地をまたぐ側の長さの方が描いた線に近ければ、またいで描いたと読む。
    if closes and abs(at_m[-1] - inside_m - drawn_m) < abs(inside_m - drawn_m):
        return None
    return start, stop


def figures_between(route: EvaluatedRoute, start_km: float, stop_km: float) -> SectionFigures:
    """ルートの一部だけの値。区間の途中で切る所は、その区間の中で均して分ける。"""
    kms = np.cumsum([0.0, *(segment.distance_km for segment in route.segments)])
    clock = [datetime.fromisoformat(segment.estimated_arrival_time).timestamp() for segment in route.segments
             if segment.estimated_arrival_time is not None]
    burden = np.cumsum([0.0, *(segment.penalty.burden_seconds for segment in route.segments)])

    def between(values: Sequence[float] | np.ndarray) -> float:
        return float(np.diff(np.interp((start_km, stop_km), kms, values))[0])

    return SectionFigures(
        distance_km=stop_km - start_km, burden_seconds=between(burden),
        estimated_duration_seconds=between([*clock, clock[0] + route.estimated_duration_seconds]))

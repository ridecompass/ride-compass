"""ルート編集: 今のルートをどう変えるか（要求の`edit`）と、変えたルートに添える値。変える前と
後の道の対応も、ここで決める。道を選ぶことは持たない（`services/route_editing.py`が、生成と同じ道の選びを呼ぶ）。"""

from collections.abc import Callable, Hashable, Sequence
from dataclasses import dataclass
from datetime import datetime
from difflib import SequenceMatcher
from typing import Annotated, Literal

import numpy as np
from pydantic import Field

from app.domain.map_marks import MAX_RIDE_BAND_POINTS, MapMarks, RideBandMark
from app.domain.route import Coordinates, EvaluatedRoute, PointWaypoints, RoadSpan, SectionFigures
from app.domain.strict_model import StrictModel

# 要求で受け取るルート1本の道（Edge）の数の上限。1本の候補が数百Edgeで、直しても2本ぶんの長さを超えることはない。
MAX_EDITED_EDGES = 5000
_EdgeIds = Annotated[list[str], Field(min_length=1, max_length=MAX_EDITED_EDGES)]
# 逆回りで、今のルートを逆にたどる帯の幅（m）。逆に走れない区間（一方通行・上下線が分かれた道）では逆向きの道が並んで別に通るので、
# それが帯に入る幅にする。広げると、並ぶ別の道へも同じように寄り、今の道を逆にたどらなくなる。
REVERSE_BAND_WIDTH_M = 300.0


class SectionChange(StrictModel):
    """今のルートの始まりから`start_km`〜`stop_km`の間を、経由地`waypoints`を順に通り、走りたい帯`bands`の近くを走る道に替える。"""

    kind: Literal["section"]
    start_km: float = Field(ge=0)
    stop_km: float = Field(ge=0)
    waypoints: PointWaypoints
    bands: MapMarks


class ReverseChange(StrictModel):
    """今のルートを逆にたどった帯（`edited_bands`）の近くを走る、逆回りのルートに替える。"""

    kind: Literal["reverse"]


class RestoreChange(StrictModel):
    """変えた所（`RouteEditResult.changes`の`index`番目）を、元の道へ戻す。"""

    kind: Literal["restore"]
    index: int = Field(ge=0)


class KeepChange(StrictModel):
    """道を変えず、今のルートを今の条件で評価し直す。"""

    kind: Literal["keep"]


class RouteEdit(StrictModel):
    """今のルートへの変更1つ。`base_edge_ids`は、変えた所を数える元のルート（まだ変えていなければ今のルートと同じ）。"""

    edge_ids: _EdgeIds
    base_edge_ids: _EdgeIds
    change: SectionChange | ReverseChange | RestoreChange | KeepChange = Field(discriminator="kind")


def edited_bands(edit: RouteEdit, now_line: Callable[[], Sequence[Coordinates]]) -> tuple[RideBandMark, ...]:
    """変更が道の費用に足す、走りたい帯。逆回りは、今のルートの線`now_line()`（走る向きの点の列）を逆にたどる帯で、
    帯が受ける点の数まで等間隔に間引く（始まりと終わりは残す）。線が引けなければ帯を足さない。"""
    match edit.change:
        case SectionChange(bands=bands):
            return tuple(bands)
        case ReverseChange():
            line = now_line()[::-1]
            if len(line) < 2:
                return ()
            picked = np.unique(np.linspace(0, len(line) - 1, MAX_RIDE_BAND_POINTS).round().astype(np.int64))
            return (RideBandMark(kind="ride_band", path=[line[i] for i in picked], width_m=REVERSE_BAND_WIDTH_M),)
    return ()


def edited_points(edit: RouteEdit) -> list[Coordinates]:
    """変更が通るか、近くを走ると利用者が置いた地点（道指定の経由地と描いた帯）。"""
    if not isinstance(change := edit.change, SectionChange):
        return []
    return [*change.waypoints, *(point for band in change.bands for point in band.path)]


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

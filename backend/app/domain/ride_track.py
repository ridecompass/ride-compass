"""走りの記録（端末が走行モードの間に溜め、走り終えに送るもの）の形。

端末は欄の名前を毎点くり返さない詰めた形で送る。点の値は端末が出したままで、止まり・外れ等の解釈は足さない。
"""

from collections.abc import Sequence
from typing import Annotated, Any, Literal
from uuid import UUID

import numpy as np
from pydantic import AwareDatetime, Field, JsonValue, WithJsonSchema

from app.domain.geo import haversine_distance_km_pairs
from app.domain.route import Coordinates
from app.domain.strict_model import StrictModel

#: 1点: 走り始めからのミリ秒・緯度と経度の100万倍・標高の10倍（m）・位置の誤差の10倍（m）・速さの100倍（m/s）・進む向き（度）・
#: 標高の誤差の10倍（m）。端末が出さなかった値は null。
RidePoint = tuple[int, int, int, int | None, int | None, int | None, int | None, int | None]

RideEventKind = Literal["start", "rest", "resume", "reload", "route", "end"]

#: 走りの出来事: 走り始めからのミリ秒・種類・付け足し（`route`のときの替えた先のルートの鍵。ほかは null）。
RideEvent = tuple[Annotated[int, Field(ge=0)], RideEventKind, str | None]


class RideUpload(StrictModel):
    """端末が走り終えに送る、走り1回。`id`は端末が走りを始めたときに作り、送り直しても変わらない。"""

    id: UUID
    started_at: AwareDatetime
    #: 走りを記録した画面の版（frontend のコミット。分からなければ null）。
    app_version: str | None
    device: str
    points: list[RidePoint]
    events: list[RideEvent]
    #: 走りの間に推したルート（鍵 → 候補を受けたまま）。
    routes: dict[str, JsonValue]
    #: 推したルートの鍵ごとの、サーバーが返した生成の条件（受けたまま）。生成した候補だけ（ルート編集で作った・読み込み直して戻した候補には無い）。
    conditions: dict[str, JsonValue]
    #: アプリがそのとき見せた予報（受けたまま）。
    forecasts: list[JsonValue]


# GeoJSONのMultiLineString。走りを休むごとに線を分け、点は RFC 7946 の位置の[経度, 緯度]。
MultiLineStringGeometry = Annotated[
    dict[str, Any],
    WithJsonSchema(
        {
            "type": "object",
            "properties": {
                "type": {"const": "MultiLineString", "type": "string"},
                "coordinates": {
                    "type": "array",
                    "items": {"type": "array", "items": {"type": "array", "items": {"type": "number"}}},
                },
            },
            "required": ["type", "coordinates"],
        }
    ),
]


class RideSummary(StrictModel):
    """自分の走りの一覧の1件。"""

    id: UUID
    started_at: AwareDatetime
    #: 走った線の長さ。休んで途切れた間はつながない。
    distance_m: int
    #: 走り始めから最後の点まで（休んだ時間も含む）。
    duration_s: int


class RiddenRoute(StrictModel):
    """走りで選んでいたルートの、同じ道をもう一度組むのに要る値。"""

    #: 道（Edge）のidの列。走る順。
    edge_ids: list[str]
    origin: Coordinates
    #: 出発地へ戻るルートならNone。
    destination: Coordinates | None


class RideDetail(RideSummary):
    track: MultiLineStringGeometry
    #: 走りの最後に選んでいたルート。ルートを選ばずに走ったならNone。
    route: RiddenRoute | None


def ridden_route(candidate: dict[str, Any]) -> RiddenRoute | None:
    """走りに残した候補`candidate`から、もう一度組むのに要る値を読む。候補は走ったときのアプリの版の形なので、
    ほかの欄は読まない。道のidを持たない候補ならNone。"""
    edge_ids = candidate.get("edge_ids")
    if not edge_ids:
        return None
    line = candidate["geometry"]["coordinates"]
    origin, end = (Coordinates(longitude=point[0], latitude=point[1]) for point in (line[0], line[-1]))
    return RiddenRoute(edge_ids=edge_ids, origin=origin, destination=None if end == origin else end)


def ride_summary(upload: RideUpload, lines: Sequence[Sequence[tuple[float, float]]]) -> RideSummary:
    """走り`upload`の、一覧に出す要約。距離は走った線`lines`（休むごとに分けた線。点は緯度, 経度）の隣り合う点の間の球面距離の和で、
    線と線の間はつながない。かかった時間は走り始めから最後の点まで。どちらも保存する整数（m・秒）へ丸める。"""
    total_km = 0.0
    for line in lines:
        if len(line) < 2:
            continue
        lat, lon = np.asarray(line, dtype=float).T
        total_km += float(haversine_distance_km_pairs(lat[:-1], lon[:-1], lat[1:], lon[1:]).sum())
    return RideSummary(
        id=upload.id,
        started_at=upload.started_at,
        distance_m=round(total_km * 1000),
        duration_s=round(upload.points[-1][0] / 1000) if upload.points else 0,
    )

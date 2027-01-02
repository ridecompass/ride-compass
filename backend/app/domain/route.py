from collections import Counter, defaultdict
from dataclasses import dataclass

from typing import Annotated, Any, Callable, Iterable, Literal, Mapping, Protocol, Sequence

import numpy as np
from pydantic import BeforeValidator, ConfigDict, Field, WithJsonSchema, computed_field
from pydantic_core import PydanticCustomError

from app.domain.attributes import ElevationAttribute
from app.domain.lens_total import lens_values_with_total, round_lens_values
from app.domain.msm_grid import ForecastTime
from app.domain.geo import Latitude, Longitude, length_weighted_mean
from app.domain.gradient import GRADIENT_VALUE_DECIMALS
from app.domain.graph import LeanEdge
from app.domain.road_avoidance import AvoidanceLevel
from app.domain.road_kinds import RoadKind
from app.domain.strict_model import StrictModel
from app.domain.traffic_regulation import RegulationPlace

#: 応答の距離（km）の桁。区間・ビン・候補の距離をこの桁へ丸める。
DISTANCE_KM_DECIMALS = 2
#: 応答の標高（m。獲得標高・区間の端の標高）の桁。
ELEVATION_M_DECIMALS = 1
#: 応答の秒（費用・代償の内訳）の桁。
COST_SECONDS_DECIMALS = 1
#: 応答の道の向き（度）の桁。
ROAD_BEARING_DEG_DECIMALS = 0


# GeoJSONのLineString。点は RFC 7946 の位置で、標高のある点は[経度, 緯度, 標高（m）]、標高の無い点は[経度, 緯度]
# （https://www.rfc-editor.org/rfc/rfc7946 の 3.1.1。標高は点ごとに任意の3つ目）。契約には形を載せるが、検証はしない——数千点の
# 座標を組み立てのたびにたどることになる。形は組み立てる側（`_concat_segment_geometries`・`domain/route_line.py: concat_edge_geometries`）が決める。
LineStringGeometry = Annotated[
    dict[str, Any],
    WithJsonSchema(
        {
            "type": "object",
            "properties": {
                "type": {"const": "LineString", "type": "string"},
                "coordinates": {"type": "array", "items": {"type": "array", "items": {"type": "number"}}},
            },
            "required": ["type", "coordinates"],
        }
    ),
]


class Coordinates(StrictModel):
    latitude: Latitude
    longitude: Longitude


# 経由地（点と道を合わせた）の数の上限。経由地ごとにレグの探索が1本増える。
MAX_WAYPOINTS = 8


def _check_waypoint_count(value: object) -> object:
    if isinstance(value, list) and len(value) > MAX_WAYPOINTS:
        raise PydanticCustomError("route_request", f"経由地は点と道を合わせて{MAX_WAYPOINTS}つまでです。")
    return value


#: 要求が運ぶ点の経由地（通る順）。数の上限は、制約（英語の文を返す）より先に日本語で止める。制約は契約に載せるため残す。
PointWaypoints = Annotated[list[Coordinates], Field(max_length=MAX_WAYPOINTS), BeforeValidator(_check_waypoint_count)]

# 必ず通る道1本の、押した点と見せた線の点の数の上限。
MAX_ROAD_POINTS = 100
MAX_ROAD_LINE_POINTS = 5000


class RoadWaypoint(StrictModel):
    """必ず通る道。押した点`points`（始まり・直した所・終わり）を順に通り、点と点の間は画面に見せた線`line`（引いた向きの順）に沿って走る。"""

    points: list[Coordinates] = Field(min_length=2, max_length=MAX_ROAD_POINTS)
    line: list[Coordinates] = Field(min_length=2, max_length=MAX_ROAD_LINE_POINTS)


#: 道を直すために引いた線の、線から離れていても沿うとみなす幅の上限（m）。
MAX_DRAWN_HALF_M = 200.0


class DrawnLine(StrictModel):
    """必ず通る道を直すために引いた線。`line`（引いた向きの順）から`half_m`の中を、引いた向きに進む道を通らせる。"""

    line: list[Coordinates] = Field(min_length=2, max_length=MAX_ROAD_LINE_POINTS)
    half_m: float = Field(gt=0, le=MAX_DRAWN_HALF_M)


def road_line_reach(points: Sequence[Coordinates], drawn: Sequence[DrawnLine]) -> list[Coordinates]:
    """押した点を道でつなぐとき、始まりの点`points[0]`のほかに探す範囲へ入れる点（押した点と直しの線の点）。"""
    return [*points[1:], *(point for line in drawn for point in line.line)]


class RoadLine(StrictModel):
    """押した点を道でつないだ線。経由地の道（`RoadWaypoint`）の`points`と`line`にそのまま置ける。"""

    # 押した点を寄せた交差点（押した順）。
    points: list[Coordinates]
    # つないだ道の形（走る向きの順）。
    line: list[Coordinates] = Field(max_length=MAX_ROAD_LINE_POINTS)
    length_km: float


#: 経由地1つ。点か、必ず通る道。
Waypoint = Coordinates | RoadWaypoint

#: 要求が運ぶ経由地（通る順）。上限は点と道を合わせた数。
Waypoints = Annotated[list[Waypoint], Field(max_length=MAX_WAYPOINTS), BeforeValidator(_check_waypoint_count)]


def passed_points(waypoints: Sequence[Waypoint]) -> list[Coordinates]:
    """経由地が順に通る点（道は押した点）。"""
    return [point for waypoint in waypoints for point in (waypoint.points if isinstance(waypoint, RoadWaypoint) else [waypoint])]


class RoadClassStretch(StrictModel):
    """区間の中で、道の区分が同じまま続く部分。"""

    distance_km: float
    # 区分の鍵（`domain/route_road_classes.py: SegmentClassReader.values_at`）。どの区分にも入らない道はNone。
    value: str | None


class PenaltyBreakdown(StrictModel):
    """代償の秒の内訳（費目の帳簿の式、`domain/ledger_costs.py`）。走りたい帯に沿う道を通らなければ、
    所要時間・軸ごとの代償・避け方の倍率が増減した秒の和が費用になる（帯の割り引きは内訳に入れない）。

    区間（ルートの線の一片）の内訳は通った道の分に、区間で曲がる所の漕ぎ出しを、その費目（慣性）を持つ軸の秒として足したもの。
    候補の内訳はルート全体の損で、区間の和。軸の名前と帳簿は`GET /api/cost-axes`が持つ。
    """

    # 軸id→代償の秒（つまみ×倍率を掛けたもの）。数える軸だけを持ち（無効の軸は無い）、秒が0の軸も0として持つ。
    axis_seconds: dict[str, float]
    # 避け方の倍率（道の区分ごとの段）が、その道の所要時間から「好む」で下げた秒（0以下）と、「なるべく避ける」で
    # 上乗せした秒（0以上）。
    preferred_seconds: float
    avoided_seconds: float

    @computed_field  # type: ignore[prop-decorator]
    @property
    def total_seconds(self) -> float:
        """代償の秒の和（軸ごとの秒と避け方の秒）。所要時間に足すと、候補の費用になる。好む道を通ると負に
        なりうる。"""
        return round(sum(self.axis_seconds.values(), self.preferred_seconds + self.avoided_seconds), COST_SECONDS_DECIMALS)

    @computed_field  # type: ignore[prop-decorator]
    @property
    def burden_seconds(self) -> float:
        """負担の秒（軸ごとの代償の秒の和）。好む・避けるの秒は、候補を選ぶための補正で道の負担ではない
        ので入れない（好みを変えても、同じ道の負担が変わらない）。画面の「負荷」はこれを出す。"""
        return round(sum(self.axis_seconds.values(), 0.0), COST_SECONDS_DECIMALS)


def seconds_per_km(seconds: np.ndarray | float, length_m: np.ndarray | float) -> np.ndarray:
    """秒（費用・代償）を、1kmあたりにしたもの（数を渡すと0次元の配列）。求まらない要素（長さ0・到達不能）は0。"""
    with np.errstate(invalid="ignore", divide="ignore"):
        per_km = np.asarray(seconds, dtype=float) / (np.asarray(length_m, dtype=float) / 1000.0)
    return np.where(np.isfinite(per_km), per_km, 0.0)


def lens_seconds_per_km(axis_seconds: Mapping[str, float], length_m: float) -> dict[str, float]:
    """区間の、地図のレンズと同じ物差しの量（レンズid→1kmあたりの代償の秒。総合`TOTAL_LENS_ID`は軸の和）を、丸める前の軸ごとの秒と
    長さ（m）から求めて1回だけ丸める（丸めた秒と距離から求めると、短い区間ほどずれる）。避け方の秒は軸の値ではないので
    入れない。"""
    per_km = lens_values_with_total(
        {axis_id: float(seconds_per_km(seconds, length_m)) for axis_id, seconds in axis_seconds.items()}, 0.0)
    return dict(zip(per_km, round_lens_values(list(per_km.values())).tolist(), strict=True))


def penalty_seconds_per_km(burden_seconds: float, length_m: float) -> float:
    """候補全体の1kmあたりの負担の秒（`EvaluatedRoute.penalty_seconds_per_km`）を、つまみと倍率が標準の人の負担の秒と
    長さ（m）から求めて1回だけ丸める。"""
    return float(round_lens_values(seconds_per_km(burden_seconds, length_m)))


class PenaltyParts(Protocol):
    """代償の秒の内訳の値（`PenaltyBreakdown`と、道ごとの区間`EdgeSegment`が持つ）。"""

    @property
    def axis_seconds(self) -> dict[str, float]: ...
    @property
    def preferred_seconds(self) -> float: ...
    @property
    def avoided_seconds(self) -> float: ...


def _summed_axis_seconds(parts: Iterable[PenaltyParts]) -> dict[str, float]:
    """軸ごとの秒の和（丸めない）。"""
    totals: dict[str, float] = defaultdict(float)
    for part in parts:
        for axis_id, seconds in part.axis_seconds.items():
            totals[axis_id] += seconds
    return totals


def merge_penalty_breakdowns(parts: Iterable[PenaltyParts]) -> PenaltyBreakdown:
    """内訳を足し合わせる（秒は足せる）。"""
    present = list(parts)
    return PenaltyBreakdown.model_construct(
        axis_seconds={axis_id: round(seconds, COST_SECONDS_DECIMALS) for axis_id, seconds in _summed_axis_seconds(present).items()},
        preferred_seconds=round(sum(part.preferred_seconds for part in present), COST_SECONDS_DECIMALS),
        avoided_seconds=round(sum(part.avoided_seconds for part in present), COST_SECONDS_DECIMALS),
    )


class AvoidanceStretch(StrictModel):
    """区間の中で、避け方の倍率を決めた行が同じ道をまとめたもの。"""

    # 道の区分の行の鍵（要求の`road_avoidance`の鍵）と、使った段（当たる行の段を組んだ段。その行の段とは限らない）。
    row_key: str
    level: AvoidanceLevel
    distance_km: float
    # 倍率が所要時間から足し引きした秒（好む段は0以下、避ける段は0以上）。
    seconds: float


class RegulationNote(StrictModel):
    """道の並びに当たった、自転車に効く規制1件（文は`domain/regulation_notes.py: regulation_note`）。出どころは配らず、ルートが
    従うかだけを配る。同じ規制でも当たる所（区間・交差点）が違えば別の1件。"""

    model_config = ConfigDict(frozen=True)

    # 規制の種類の名前（例: 「通行止め」）。
    label: str
    # 普通自転車も対象の組の効く時（例: 「月〜金 7:30〜9:00」「いつも」）。
    when: str
    place: RegulationPlace
    # 地図で規制を指す所: 区間を通る間の向きのある規制（一方通行）は区間の真ん中、区間の終わり・曲がる所は交差点。向きを持たない
    # 区間の規制は道の全体に効くので、指す所を持たない（None）。
    latitude: Latitude | None
    longitude: Longitude | None
    # 指す所での規制の向き（北から時計回りの度）。一方通行は走れる向き、区間の終わり・曲がる所は交差点へ入る向き。指す所が無いか、
    # 向きが決まらなければNone。
    bearing_deg: float | None
    # 曲がる所の規制の、曲がってはいけない出る向き（度）。曲がる所でないか、出る区間を持たない当たりはNone。
    exit_bearing_deg: float | None
    # ルートの探索が従う規制か。偽なら、ルートは読まない参考（警察の台帳の写しにだけある規制）。
    followed: bool


class SectionFacts(StrictModel):
    """道の並び（ルートの1区間か、地図で押した道）の、どう走るかによらない事実: 形と標高・勾配・道の区分。ルートの区間の小窓と
    道の小窓は同じ事実を読む（同じ`facts_of_edges`と`merge_section_facts`で作る）。勾配は道を並べた向き（ルートなら走る向き）の符号つき。

    geometryは道の並びの道なり形状（GeoJSON LineString。ルートの区間ならルート全体geometryの部分列）。
    フロントはこれがnullの場合のみ始点・終点の直線で代替描画する。
    """

    geometry: LineStringGeometry | None = None
    # `geometry.coordinates`の点ごとの、ルートの始まりからの道のり（m）。点と同じ並び（RFC 7946 は位置を3つより伸ばさない
    # よう求めるので、点の4つ目にしない）。`geometry`が無ければNone。
    point_distances_m: list[float] | None = None
    # `geometry.coordinates`の点ごとの、前の点からその点までの勾配（%、走る向きの符号つき）。点と同じ並びで、最初の点はNone。
    # 標高が無い所と、標高データの読み違いとして勾配に数えない所もNone。点の標高（丸めた値）から計算し直すと、近い点の間が
    # 端数だけで急に見える。`geometry`が無ければNone。
    point_grades_percent: list[float | None] | None = None
    start_latitude: float
    start_longitude: float
    end_latitude: float
    end_longitude: float
    distance_km: float
    # 区間の続く坂の斜度（%、走る向きの符号つき）。道の一番急な登りと下りから`steepest_signed_percent`が作り、ビンへは
    # `_merge_sustained_gradients`で畳む。値が無ければNone。
    sustained_gradient_percent: float | None = None
    # 区間の平均勾配（%、走る向きの符号つき）。道の平均勾配（区間の標高の表）を、ビンへは`_merge_average_gradients`で
    # 値のある道の距離で重みづけて畳む。値が無ければNone。
    average_gradient_percent: float | None = None
    # 分け方（地図の道の線の層のid）と「公園・水辺」の層のid→区間の始まりから並べた、区分が同じまま続く部分。部分の距離の和は区間の距離と丸めの分だけずれうる。
    road_classes: dict[str, list[RoadClassStretch]]
    # 道の並びに当たった自転車に効く規制（同じものは1つ、道の並びの順）。ルートの区間なら、走る向きに効くものと、ルートが
    # 曲がる所のものだけ（`domain/road_regulation_notes.py: regulation_notes_along`）。
    regulations: list[RegulationNote]


class StopCount(StrictModel):
    """区間にある止まる所の種類1つと、その数。"""

    # 種類の名前（例: 「信号」。`domain/stop_events.py`の`count_label`・`TURN_COUNT_LABEL`）。
    label: str
    count: int


class RouteSegmentDetail(SectionFacts):
    """ルートの1区間（Edge、応答では`SEGMENT_BIN_DISTANCE_KM`ごとのビン）の詳細。道の事実に、ルートで決まるもの（到着予定・代償・
    好む・避ける道・規制の見込み）を足したもの。地図のルートの線の塗りと区間の小窓が読む。"""

    estimated_arrival_time: str
    # 所要時間のうち、区間で止まって待つ秒（停止要因と、区間の道を出るときの曲がる所の待ち）。残りが走る時間。
    wait_seconds: float
    # 区間の代償の秒の内訳。
    penalty: PenaltyBreakdown
    # 区間の、地図のレンズと同じ物差しの量（`lens_seconds_per_km`。区間の遷移の漕ぎ出しも入る）。ルートの線は地図のレンズと同じ段でこれを塗る。
    lens_seconds_per_km: dict[str, float]
    # 避け方の倍率が所要時間から足し引きした道を、倍率を決めた行ごとに（区間の中で最初に通る順）。秒の和は`penalty`の
    # `preferred_seconds`と`avoided_seconds`の和。地図のルートの両脇の線の理由として、区間の小窓が出す。
    avoidance_stretches: list[AvoidanceStretch]
    # 区間の道のどれかで、時刻で変わる交通規制を効くとみなしたか。ルートは着くまでの時間の前後に
    # 安全マージンをみて規制を見込むので、地図（選んだ出発の時刻そのもので塗る）では規制の外に見える道でも、
    # 規制の道として避け方を当てたことがある。区間の小窓がその理由を添える。
    regulation_margin: bool
    # 区間にある止まる所（信号・右左折等）の数を、多い順に（0の種類は無い）。区間の境目の所は、先に通る区間だけが持つ。
    stops: list[StopCount]
    # 区間の中で走る向きに上る高さ（m）。道ごとの獲得標高（標高データの読み違いの間を外したもの）の和で、ルートの
    # `elevation_gain_m`はこの和。値のある道が無ければNone。
    elevation_gain_m: float | None


@dataclass(frozen=True, slots=True)
class EdgeFacts:
    """畳む前の、道（Edge）1本の事実（`facts_of_edges`）。道の並びの数だけ作るので、pydantic のモデルにせず素の値で持ち、検証は畳んだ
    `SectionFacts`でだけ行う。同じ名前のフィールドの意味は`SectionFacts`が書き、ここには名前か形が違うものだけを書く。"""

    geometry: dict | None
    point_distances_m: list[float] | None
    point_grades_percent: list[float | None] | None
    start_latitude: float
    start_longitude: float
    end_latitude: float
    end_longitude: float
    distance_km: float
    # 道の長さ（m、丸めない）。ビンの1kmあたりの値はこれで割る。
    length_m: float
    sustained_gradient_percent: float | None
    average_gradient_percent: float | None
    # 層のid→この道の区分の鍵（区分に入らない道はNone）。道1本の中で区分は変わらない。
    road_classes: dict[str, str | None]
    # この道の規制（`domain/road_regulation_notes.py: regulation_notes_along`）。
    regulations: tuple[RegulationNote, ...]


@dataclass(frozen=True, slots=True)
class EdgeSegment(EdgeFacts):
    """ビンへ畳む前の、ルートの道（Edge）1本の区間。道の事実に、ルートで決まるものを足したもの。応答へは
    `aggregate_segments_into_bins`がビンの`RouteSegmentDetail`にして出す。"""

    estimated_arrival_time: str
    # 止まって待つ秒（`RouteSegmentDetail.wait_seconds`。丸めない）。
    wait_seconds: float
    # 代償の秒の内訳（`PenaltyBreakdown`の同じ名前の値）。
    axis_seconds: dict[str, float]
    preferred_seconds: float
    avoided_seconds: float
    # 避け方の倍率を決めた行の代表の鍵と、組んだ段（どの行にも当たらなければNone）。ビンへは`_merge_avoidance_stretches`で畳む。
    deciding_row: tuple[str, AvoidanceLevel] | None
    # 通ったレグの判定が、この道で時刻で変わる交通規制の組を効くとみなしたか（`domain/timed_regulations.py`）。
    regulation_margin: bool
    # 止まる所の種類の名前 → この道の数（`StopCount`）。
    stops: dict[str, int]
    # 走る向きの獲得標高（m）。値が無ければNone。
    elevation_gain_m: float | None


#: 候補の種類。周回（出発地へ戻る経路。経由地の有無を問わない）・目的地（目的地で終わる経路。経由地の有無を問わない）・
#: 編集（ルート編集で変えた経路）。
RouteKind = Literal["loop", "destination", "edited"]
#: 方位で名付けない候補の名前（`RouteCandidate.direction_label`）。
DESTINATION_ROUTE_NAME = "目的地ルート"
WAYPOINT_LOOP_NAME = "経由地ルート"
EDITED_ROUTE_NAME = "編集したルート"
RIDDEN_ROUTE_NAME = "前に走ったルート"


class RouteTurn(StrictModel):
    """経路が分かれ道で曲がる所。画面が走行中の曲がる所の案内に使う。

    `distance_km`は始点からその点までの道のりで、線の点ごとの道のり（`point_distances_m`）と同じ物差し。
    """

    distance_km: float
    direction: Literal["left", "right", "uturn"]
    latitude: float
    longitude: float
    # その交差点に集まる道のうち、経路が入る道と出る道でないものの、交差点から離れる向き（真北から時計回りの度。昇順）。
    # 交差点から進めない道も入る。曲がる所の絵に、入らない道として描くための値。
    other_road_bearings_deg: list[float]
    # 曲がった先の区間が、自転車を降りて進む（押して歩く・担いで運ぶ）区分か。
    on_foot: bool


#: 難所の種類: 自転車を降りる所（降りて進む道・自転車止めの柵・踏み越し段等）・転びやすい路面・幹線のトンネル。
HardSpotKind = Literal["walk", "slip", "tunnel"]
#: 自転車を降りるか、ほとんど止まって抜ける点の種類。
DismountPoint = Literal["elevator", "cycle_barrier", "stile"]
#: 降りる理由: 降りる点か、自転車を担ぐか押して上げ下げする道（階段等）。
Dismount = DismountPoint | Literal["carry"]


class HardSpot(StrictModel):
    """難所1つか、近い同じ種類の難所のまとまり（`domain/hard_spots.py`）。範囲はルートの始まりからのkm。"""

    kind: HardSpotKind
    # `name`の所で降りる理由。階段でない押して歩く道と、降りない難所ならNone。
    dismount: Dismount | None
    # 画面に出す名前。いくつもの名前がまとまれば、一番長いもの。
    name: str
    # いくつかをまとめたもので、範囲の全部ではなく、その間のところどころにあるか。
    scattered: bool
    # 柵・エレベーター等の1か所だけなら、同じ値。
    start_km: float
    end_km: float


#: ルートの続く範囲（始まりと終わり。ルートの始まりからのkm）。線の点ごとの道のりと同じ物差し。
StretchKm = tuple[float, float]


class RideBandRidden(StrictModel):
    """走りたい帯1本の、ルートが沿って走る所。"""

    # 帯の線の長さ。
    length_km: float
    # 帯の線に沿って描いた向きへ進んだ長さ（同じ所を2回走った分は1回）。
    ridden_km: float
    # ルートの側の、帯に沿って走る範囲（通る順）。
    stretches_km: list[StretchKm]


class RoadKindLength(StrictModel):
    """道の大まかな種類1つと、ルートが通る長さ（`domain/road_kinds.py`）。"""

    kind: RoadKind
    distance_km: float


class EvaluatedRoute(StrictModel):
    """エンジンが評価した1本の経路。並べ終えたあと、id・種類・最速の印を付けて`RouteCandidate`になる。"""

    # エンジンは周回の方位だけを付け、方位を持たない経路は空のまま。`RouteCandidate`になるときに付け直せる。
    direction_label: str
    distance_km: float
    geometry: LineStringGeometry
    # `geometry.coordinates`の点ごとの、ルートの始まりからの道のり（m）。点と同じ並び。区間の始まり・曲がる所・経由地の
    # 道のりも同じ物差し（`domain/route_line.py: concat_edge_geometries`が作る）。
    point_distances_m: list[float]
    elevation_gain_m: float | None
    segments: list[RouteSegmentDetail]
    # 通る順。
    hard_spots: list[HardSpot]
    # 所要時間の見積もり（秒）。区間の走行時間（`domain/cycling_speed.py`の走行モデルが巡航速度と区間の条件から求めた
    # 速度）＋停止の待ち＋ターンの待ち。経路の選び方には使っておらず、表示のためだけに持つ。
    estimated_duration_seconds: float
    # 出発から着くまでに風の予報の最新のrunの終わりから先の（前に出たrunの）風を引いたなら、その終わりの時刻（この時刻から
    # 先の風が前に出たrunのもの）。引いていなければNone。
    wind_previous_run_from: ForecastTime | None
    # 並べ方の値（秒）。探索が最小にした費用そのもの（区間の費用＋曲がる所の費用）。所要時間と内訳（`penalty`）の和に、
    # 丸めの差を除いて等しい。
    cost_seconds: float
    # 候補全体の代償の秒の内訳。
    penalty: PenaltyBreakdown
    # 候補全体の1kmあたりの負担の秒（曲がる所の漕ぎ出しを含むルート全体の負担。`penalty_seconds_per_km`）を、利用者のつまみと倍率を
    # 掛けずに数えたもの——掛けると、負荷を重く見る人には同じ道が重い段の色になる。好む・避けるの秒も
    # 道の負担でないので入れない。候補の帯はこれを`ROUTE_BURDEN_BANDS`の段で塗る。
    penalty_seconds_per_km: float

    # 所要時間の見積もりで、値が欠けて埋めた長さの、距離に対する割合（0〜1。数え方は
    # `domain/leg_costs.py: LegCostComposer.missing_travel_data_share`）。画面が利用者へ知らせる。
    missing_travel_data_share: float
    # 経路を構成するEdge idの列（起点から順）。backendはステートレスのため、ルート編集は今のルートをこのidの列で受け取る。
    # エンジンが経路をEdgeの列として持たない場合は空のまま。
    edge_ids: list[str]
    # 経路が通るNode idの列（起点から順。`edge_ids`より1件多く、`node_ids[i]`が
    # `edge_ids[i]`の始点、末尾が終点）。
    # `edge_ids`が空の候補では空のまま。
    node_ids: list[str]
    # 経路が分かれ道で曲がる所（左折・右折・Uターン）を経路の順に。分かれ道の無い点の曲がりと、浅い分岐で
    # いちばんまっすぐに近い道へ進む所は入れない（`domain/turn_structure.py: turns_along`）。`edge_ids`が空の候補では空のまま。
    turns: list[RouteTurn]
    # 置いた経由地を通る所の始点からの道のり（km）を、置いた順に。線の点ごとの道のり（`point_distances_m`）と同じ物差し。
    # 経路が置いた経由地を1つでも通らなければ空のまま（何番目が何番目の経由地かを崩さないため、一部だけ抜かない）。
    waypoint_distances_km: list[float]
    # 要求の地図に描いた走りたい帯ごとの、沿って走る所（帯の並び。帯が無ければ空）。
    ride_bands: list[RideBandRidden]
    # 避け方の倍率が秒を上乗せした道の続く範囲（通る順）。
    avoided_stretches_km: list[StretchKm]
    # 道の大まかな種類ごとの長さ（通らない種類は無い）。和はルートの長さと丸めの分だけずれうる。
    road_kinds: list[RoadKindLength]
    # 経由地の道ごとの、画面に見せた線から外れた所（一方通行の逆走・通行禁止・途切れ）を近くの道でつないだ数（経由地の道の並び。道が無ければ空）。
    road_joins: list[int]


class CandidateOrder(StrictModel):
    """生成の応答が候補を比べた値。応答はこの値の小さい順に並ぶ。"""

    # 目標距離がある生成ならTrueで、`seconds`は費用を有効距離（余計に走った分を引いた道のり）1kmあたりにした秒（レンズの値と同じ桁へ
    # 丸めたもの）。無い生成と、区間を差し替えて作った経路はFalseで、`seconds`は費用（`cost_seconds`）の合計。
    per_km: bool
    seconds: float


class RoadSpan(StrictModel):
    """2本のルートの、対応する区間（それぞれの始まりからのkm）。逆に回るルートでは、`before`は後ろから前へ並ぶ。"""

    # 同じ道を通るか。違えば、道を足した・外しただけの所は片側の長さが0になる。
    same: bool
    before: tuple[float, float]
    after: tuple[float, float]


class SectionFigures(StrictModel):
    """見比べる範囲だけの値。"""

    distance_km: float
    estimated_duration_seconds: float
    burden_seconds: float


class RouteEditResult(StrictModel):
    """ルート編集で変えたルートに添える、元のルート・今のルートとの対応。"""

    # 元のルートと違う道を通る所（起点に近い順）。
    changes: list[RoadSpan]
    # 今のルートとの対応を、見比べる範囲の端から端まで並べたもの。どの候補も、同じ地点から同じ地点まで。
    spans: list[RoadSpan]
    # その範囲の、今のルートと変えたルートの値。
    before: SectionFigures
    after: SectionFigures


class RouteCandidate(EvaluatedRoute):
    """応答の1本のルート候補。

    生成の応答は、軽い順（`order`の小さい順）に並ぶ。
    """

    # 応答の中で一意のid・種類・最速の印は、並べ終えた最後に`services/route_generator.py: _label`だけが付ける。
    # エンジンが組み立てる時点（`EvaluatedRoute`）では並びも種類も決まっていない。
    id: str
    # 終点が出発地なら`loop`、ほかの所なら`destination`、ルート編集で変えた経路は`edited`。
    kind: RouteKind
    # 目的別の一番の印。1本にいくつ付いてもよい。
    # 軽い: 単位コスト（目標距離があれば有効距離あたりの費用、無ければ費用）が最小。
    is_lightest: bool
    # 近い: 目標距離との差が最小（目標距離があるときだけ付く）。
    is_closest: bool
    # 最速: 所要時間が最短。
    is_fastest: bool
    # 負荷: 負荷が最小。
    is_least_burden: bool
    # 最短: 距離が最短（目標距離が無いときだけ付く）。
    is_shortest: bool
    # 並べた値と、その単位。
    order: CandidateOrder
    # 探索が区間を切り出した道路網の世代（`RoadNetwork.revision`）。`edge_ids`がどの版の道路網の区間かを、後から照らすときに
    # 分ける。候補を組み立てる途中はNoneで、候補を返す生成の入口が付ける。
    network_revision: int | None = None
    # ルート編集で変えたルートだけが持つ。
    edit: RouteEditResult | None = None


def along_route_km(point_distances_m: list[float], offsets: list[int]) -> list[float]:
    """始点から、並んだEdgeそれぞれの始まりまでの道のり（km）と、末尾に終わりまでの道のり。線の点ごとの道のり
    （`domain/route_line.py: concat_edge_geometries`）をEdgeの境界の点で読むので、線の点と同じ物差しになる（区間の始まり・曲がる所・経由地の
    道のりがこれを読む）。線に点が無ければ0。"""
    return [point_distances_m[offset] / 1000 if point_distances_m else 0.0 for offset in offsets]


def marked_stretches_km(marked: Iterable[bool], along_km: Sequence[float]) -> list[StretchKm]:
    """並んだEdgeのうち印`marked`のあるものの、続く範囲。`along_km`は`along_route_km`の境の道のり。"""
    stretches: list[StretchKm] = []
    for index, on in enumerate(marked):
        if not on:
            continue
        start, end = along_km[index], along_km[index + 1]
        stretches.append((stretches.pop()[0] if stretches and stretches[-1][1] == start else start, end))
    return stretches


# エンジンが返すsegmentsはEdge単位（交差点間）でAPIペイロード・フロント描画コストが
# 嵩むため、この距離単位へ集約してから返す。
SEGMENT_BIN_DISTANCE_KM = 0.5


def route_bin_slices(distances_km: Sequence[float]) -> list[slice]:
    """連続する区間（距離km）を、累積距離が`SEGMENT_BIN_DISTANCE_KM`に達するごとに切ったビンの添字の範囲。最後のビンは
    `SEGMENT_BIN_DISTANCE_KM`未満でも単独で残す（切り捨てると経路全体の距離が合わなくなる）。"""
    slices: list[slice] = []
    start = 0
    current_bin_distance = 0.0
    for index, distance_km in enumerate(distances_km):
        current_bin_distance += distance_km
        if current_bin_distance >= SEGMENT_BIN_DISTANCE_KM:
            slices.append(slice(start, index + 1))
            start = index + 1
            current_bin_distance = 0.0
    if start < len(distances_km):
        slices.append(slice(start, len(distances_km)))
    return slices


def aggregate_segments_into_bins(segments: list[EdgeSegment], slices: Sequence[slice]) -> list[RouteSegmentDetail]:
    """連続するEdge単位の区間を、ビン（`route_bin_slices`）ごとに1件の`RouteSegmentDetail`へ集約する。

    値の性質ごとに畳み方が違う（`BIN_FIELD_MERGERS`）: 平均勾配は距離加重平均（値がNoneの区間は除外し、残りの距離で
    再正規化）、代償の秒は和、位置はビンの始点・終点、距離は合計、geometryは隣接区間の境界点を重複させずに連結する。
    """
    return [_merge_segment_bin(segments[chunk]) for chunk in slices]


def merge_shared_point(coordinates: list[list[float]], points: list[list[float]]) -> int:
    """`points`をつなぐ前に、先頭の点が`coordinates`の終点と同じ位置（経度・緯度で比べる。境界の点は前後の道で標高が違いうる）
    なら1つの点にまとめ、`points`の先頭から飛ばす点の数（1）を返す。違えば0。まとめた点は終点のままにするが、終点が標高を
    持たず先頭の点が持つなら先頭の点に替える——標高の無い道から標高のある道へ移る境目で、次の道の始まりの標高が抜けないように。"""
    if not (coordinates and points) or coordinates[-1][:2] != points[0][:2]:
        return 0
    if len(coordinates[-1]) < len(points[0]):
        coordinates[-1] = points[0]
    return 1


def _concat_segment_lines(segments: Sequence[EdgeFacts]) -> tuple[list[list[float]], list[float], list[float | None]]:
    """区間の線の点と、点ごとの道のりと勾配を、境界の点を重ねずにつなぐ。"""
    coordinates: list[list[float]] = []
    distances: list[float] = []
    grades: list[float | None] = []
    for segment in segments:
        if segment.geometry is None or segment.point_distances_m is None or segment.point_grades_percent is None:
            continue
        skip = merge_shared_point(coordinates, segment.geometry["coordinates"])
        coordinates.extend(segment.geometry["coordinates"][skip:])
        distances.extend(segment.point_distances_m[skip:])
        grades.extend(segment.point_grades_percent[skip:])
    return coordinates, distances, grades


def _concat_segment_geometries(segments: Sequence[EdgeFacts]) -> dict | None:
    coordinates, _, _ = _concat_segment_lines(segments)
    return {"type": "LineString", "coordinates": coordinates} if len(coordinates) >= 2 else None


def _concat_segment_point_distances(segments: Sequence[EdgeFacts]) -> list[float] | None:
    coordinates, distances, _ = _concat_segment_lines(segments)
    return distances if len(coordinates) >= 2 else None


def _concat_segment_point_grades(segments: Sequence[EdgeFacts]) -> list[float | None] | None:
    coordinates, _, grades = _concat_segment_lines(segments)
    return grades if len(coordinates) >= 2 else None



def _summed_km(distances: Iterable[float]) -> float:
    """区間の距離（km）の和を、区間の`distance_km`と同じ桁へ丸めた値。ビンの距離はこれ1本で作る。"""
    return round(sum(distances), DISTANCE_KM_DECIMALS)


def _merge_road_classes(segments: Sequence[EdgeFacts]) -> dict[str, list[RoadClassStretch]]:
    """区間の並びの道の区分を、レイヤごとにつなぐ。距離0の区間を落とし、隣どうしで値が同じ区間は1つにまとめる。"""
    merged: dict[str, list[RoadClassStretch]] = {}
    for layer in segments[0].road_classes:
        runs: list[tuple[str | None, list[float]]] = []
        for segment in (segment for segment in segments if segment.distance_km > 0):
            value = segment.road_classes[layer]
            if runs and runs[-1][0] == value:
                runs[-1][1].append(segment.distance_km)
            else:
                runs.append((value, [segment.distance_km]))
        merged[layer] = [RoadClassStretch(distance_km=_summed_km(distances), value=value) for value, distances in runs]
    return merged


def steepest_signed_percent(elevation: ElevationAttribute | None) -> float | None:
    """道1本の続く坂の斜度（%、走る向きの符号つき）。一番急な登りと一番急な下りのうち急なほうで、下りは負の値、同じ急さなら登り、
    どちらも無ければ0（-0にしない）。区間の中で計算し直さず道の値（区間の標高の表）から出す。
    値が無ければNone。"""
    if elevation is None or elevation.steepest_gain_percent is None or elevation.steepest_loss_percent is None:
        return None
    if elevation.steepest_gain_percent >= elevation.steepest_loss_percent:
        return round(elevation.steepest_gain_percent, GRADIENT_VALUE_DECIMALS)
    return round(-elevation.steepest_loss_percent, GRADIENT_VALUE_DECIMALS) + 0.0  # 丸めて-0になった値を0にする


def _merge_avoidance_stretches(segments: Sequence[EdgeSegment]) -> list[AvoidanceStretch]:
    """区間の並びの、避け方の倍率が秒を足し引きした道を、倍率を決めた行ごとに長さと秒を足して畳む（区間で最初に通る順）。"""
    merged: dict[tuple[str, AvoidanceLevel], tuple[list[float], list[float]]] = {}
    for segment in segments:
        seconds = segment.preferred_seconds + segment.avoided_seconds
        if segment.deciding_row is None or seconds == 0:
            continue
        distances, parts = merged.setdefault(segment.deciding_row, ([], []))
        distances.append(segment.distance_km)
        parts.append(seconds)
    return [AvoidanceStretch(row_key=key, level=level, distance_km=_summed_km(distances),
                             seconds=round(sum(parts), COST_SECONDS_DECIMALS))
            for (key, level), (distances, parts) in merged.items()]


def _merge_stops(segments: Sequence[EdgeSegment]) -> list[StopCount]:
    """区間の並びの止まる所を種類ごとに足し、多い順に並べる。"""
    total: Counter[str] = Counter()
    for segment in segments:
        total.update(segment.stops)
    return [StopCount(label=label, count=count) for label, count in total.most_common() if count > 0]


def _merge_sustained_gradients(segments: Sequence[EdgeFacts]) -> float | None:
    """区間の続く坂の斜度をビンへ畳む。登りと下りを通して一番急なもの（同じ急さなら登り）。値が無ければNone。"""
    values = [segment.sustained_gradient_percent for segment in segments if segment.sustained_gradient_percent is not None]
    return max(values, key=lambda value: (abs(value), value), default=None)


def _merge_average_gradients(segments: Sequence[EdgeFacts]) -> float | None:
    """区間の平均勾配をビンへ畳む。値のある区間の平均勾配を、その区間の距離で重みづけた平均（-0にしない）。
    値のある区間が無ければNone。"""
    mean = length_weighted_mean(
        np.array([np.nan if s.average_gradient_percent is None else s.average_gradient_percent for s in segments]),
        np.array([s.distance_km for s in segments]))
    return None if mean is None else round(mean, GRADIENT_VALUE_DECIMALS) + 0.0


def _merge_regulations(segments: Sequence[EdgeFacts]) -> list[RegulationNote]:
    """道の並びの規制（同じものは1つ、道の並びの順）。区間を通る間の指す所のある規制（一方通行）は続く区間ごとに当たり、区間ごとに
    指す所が違うので、種類と効く時とルートが従うかが同じものが続けて当たる区間の塊を1つにし、塊の真ん中の区間のものの指す所を使う。間を置いてまた
    当たれば別の塊。ルートが従う規制と参考の規制の両方にある規制（ルートが従うかのほかが同じもの）は、ルートが従う1件にする。出どころごとに
    当たる区間の範囲はずれうるので、参考の塊は、どこか1つの区間でルートが従う同じ規制と重なれば、塊ごとルートが従う側にまとめる。"""
    runs: list[list[RegulationNote]] = []
    seen: set[RegulationNote] = set()
    open_runs: dict[tuple[str, str, bool], list[RegulationNote]] = {}
    covered: set[int] = set()
    for segment in segments:
        continued: dict[tuple[str, str, bool], list[RegulationNote]] = {}
        here = set(segment.regulations)
        for note in segment.regulations:
            if note.place is not RegulationPlace.EDGE or note.latitude is None:
                if note not in seen:
                    seen.add(note)
                    runs.append([note])
                continue
            key = (note.label, note.when, note.followed)
            if key not in continued:
                run = open_runs.get(key)
                if run is None:
                    run = []
                    runs.append(run)
                run.append(note)
                continued[key] = run
            if not note.followed and note.model_copy(update={"followed": True}) in here:
                covered.add(id(continued[key]))
        open_runs = continued
    notes = [run[len(run) // 2] for run in runs if id(run) not in covered]
    followed = {note for note in notes if note.followed}
    return [note for note in notes if note.followed or note.model_copy(update={"followed": True}) not in followed]


#: 道の事実のフィールドと、道の並びからその値を作る畳み方。`merge_section_facts`はこの表だけから道の事実を組み立てる。
FACT_FIELD_MERGERS: dict[str, Callable[[Sequence[EdgeFacts]], object]] = {
    "geometry": _concat_segment_geometries,
    "point_distances_m": _concat_segment_point_distances,
    "point_grades_percent": _concat_segment_point_grades,
    "start_latitude": lambda segments: segments[0].start_latitude,
    "start_longitude": lambda segments: segments[0].start_longitude,
    "end_latitude": lambda segments: segments[-1].end_latitude,
    "end_longitude": lambda segments: segments[-1].end_longitude,
    "distance_km": lambda segments: _summed_km(segment.distance_km for segment in segments),
    "sustained_gradient_percent": _merge_sustained_gradients,
    "average_gradient_percent": _merge_average_gradients,
    "road_classes": _merge_road_classes,
    "regulations": _merge_regulations,
}

#: ビンのフィールドと、ビンに入る区間の並びからその値を作る畳み方。`_merge_segment_bin`はこの表だけからビンを組み立てる。
BIN_FIELD_MERGERS: dict[str, Callable[[Sequence[EdgeSegment]], object]] = {
    **FACT_FIELD_MERGERS,
    "estimated_arrival_time": lambda segments: segments[0].estimated_arrival_time,
    "wait_seconds": lambda segments: round(sum(segment.wait_seconds for segment in segments), COST_SECONDS_DECIMALS),
    "avoidance_stretches": _merge_avoidance_stretches,
    "regulation_margin": lambda segments: any(segment.regulation_margin for segment in segments),
    "stops": _merge_stops,
    "elevation_gain_m": lambda segments: elevation_gain(segment.elevation_gain_m for segment in segments),
    "penalty": lambda segments: merge_penalty_breakdowns(segments),
    "lens_seconds_per_km": lambda segments: lens_seconds_per_km(
        _summed_axis_seconds(segments), sum(segment.length_m for segment in segments)),
}


def _merge_segment_bin(segments: list[EdgeSegment]) -> RouteSegmentDetail:
    """ビンを組み立てて検証する。"""
    return RouteSegmentDetail.model_validate({name: merge(segments) for name, merge in BIN_FIELD_MERGERS.items()})


def merge_section_facts(edges: Sequence[EdgeFacts]) -> SectionFacts:
    """道の並びの事実を1つに畳んで検証する。"""
    return SectionFacts.model_validate({name: merge(edges) for name, merge in FACT_FIELD_MERGERS.items()})


def _counted_grade(grade: float | None, steepest: float | None) -> float | None:
    """表示の桁の勾配（%）。道の続く坂の最大（`steepest_signed_percent`。表示の桁に丸めた値）より1目盛りを超えて急な間は、最大を
    求めるときに標高データの読み違いとして外した間なのでNone。"""
    if grade is None or steepest is None or abs(grade) > abs(steepest) + 10 ** -GRADIENT_VALUE_DECIMALS:
        return None
    return round(grade, GRADIENT_VALUE_DECIMALS) + 0.0  # 丸めて-0になった値を0にする


def facts_of_edges(
    edges: list[LeanEdge],
    line: tuple[list[list[float]], list[float], list[int], list[float | None]],
    elevation: Sequence[ElevationAttribute | None],
    road_classes: Sequence[dict[str, str | None]],
    regulations: Sequence[tuple[RegulationNote, ...]],
) -> list[EdgeFacts]:
    """道の並び`edges`の、道1本ずつの事実。線と点ごとの道のり・勾配は、並び全体の線（`line`は`domain/route_line.py: concat_edge_geometries`の点・道のり・
    道の境界の位置・勾配）から道の境界で切り出す——別に組むと、道と全体の点がずれる。`elevation`（標高属性）と`road_classes`
    （層のid→区分）と`regulations`（`domain/road_regulation_notes.py: regulation_notes_along`）は道の並びと同じ並び。"""
    coordinates, point_distances_m, offsets, point_grades = line
    facts = []
    for index, edge in enumerate(edges):
        # 2点未満の道は形状にならないためNone（フロントは始点・終点の直線で代替描画する）。
        cut = slice(offsets[index], offsets[index + 1] + 1)
        points = coordinates[cut]
        attribute = elevation[index]
        steepest = steepest_signed_percent(attribute)
        facts.append(EdgeFacts(
            geometry={"type": "LineString", "coordinates": points} if len(points) >= 2 else None,
            point_distances_m=point_distances_m[cut] if len(points) >= 2 else None,
            # 最初の点の勾配は、手前の道のもの。
            point_grades_percent=[None, *(_counted_grade(grade, steepest) for grade in point_grades[cut][1:])]
            if len(points) >= 2 else None,
            start_latitude=edge.geometry[0][0],
            start_longitude=edge.geometry[0][1],
            end_latitude=edge.geometry[-1][0],
            end_longitude=edge.geometry[-1][1],
            distance_km=round(edge.distance_m / 1000, DISTANCE_KM_DECIMALS),
            length_m=edge.distance_m,
            sustained_gradient_percent=steepest,
            average_gradient_percent=attribute.average_grade if attribute else None,
            road_classes=road_classes[index],
            regulations=regulations[index],
        ))
    return facts


def elevation_gain(gains: Iterable[float | None]) -> float | None:
    """区間ごとの登り（m、Noneは標高が無い）の和（`ELEVATION_M_DECIMALS`の桁）。値が1つも無ければNone（0mと「標高が取れなかった」
    を分ける）。"""
    known = [gain for gain in gains if gain is not None]
    return round(sum(known), ELEVATION_M_DECIMALS) if known else None

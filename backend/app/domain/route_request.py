"""ルート生成の要求が受け付ける値の範囲と、その外れを知らせる文。

範囲は要求の検証（`api/routers/routes.py: RouteGenerateRequest`。巡航速度は地図の入口も）と、画面が操作を
止める上限（生成物`route-generate-config.json`）の両方がここから読む。
"""

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Annotated

from pydantic import Field
from pydantic_core import PydanticCustomError

from app.domain.cost_preference import CostPreference
from app.domain.geo import haversine_distance_km
from app.domain.map_marks import RideBandMark
from app.domain.model_settings import ModelSettings
from app.domain.road_avoidance import AvoidanceLevel
from app.domain.route import Coordinates, RoadWaypoint, Waypoint, passed_points
from app.domain.route_editing import RouteEdit

# ルート生成距離の上限（km）。上限が無いと探索の範囲が際限なく広がり、道路網の読み込みが
# 長時間止まりうる。30km規模までの検証実績に余裕を見た値。探す範囲に入れる点（経由地・目的地・ルート編集の走りたい所・
# 必ず通る道の押した所と線）は、始まりの点からこの距離の中に置く。
MAX_ROUTE_DISTANCE_KM = 100
# 返す候補数の画面の既定値と、要求の`max_routes`の下限・上限。
DEFAULT_MAX_ROUTES = 8
MIN_ROUTES = 1
MAX_ROUTES = 15
# 仮定巡航速度（km/h）の画面の既定値と、要求が受け付ける下限・上限。区間ごとの推定到達時刻と、風の追加負荷
# （風を受ける走行速度）の算出に使う。風・勾配に依存しない一律の定数として扱うことが
# 前提——速度を風で可変にすると「時刻の算出に速度が要り、速度が風（時刻依存）に影響される」循環が生まれる。
ASSUMED_SPEED_KMH = 20.0
MIN_ASSUMED_SPEED_KMH = 5.0
MAX_ASSUMED_SPEED_KMH = 60.0
# 巡航速度の値の範囲。速度を受けるどの入口（ルート生成・地図の配信）もこの型で書く。範囲の検査は
# NaN・無限大も断る。
AssumedSpeedKmh = Annotated[float, Field(ge=MIN_ASSUMED_SPEED_KMH, le=MAX_ASSUMED_SPEED_KMH)]


def _request_error(message: str) -> PydanticCustomError:
    """要求の誤り。文は画面の結果欄へそのまま出るので、利用者が読める日本語で書く
    （`ValueError`は「Value error, 」の前置きが付いて返る）。"""
    return PydanticCustomError("route_request", message)


#: 範囲の外の点を断る文。どの点を置く操作で断ったかを、その操作の言葉で書く。
PLACED_POINTS_TOO_FAR = f"経由地・目的地は出発地から{MAX_ROUTE_DISTANCE_KM}km以内に置いてください。"
EDITED_POINTS_TOO_FAR = f"ルート編集の経由地と走りたい所は、出発地から{MAX_ROUTE_DISTANCE_KM}km以内に置いてください。"
ROAD_LINE_POINTS_TOO_FAR = f"必ず通る道は、最初に押した所から{MAX_ROUTE_DISTANCE_KM}km以内で押すか線を引いてください。"


def check_points_within_reach(start: Coordinates, points: Iterable[Coordinates], refusal: str) -> None:
    """`points`のどれかが`start`から上限より遠ければ、文`refusal`で断る。"""
    if max((haversine_distance_km(start, point) for point in points), default=0.0) > MAX_ROUTE_DISTANCE_KM:
        raise _request_error(refusal)


#: 距離も経由地も無く、終点が出発地と同じ要求（目的地を置かない・目的地が出発地へ寄る）を断る文。目的地が出発地へ寄るかは
#: 道路網に寄せるまで分からないので、要求の検証（`nothing_to_generate_error`）が断れなかった分は生成が同じ文で断る。
NOTHING_TO_GENERATE = "距離か、経由地・目的地を指定してください。"


def nothing_to_generate_error() -> PydanticCustomError:
    """出発地だけで、距離も経由地・目的地も無い要求の誤り。"""
    return _request_error(NOTHING_TO_GENERATE)


@dataclass(frozen=True)
class FixedPoints:
    """出発地のあとに順に通る、置いた点の並び。経由地を置いた順に通り、目的地（無ければ出発地）で終わる。"""

    waypoints: list[Waypoint]
    destination: Coordinates | None

    @property
    def passed(self) -> list[Coordinates]:
        """置いた点を通る順に（経由地のあとに目的地。道は押した点）。"""
        return [*passed_points(self.waypoints), *([self.destination] if self.destination is not None else [])]

    @property
    def placed(self) -> list[Coordinates]:
        """置いた点と、道の線の点。どれも探す範囲に入れる。"""
        return [*self.passed, *(point for waypoint in self.waypoints if isinstance(waypoint, RoadWaypoint) for point in waypoint.line)]


def check_edited_waypoints(points: FixedPoints) -> None:
    """ルート編集の経由地は点だけ。"""
    if any(isinstance(waypoint, RoadWaypoint) for waypoint in points.waypoints):
        raise _request_error("ルート編集では、道を経由地にできません。")


@dataclass(frozen=True)
class DistanceTarget:
    """置いた点を順に通り、全長が目標に合う候補を探す（距離あり）。"""

    distance_km: float
    points: FixedPoints


@dataclass(frozen=True)
class NoDistanceTarget:
    """置いた点を順に通り、終点へ良い道で向かう候補を探す（距離なし）。"""

    points: FixedPoints


@dataclass(frozen=True)
class EditTarget:
    """今のルートを1か所変える。`points`の経由地は、変えたあとのルートが通る順に並べる。"""

    points: FixedPoints
    edit: RouteEdit
    # 元のルートを1kmあたりで並べた生成の目標距離。あれば、変えたルートを同じ物差しで並べる。無ければ費用の合計で並べる。
    distance_km: float | None


# 検証を通った要求が何を生成するか。長さの指定があるかは要求の検証がここで1回だけ選び、生成は型だけを見る。
# 距離はどの型でも全長の目標で、置いた点の有無で意味を変えない。
RouteTarget = DistanceTarget | NoDistanceTarget | EditTarget


@dataclass(frozen=True)
class RequestedConditions:
    """要求が指定した評価条件。Noneは省略で、既定はエンジンを組む側（`services/route_generation_setup.py:
    assemble_route_generation_setup`）が決める。"""

    cost_preference: CostPreference
    # 避け方を選べる行→段（`domain/road_avoidance.py: resolve_road_avoidance`が今の行へ揃える）。
    road_avoidance: Mapping[str, AvoidanceLevel]
    assumed_speed_kmh: float
    # 地図に描いた印（今は走りたい帯だけ。要求の並び）。
    map_marks: tuple[RideBandMark, ...]
    # 生成が読む較正値・区分・軸の定義の写し。生成の間はこれだけを読み、管理APIが書いた全体を読み直さない。
    settings: ModelSettings

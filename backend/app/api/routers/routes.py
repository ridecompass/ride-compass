import asyncio
from functools import partial
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import Field, PrivateAttr, field_validator, model_validator

from app.domain.time_zone import as_jst
from app.api.dependencies import (
    RouteGenerationSetupOpener,
    get_generation_runner,
    get_generation_slots,
    get_route_generation_setup_opener,
)
from app.api.failure_replies import failure_reply
from app.api.cost_preference_request import CostPreferenceRequest
from app.api.rate_limit import client_id, enforce_rate_limit
from app.config import settings
from app.domain.route_request import (
    MAX_ROUTE_DISTANCE_KM,
    MAX_ROUTES,
    MIN_ROUTES,
    AssumedSpeedKmh,
    DistanceTarget,
    EDITED_POINTS_TOO_FAR,
    EditTarget,
    FixedPoints,
    NoDistanceTarget,
    PLACED_POINTS_TOO_FAR,
    ROAD_LINE_POINTS_TOO_FAR,
    RequestedConditions,
    RouteTarget,
    check_edited_waypoints,
    check_points_within_reach,
    nothing_to_generate_error,
)
from app.domain.map_marks import MapMarks
from app.domain.geo import Latitude, Longitude
from app.domain.errors import GENERATION_BUSY_MESSAGE, SequelExpiredError
from app.domain.cost_preference import CostPreference
from app.domain.model_settings import current_model_settings
from app.domain.route import MAX_ROAD_POINTS, Coordinates, DrawnLine, RoadLine, Waypoints, road_line_reach
from app.domain.no_route_reasons import RoadLineRefusal
from app.domain.route_editing import RouteEdit, edited_points
from app.infrastructure import job_registry
from app.infrastructure.debug_log import record_rate_limit_rejection
from app.services.generation_slots import GenerationSlots
from app.services.generation_process import GenerationRunner
from app.services.route_generation_setup import connect_road_line
from app.services.route_generation_job import (
    RoadAvoidanceOverride,
    RouteGenerateResponse,
    admit_route_generation,
    generate_route_response,
)
from app.domain.strict_model import StrictModel

router = APIRouter()

# 道をつなぐ口の同時実行の上限。埋まっていれば待たせず混み合いで断る（押し直せば済み、待たせると押した順と線がずれる）。
_road_line_semaphore = asyncio.Semaphore(settings.road_line_max_concurrent)


class RouteGenerateRequest(CostPreferenceRequest):
    latitude: Latitude
    longitude: Longitude
    # 全長の目標距離（±目標に較正値`search.distance_tolerance_ratio`を掛けた長さ）。経由地・目的地を置いても同じ意味で、省略すると全長の目標を置かない
    # （置いた点へ良い道で向かう）。
    distance_km: float | None = Field(default=None, gt=0, le=MAX_ROUTE_DISTANCE_KM)
    # 道の区分ごとの避け方。
    road_avoidance: RoadAvoidanceOverride
    # 返す候補の上限件数。距離があれば距離フィルタ合格の候補を試した順にこの件数、距離が無ければ
    # 最後の区間の代わりの道をこの件数まで返す。下限・上限と画面の既定値はOpenAPI生成物
    # （route-generate-config.json）経由でフロントへ渡す唯一の情報源にする。
    max_routes: int = Field(ge=MIN_ROUTES, le=MAX_ROUTES)
    # 仮定巡航速度（km/h）。各区間の通過予定時刻（探索時の風の時刻選択）・到達予想時刻の
    # 算出に使う。範囲と画面の既定値はOpenAPI生成物（route-generate-config.json）経由でフロントへ
    # 渡す唯一の情報源にする。
    assumed_speed_kmh: AssumedSpeedKmh
    # ユーザーが地図上で指定した経由地（起点→経由地1→...→終点の順に通る）。
    waypoints: Waypoints | None = None
    # 指定時は目的地で終わる（無ければ起点で終わる周回。目的地が起点と同じ道路のNodeへ寄るときも周回）。
    destination: Coordinates | None = None
    # 出発時刻。風の時間変化評価（レグごとの通過予測時刻）の起点になる。naive値はJSTとして扱い、JSTの時刻にして持つ。
    start_time: datetime
    # ルート編集: 今のルートを1か所変えた候補を、`max_routes`本まで返す。`waypoints`は変えたあとのルートが通る順に並べ、`distance_km`は使わない。
    edit: RouteEdit | None = None
    # 地図に描いた印（今は走りたい帯だけ）。帯は通る点にならず、沿う道の所要時間を割り引いて数える
    # （`domain/map_marks.py`）。
    map_marks: MapMarks | None = None

    @field_validator("start_time")
    @classmethod
    def _start_time_in_jst(cls, value: datetime) -> datetime:
        return as_jst(value)

    _target: RouteTarget = PrivateAttr()

    @model_validator(mode="after")
    def _resolve_target(self) -> "RouteGenerateRequest":
        # 長さの指定がある生成か無い生成かを選ぶのはここだけで、距離の有無だけで選ぶ。
        fixed = FixedPoints(waypoints=self.waypoints or [], destination=self.destination)
        points = fixed.placed
        origin = Coordinates(latitude=self.latitude, longitude=self.longitude)
        check_points_within_reach(origin, points, PLACED_POINTS_TOO_FAR)
        if self.edit is not None:
            check_edited_waypoints(fixed)
            check_points_within_reach(origin, edited_points(self.edit), EDITED_POINTS_TOO_FAR)
            self._target = EditTarget(points=fixed, edit=self.edit)
        elif self.distance_km is not None:
            self._target = DistanceTarget(distance_km=self.distance_km, points=fixed)
        elif points:
            self._target = NoDistanceTarget(points=fixed)
        else:
            raise nothing_to_generate_error()
        return self

    @property
    def target(self) -> RouteTarget:
        """検証を通った要求が何を生成するか（距離あり・距離なし・今のルートの変更）。"""
        return self._target


class RouteGenerateJobCreatedResponse(StrictModel):
    """`POST /api/routes/generate`の応答。

    生成は数秒〜数十秒かかる（探索範囲が広いほど長い）ため、ブラウザのfetchを塞がないよう
    バックグラウンドジョブで走らせ、この応答は即座に返る。結果は`GET /api/routes/generate/
    {job_id}`をポーリングして取得する。
    """

    job_id: str


class RouteGenerateJobPending(StrictModel):
    status: Literal["queued", "running"]
    # 今切り上げれば（`POST /api/routes/generate/{job_id}/finish`）見せられるルートの本数。まだそろっていなければNone。
    showable_routes: int | None


class RouteGenerateJobDone(StrictModel):
    status: Literal["done"] = "done"
    result: RouteGenerateResponse


class RouteGenerateJobFailed(StrictModel):
    status: Literal["failed"] = "failed"
    error: str
    # 続きのジョブ（`POST /api/routes/generate/{job_id}/more`）が、続きの材料をもう使えずに失敗したか（道路網・道の重さが材料を作った時と
    # 変わった）。Trueなら、同じ生成からは続けて探せない。
    sequel_lost: bool


# ジョブの状態。結果は完了のときだけ、失敗の理由は失敗のときだけ在る。
RouteGenerateJobStatusResponse = Annotated[
    RouteGenerateJobPending | RouteGenerateJobDone | RouteGenerateJobFailed, Field(discriminator="status")
]


@router.post("/api/routes/generate", response_model=RouteGenerateJobCreatedResponse, status_code=202)
async def generate_routes(
    request: RouteGenerateRequest,
    http_request: Request,
    open_setup: RouteGenerationSetupOpener = Depends(get_route_generation_setup_opener),
    run_generation: GenerationRunner = Depends(get_generation_runner),
    slots: GenerationSlots = Depends(get_generation_slots),
) -> RouteGenerateJobCreatedResponse:
    enforce_rate_limit(http_request, "generate", settings.generate_rate_limit_per_minute)

    generate = partial(run_generation, partial(
        generate_route_response,
        open_setup,
        RequestedConditions(
            cost_preference=request.cost_preference,
            road_avoidance=dict(request.road_avoidance.root),
            assumed_speed_kmh=request.assumed_speed_kmh,
            map_marks=tuple(request.map_marks or ()),
            settings=request.settings,
        ),
        origin=Coordinates(latitude=request.latitude, longitude=request.longitude),
        target=request.target,
        start_time=request.start_time,
        max_routes=request.max_routes,
        waypoints=request.waypoints,
        destination=request.destination,
    ))
    job_id = admit_route_generation(slots, client_id(http_request), failure_reply, generate)
    if job_id is None:
        raise HTTPException(status_code=429, detail=GENERATION_BUSY_MESSAGE)
    return RouteGenerateJobCreatedResponse(job_id=job_id)


@router.post("/api/routes/generate/{job_id}/more", response_model=RouteGenerateJobCreatedResponse, status_code=202)
async def search_more_routes(
    job_id: str, http_request: Request, slots: GenerationSlots = Depends(get_generation_slots),
) -> RouteGenerateJobCreatedResponse:
    """終わった生成`job_id`の続きを探すジョブを起こす。進み方・結果・切り上げ・取り消しは、生成と同じ口で扱う。結果の`routes`は新しく見つかった分
    だけで、そのidは前の応答のidと重ならない。続きのジョブにも、続きを頼める。同じ生成に重ねて頼むと、前に頼んだ続きは取り消す。

    続きの材料は、生成の結果と同じ時間だけ持ち、頼むたびに数え直す。続きが終えたら、材料は続きのジョブへ移り、元の生成へ頼んでも
    移った先から続ける（移った先の結果を受け取らずにやめた呼び手も、続けて探せる）。持っていなければ410。"""
    enforce_rate_limit(http_request, "generate", settings.generate_rate_limit_per_minute)
    holder = job_registry.sequel_holder(job_id)
    sequel = job_registry.renewed_sequel(holder)
    if sequel is None:
        raise SequelExpiredError
    generate, left = sequel
    created = admit_route_generation(slots, client_id(http_request), failure_reply, generate, (holder, left))
    if created is None:
        raise HTTPException(status_code=429, detail=GENERATION_BUSY_MESSAGE)
    if (previous := job_registry.continue_with(holder, created)) is not None:
        slots.cancel(previous)
    return RouteGenerateJobCreatedResponse(job_id=created)


@router.get("/api/routes/generate/{job_id}", response_model=RouteGenerateJobStatusResponse)
async def get_generate_job(
    job_id: str,
    # 待つ上限（秒）。終わるか、見せられる本数が`showable_routes`から変われば待たずに返し、過ぎれば待ちの応答を返す。0ならすぐ返す。
    wait_seconds: Annotated[int, Query(ge=0, le=job_registry.JOB_WAIT_MAX_SECONDS)] = 0,
    # 前の応答で受け取った、見せられる本数。
    showable_routes: Annotated[int | None, Query(ge=0)] = None,
) -> RouteGenerateJobStatusResponse:
    await job_registry.wait_until_changed(job_id, showable_routes, wait_seconds)
    record = job_registry.get_job(job_id)
    if record is None:
        raise HTTPException(
            status_code=404,
            detail="ルート生成の結果が見つかりません。完了から時間が経って消えたか、アプリが再起動した可能性があります。",
        )
    if isinstance(record, job_registry.JobDone):
        return RouteGenerateJobDone(result=record.result)
    if isinstance(record, job_registry.JobFailed):
        return RouteGenerateJobFailed(error=record.error, sequel_lost=record.sequel_lost)
    return RouteGenerateJobPending(status=record.status, showable_routes=record.showable)


@router.post("/api/routes/generate/{job_id}/finish", status_code=204)
async def finish_generate_job(job_id: str, slots: GenerationSlots = Depends(get_generation_slots)) -> None:
    """探すのを切り上げ、そこまでに見つけたルートで終えるよう頼む。結果は、終わった時と同じ問い合わせで受け取る。見せられるルートが
    まだそろっていない・終わった・知らないジョブなら何も起きず、どれも204を返す。"""
    slots.finish(job_id)


@router.delete("/api/routes/generate/{job_id}", status_code=204)
async def cancel_generate_job(job_id: str, slots: GenerationSlots = Depends(get_generation_slots)) -> None:
    """生成をやめる。待ちに並んでいればその場で抜き、作っている途中なら計算の段の切れ目で止めて枠を返す。やめたかどうかは
    返さず、終わった・知らないジョブにも204を返す。"""
    slots.cancel(job_id)


class RoadLineRequest(StrictModel):
    """`POST /api/routes/road-line`の要求。"""

    # 押した点（始まり・直した所・終わりを通る順に）。
    points: list[Coordinates] = Field(min_length=2, max_length=MAX_ROAD_POINTS)
    # 違う道を直すために引いた線。
    drawn: list[DrawnLine] = Field(default_factory=list, max_length=MAX_ROAD_POINTS)
    # 道の区分ごとの避け方。「通らない」道は通らない。
    road_avoidance: RoadAvoidanceOverride
    assumed_speed_kmh: AssumedSpeedKmh
    # 走り始める時刻。その時刻に通れない道は通らない。naive値はJSTとして扱う。
    start_time: datetime

    @field_validator("start_time")
    @classmethod
    def _start_time_in_jst(cls, value: datetime) -> datetime:
        return as_jst(value)

    @model_validator(mode="after")
    def _within_reach(self) -> "RoadLineRequest":
        check_points_within_reach(self.points[0], road_line_reach(self.points, self.drawn), ROAD_LINE_POINTS_TOO_FAR)
        return self


@router.post("/api/routes/road-line", response_model=RoadLine)
async def connect_road(
    request: RoadLineRequest,
    http_request: Request,
    open_setup: RouteGenerationSetupOpener = Depends(get_route_generation_setup_opener),
    run_generation: GenerationRunner = Depends(get_generation_runner),
) -> RoadLine:
    """押した点を順に道でつないだ線を、その場で返す（生成と違い、受け付けて問い合わせる形にしない）。つなげなければ、理由を`detail`で断る
    （混み合いは429、ほかは422）。"""
    enforce_rate_limit(http_request, "road-line", settings.road_line_rate_limit_per_minute)
    requested = RequestedConditions(
        cost_preference=CostPreference(),
        road_avoidance=dict(request.road_avoidance.root),
        assumed_speed_kmh=request.assumed_speed_kmh,
        map_marks=(),
        settings=current_model_settings(),
    )
    if _road_line_semaphore.locked():
        record_rate_limit_rejection("road-line", client_id(http_request), f"concurrent={settings.road_line_max_concurrent}")
        raise HTTPException(status_code=429, detail=GENERATION_BUSY_MESSAGE)
    async with _road_line_semaphore:
        line = await run_generation(
            partial(connect_road_line, partial(open_setup, requested), request.points, request.drawn, request.start_time))
    if isinstance(line, RoadLineRefusal):
        raise HTTPException(status_code=429 if line is RoadLineRefusal.BUSY else 422, detail=line.value)
    return line

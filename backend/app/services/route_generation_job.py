"""ルート生成のジョブ（`POST /api/routes/generate`が起動し、応答の送出後も走る）の本体と、その結果の形。"""

import asyncio
import logging
import traceback
from collections.abc import Awaitable, Callable
from contextlib import AbstractAsyncContextManager
from datetime import datetime
from functools import partial

from pydantic import RootModel

from app.config import settings
from app.domain.cost_preference import CostPreference
from app.domain.errors import GENERATION_BUSY_MESSAGE, GENERATION_CANCELLED_MESSAGE, SequelExpiredError
from app.domain.map_marks import RideBandMark
from app.domain.road_avoidance import AvoidanceLevel
from app.domain.road_network import RoadNetwork
from app.domain.route import Coordinates, RouteCandidate, Waypoint
from app.domain.route_request import DistanceTarget, RequestedConditions, RouteTarget
from app.domain.strict_model import StrictModel
from app.infrastructure import job_registry
from app.infrastructure.debug_log import error_type_label, record_rate_limit_rejection
from app.infrastructure.heap_release import release_freed_heap
from app.services.generation_slots import SEARCH_CUT, SEARCH_SEQUEL, GenerationSlots, SearchCut, SearchLeft, SearchSequel
from app.services.route_generation_setup import RouteGenerationSetup, generate_route_candidates

logger = logging.getLogger("ridecompass.route_generation_job")


class RoadAvoidanceOverride(RootModel[dict[str, AvoidanceLevel]]):
    """避け方を選べる行（`<分け方>.<区分>`）→避け方（好む・通る・なるべく避ける・通らない）。要求では行の一部でもよく、
    応答には今の区分の行を全部エコーする（`domain/road_avoidance.py: resolve_road_avoidance`）。"""


class GenerationConditions(StrictModel):
    """この生成に実際に適用された条件のエコー（再現用）。

    cost_preference は今の費用の軸を全部書いた形。レスポンスJSONを保存すれば、同じ条件をcost_preferenceとして
    そのまま再送して再現できる。
    """

    latitude: float
    longitude: float
    # 全長の目標距離（無ければNone）。
    distance_km: float | None
    cost_preference: CostPreference
    # 道の区分ごとの避け方（実際に適用された値）。
    road_avoidance: RoadAvoidanceOverride
    # 候補数の上限。
    max_routes: int
    # 実際に適用された出発時刻（JST）。
    start_time: datetime
    # 仮定巡航速度（km/h、実際に適用された値）。
    assumed_speed_kmh: float
    # 指定された経由地（未指定はNone、周回候補の生成）。
    waypoints: list[Waypoint] | None
    # 指定された目的地（未指定はNone、経由地のみなら起点に戻る周回）。
    destination: Coordinates | None
    # 地図に描いた印（要求のまま。印が無ければ空）。
    map_marks: list[RideBandMark]
    # `destination`の一番近いNodeから出て戻れない（メインの道路網から孤立した歩道橋・私有地内通路、
    # 一方通行の袋等）ため、出て戻れる最寄りNodeへ寄せ直して探索した場合の座標。寄せ直さなかった
    # （`destination`をそのまま使えた）場合はNone。
    corrected_destination: Coordinates | None


class RouteGenerateResponse(StrictModel):
    routes: list[RouteCandidate]
    # 続きで、前に出したルートが軽くなったもの。idは、替わる前のルートと同じ。最初の生成では空。
    renewed: list[RouteCandidate]
    # 続きの、印の欄の名前（`is_lightest`等）→前に出したルートも合わせて一番のもののid。最初の生成では空（`routes`の印の欄が持つ）。
    best: dict[str, str]
    conditions: GenerationConditions
    # routesもrenewedも空のとき、原因の要約。サーバーログを見ずに利用者が原因を切り分けられるようにする。
    # どちらかが1件以上あるときは常にNone。
    no_candidates_reason: str | None
    # 条件のとおりには出せなかったことの、利用者へ見せる知らせ（指定した距離では着けない等。無ければ空）。
    notices: list[str]
    # 続けて探せるか（`POST /api/routes/generate/{job_id}/more`）。続きの`routes`は、新しく見つかった分だけを持つ。
    has_more: bool


async def generate_route_response(
    open_setup: Callable[[RequestedConditions, RoadNetwork], AbstractAsyncContextManager[RouteGenerationSetup]],
    requested: RequestedConditions,
    *,
    origin: Coordinates,
    target: RouteTarget,
    start_time: datetime,
    max_routes: int,
    waypoints: list[Waypoint] | None,
    destination: Coordinates | None,
) -> RouteGenerateResponse:
    """候補を作り、実際に適用した条件のエコーを添える（経由地・目的地は要求のまま返す）。続けて探せるかは、生成のジョブが決める。"""
    generated = await generate_route_candidates(
        partial(open_setup, requested), origin=origin, target=target, start_time=start_time, max_routes=max_routes)
    applied = generated.conditions
    return RouteGenerateResponse(
        routes=generated.candidates,
        renewed=generated.renewed,
        best=generated.best,
        no_candidates_reason=generated.no_candidates_reason,
        notices=generated.notices,
        has_more=False,
        conditions=GenerationConditions(
            latitude=origin.latitude,
            longitude=origin.longitude,
            distance_km=target.distance_km if isinstance(target, DistanceTarget) else None,
            cost_preference=applied.cost_preference,
            road_avoidance=RoadAvoidanceOverride(dict(applied.road_avoidance)),
            max_routes=generated.max_routes,
            start_time=start_time,
            assumed_speed_kmh=applied.assumed_speed_kmh,
            waypoints=waypoints,
            destination=destination,
            map_marks=list(requested.map_marks),
            corrected_destination=generated.corrected_destination,
        ),
    )


def admit_route_generation(
    slots: GenerationSlots,
    client: str,
    failure_reply: Callable[[BaseException], tuple[int, str] | None],
    generate: Callable[[], Awaitable[RouteGenerateResponse]],
    resume: tuple[str, SearchLeft] | None = None,
) -> str | None:
    """枠に空きがあれば生成のジョブを登録して起動し、そのidを返す。走る分と待つ分が上限に達していれば断りを記録してNone。`resume`は前の生成の
    ジョブのidと、それが残した材料で、あれば`generate`はその続きを探す（前と同じ条件の`generate`を渡す）。

    同期の関数なので、空きの判定から起動までにawaitを挟めない（挟むと、ほぼ同時に届いた要求が上限を超えて受理される）。"""
    if slots.full():
        record_rate_limit_rejection(
            "generate-concurrency", client,
            f"concurrent={settings.generate_max_concurrent},queued={settings.generate_max_queued}",
        )
        return None
    job_id = job_registry.create_job()
    # ジョブ本体は`BackgroundTasks`ではなく`create_task`で起動する。`BackgroundTasks`は
    # レスポンス送出が完了してから実行されるため、送出中の失敗（クライアント切断・
    # ミドルウェアの例外）でジョブが一度も起動せず、記録したジョブが待ちのまま残る。
    loop = asyncio.get_running_loop()

    def on_showable(count: int) -> None:
        # 探索はスレッドで走るので、ジョブの記録はイベントループへ戻して書く。
        loop.call_soon_threadsafe(job_registry.set_showable, job_id, count)

    cut = SearchCut(on_showable)
    slots.start(job_id, cut, partial(run_route_generation_job, job_id, slots, cut, client, failure_reply, generate, resume))
    return job_id


async def run_route_generation_job(
    job_id: str,
    slots: GenerationSlots,
    cut: SearchCut,
    client: str,
    failure_reply: Callable[[BaseException], tuple[int, str] | None],
    generate: Callable[[], Awaitable[RouteGenerateResponse]],
    resume: tuple[str, SearchLeft] | None = None,
) -> None:
    """`slots`の枠で`generate`を走らせ、結果か失敗の文を`job_registry`へ記録する。`failure_reply`は想定した失敗を利用者へ
    返す状態と文（決め方に無い例外ならNone。状態は使わない）。`resume`は続ける元のジョブのidと、続きを探す材料。生成が続けて探す材料を残せば、結果と一緒に
    `generate`とその材料を続きの材料（`job_registry.JobDone.sequel`）として記録する。

    続きは、終えたら元のジョブの材料を引き取る（元から続けられなくする）。元から後で別の続きが頼まれていれば、結果を返さずに
    取り消しとして残す（同じ材料から続けた結果どうしは、idが重なる）。材料がもう使えずに失敗したら、元の材料も捨て、失敗に
    その印（`job_registry.JobFailed.sequel_lost`）を付ける。

    例外はここで捕捉して記録する——切り離されたタスクの例外はどこにも伝播せず、素通しするとサーバーログにしか残らず
    クライアントは永久にポーリングし続けることになる。

    同時実行の枠が空くまで待ちの状態で待ち、`settings.generate_queue_wait_seconds`のうちに空かなければ混み合いとして
    失敗にする。枠を取ってから`settings.generate_search_seconds`が過ぎたら、探すのを切り上げて見つけたルートを返す。待ちと生成を合わせて、結果を持つ時間（`job_registry.JOB_TTL_SECONDS`）で打ち切る。その時に道を探していれば、
    探すのを切り上げて見つけたルートを返し、ほかの段なら失敗にする。取り消された
    （`GenerationSlots.cancel`）ジョブは、やめたことを失敗の文として残す。"""
    job, expired, acquired = asyncio.current_task(), False, False

    def at_limit() -> None:
        nonlocal expired
        if job is not None and not cut.ask():
            expired = True
            job.cancel()

    loop = asyncio.get_running_loop()
    limits = [loop.call_later(job_registry.JOB_TTL_SECONDS, at_limit)]
    SEARCH_CUT.set(cut)
    left = None if resume is None else resume[1]
    sequel = SearchSequel(left, left)
    SEARCH_SEQUEL.set(sequel)
    try:
        if not await slots.acquire(settings.generate_queue_wait_seconds):
            record_rate_limit_rejection(
                "generate-queue-wait", client, f"wait={settings.generate_queue_wait_seconds:.0f}s"
            )
            job_registry.set_failed(job_id, GENERATION_BUSY_MESSAGE)
            return
        acquired = True
        limits.append(loop.call_later(settings.generate_search_seconds, cut.ask))
        job_registry.set_running(job_id)
        response = await generate()
        if resume is not None and not job_registry.hand_over_sequel(resume[0], job_id):
            job_registry.set_failed(job_id, GENERATION_CANCELLED_MESSAGE)
        elif sequel.left is None:
            job_registry.set_done(job_id, response)
        else:
            job_registry.set_done(job_id, response.model_copy(update={"has_more": True}), (generate, sequel.left))
    except asyncio.CancelledError:
        # 取り消しはここで止める（このタスクを待つ者はいない）。
        job_registry.set_failed(
            job_id, f"ルート生成が{job_registry.JOB_TTL_SECONDS:.0f}秒のうちに終わりませんでした" if expired else GENERATION_CANCELLED_MESSAGE)
    # ジョブの例外は何であれジョブの失敗としてポーリングへ返す（握りつぶさない）。
    except Exception as exc:  # noqa: BLE001
        lost = isinstance(exc, SequelExpiredError) and resume is not None and job_registry.hand_over_sequel(resume[0], job_id)
        if (reply := failure_reply(exc)) is not None:
            message = reply[1]
        else:
            # 決め方に無い例外（実装の誤り等）は、文に接続先やSQLが混じりうるので決まった文を返す。ログにも例外の文は
            # 座標・OSMのidが混じりうるので載せず、種類と呼び出しの段だけを残す。
            logger.error("ルート生成が想定外の例外で失敗しました job_id=%s error=%s\n%s", job_id, error_type_label(exc),
                         "".join(traceback.format_tb(exc.__traceback__)).rstrip())
            message = "ルート生成に失敗しました。時間をおいて再度お試しください。"
        job_registry.set_failed(job_id, message, lost)
    finally:
        for limit in limits:
            limit.cancel()
        if acquired:
            slots.release()
            # 生成が作って捨てた配列の領域を返す。返さないと、それまでで一番大きい生成の分が anon に残り、
            # 生成どうしが分け合うメモリ（`services/graph_service.py: SearchMemory`）が前提にする取り置きを食う。
            await asyncio.to_thread(release_freed_heap)

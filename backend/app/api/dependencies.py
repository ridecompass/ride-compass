"""APIのDI工場（FastAPIのDepends用ファクトリ）。

サービスの組み立て方（どのクライアント・タイムアウト・リポジトリを注入するか）はここに集約する。
公開関数は注入の口だけで、ルーターは`Depends`で受け取る（部品を束ねる判断は`services/`が持つ）。
配るのは組み立てた部品（サービスの実体・素通しの中継のクライアント・開き方）だけで、セッション・リポジトリ・
呼び出しの結果は配らない（docs/architecture/directory-layout.md「backend」の`api/`）。
定期ジョブも同じ部品ならここの口を呼ぶ。HTTPの経路に無い部品（起動時の軸定義・較正値の読み込み、
MSMの同期）だけは`main.py`が組み立てる。
"""

from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from functools import partial
from typing import Annotated

from cachetools import LRUCache
from fastapi import Depends
from google.auth.transport.requests import Request as GoogleRequestsTransport
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.services.generation_process import GenerationProcesses, GenerationRunner, run_here
from app.services.generation_slots import GenerationSlots
from app.config import settings
from app.domain.road_network import RoadNetwork
from app.domain.route_request import RequestedConditions
from app.infrastructure.address_search import AddressSearchQuery
from app.infrastructure.database import get_long_session_factory, get_session_factory
from app.infrastructure.db_status import DbStatusQuery
from app.infrastructure.flood_client import new_flood_cache
from app.infrastructure.google_identity import GoogleIdTokenVerifier
from app.infrastructure.gsi_tile_client import NOT_FOUND_MAX_ENTRIES, GsiTileClient
from app.infrastructure.http_client import get_http_client
from app.infrastructure.jma_amedas_client import new_latest_time_cache, new_max_gust_cache, new_station_table_cache
from app.infrastructure.jma_area_forecast_client import new_area_forecast_cache
from app.infrastructure.jma_tile_client import JmaTileClient, JmaTileSharedState
from app.infrastructure.jma_warning_client import new_area_data_cache, new_warning_cache
from app.infrastructure.jma_warning_timeline_client import new_timeline_cache
from app.infrastructure.material_coverage import MaterialCoverageQuery
from app.infrastructure.place_area_query import PlaceAreaQuery
from app.infrastructure.road_graph_repository import RoadGraphRepository
from app.infrastructure.facility_search import FacilitySearchQuery
from app.infrastructure.place_address_query import PlaceAddressQuery
from app.infrastructure.tuning_overrides import TuningOverrideStore
from app.infrastructure.wbgt_client import new_forecast_cache, new_point_master_cache
from app.services.account_service import AccountService
from app.services.db_status_service import DbStatusService
from app.services.flood_service import FloodService
from app.services.graph_service import SEARCH_MEMORY, GraphService, SearchMemory
from app.services.area_forecast_service import AreaForecastService
from app.services.jma_amedas_service import JmaAmedasService
from app.services.jma_tile_prewarm_service import prewarm_ingested_area
from app.services.landcover_tile_service import get_landcover_tile
from app.services.time_frame_service import TimeFrameService, new_frame_cache
from app.services.lens_service import LensService, new_response_cache
from app.services.material_coverage_service import MaterialCoverageService
from app.services.nearest_point_areas import new_cells_cache
from app.services.place_search_service import PlaceSearchReads, PlaceSearchService
from app.services.region_service import RoadInspectorService, RegionService
from app.services.ride_track_service import RideTrackService
from app.services.route_generation_setup import (
    RouteGenerationSetup,
    assemble_route_generation_setup,
)
from app.services.cost_axis_service import CostAxisAdminService
from app.services.road_class_service import RoadClassAdminService
from app.services.route_profile_service import RouteProfileAdminService
from app.services.tuning_service import TuningService
from app.services.warning_service import WarningService
from app.services.warning_timeline_service import WarningTimelineService
from app.services.wbgt_service import WbgtService
from app.services.weather_service import WeatherService


#: DBのセッション工場。タイル配信と同じプールのものと、1本の接続を長く持つもの（全表走査の集計・走りの記録の書き込み）。
TileSessions = Annotated[async_sessionmaker[AsyncSession], Depends(get_session_factory)]
LongSessions = Annotated[async_sessionmaker[AsyncSession], Depends(get_long_session_factory)]


#: 気象の取得のプロセス内キャッシュ。サービス・クライアントはリクエストごとに作られるため、プロセスの側で持つ。
#: 地域マスタは警報と洪水予報で共有する。
_area_data_cache = new_area_data_cache()
_warning_cache = new_warning_cache()
_timeline_cache = new_timeline_cache()
_flood_cache = new_flood_cache()
_station_table_cache = new_station_table_cache()
_latest_time_cache = new_latest_time_cache()
_max_gust_cache = new_max_gust_cache()
_area_forecast_cache = new_area_forecast_cache()
_station_cells_cache = new_cells_cache()
_point_master_cache = new_point_master_cache()
_forecast_cache = new_forecast_cache()
_point_cells_cache = new_cells_cache()
_jma_tile_shared = JmaTileSharedState()
_weather_service = WeatherService()


def get_weather_service():
    return _weather_service


def get_warning_service():
    return WarningService(get_http_client(), area_data_cache=_area_data_cache, warning_cache=_warning_cache)


def get_warning_timeline_service():
    return WarningTimelineService(
        get_http_client(), area_data_cache=_area_data_cache, timeline_cache=_timeline_cache
    )


def get_area_forecast_service():
    return AreaForecastService(
        get_http_client(), area_data_cache=_area_data_cache, timeline_cache=_timeline_cache, forecast_cache=_area_forecast_cache
    )


def get_amedas_service():
    return JmaAmedasService(
        get_http_client(),
        get_jma_tile_client(),
        station_table_cache=_station_table_cache,
        latest_time_cache=_latest_time_cache,
        max_gust_cache=_max_gust_cache,
        cells_cache=_station_cells_cache,
    )


def get_wbgt_service():
    return WbgtService(
        get_http_client(),
        point_master_cache=_point_master_cache,
        forecast_cache=_forecast_cache,
        cells_cache=_point_cells_cache,
    )


def get_flood_service():
    return FloodService(get_http_client(), area_data_cache=_area_data_cache, flood_cache=_flood_cache)


#: 同時に動く生成どうしが分け合うメモリ。生成ごとのサービスはリクエストごとに作られるため、プロセスの側で持つ。
_search_memory = SearchMemory()


@asynccontextmanager
async def _open_route_generation_setup(
    requested: RequestedConditions, network: RoadNetwork
) -> AsyncIterator[RouteGenerationSetup]:
    """ルート生成ジョブが使う`RouteGenerationSetup`を、生成の入口が1度だけ読んだ道路網`network`の上に組み立てる非同期コンテキスト
    マネージャ。抜けるときに生成のメモリを返す。"""
    graph_service = GraphService(SEARCH_MEMORY.get(_search_memory), network)
    try:
        yield assemble_route_generation_setup(graph_service, get_weather_service(), requested)
    finally:
        graph_service.release_search_memory()


RouteGenerationSetupOpener = Callable[[RequestedConditions, RoadNetwork], AbstractAsyncContextManager[RouteGenerationSetup]]


def get_route_generation_setup_opener() -> RouteGenerationSetupOpener:
    """ルート生成ジョブがエンジンを組むときの開き方。ジョブは応答の送出後も走り続けるので、組み立てと後始末をジョブの側で行う。"""
    return _open_route_generation_setup


#: 生成を1件ずつ動かす別のプロセス。生成のプロセスは、このモジュールの`_open_route_generation_setup`を名指しで受け取る。
_generation_processes = (
    GenerationProcesses(_search_memory, debug=settings.debug_mode, modules=(__name__,)) if settings.generate_in_own_process else None)


def get_generation_processes() -> GenerationProcesses | None:
    """生成を動かす別のプロセス。アプリのプロセスの中で動かす設定ならNone。"""
    return _generation_processes


def get_generation_runner() -> GenerationRunner:
    return run_here if _generation_processes is None else _generation_processes


#: ルート生成の同時実行の枠と待ち行列。生成はリクエストをまたいで走るため、プロセスの側で持つ。
_generation_slots = GenerationSlots(settings.generate_max_concurrent, settings.generate_max_queued)


def get_generation_slots() -> GenerationSlots:
    return _generation_slots


LandcoverTileReader = Callable[[int, int, int], Awaitable[bytes]]


def get_landcover_tile_reader() -> LandcoverTileReader:
    """土地被覆のタイル（z, x, y）を読む口。ラスタはプロセスが開いたものを共有し、要求ごとに組む部品が無いので、
    読む関数を配る。"""
    return get_landcover_tile


def _region_service(session: AsyncSession) -> RegionService:
    return RegionService(repository=RoadGraphRepository(session))


@asynccontextmanager
async def _open_region_service(tile_sessions: async_sessionmaker[AsyncSession]) -> AsyncIterator[RegionService]:
    async with tile_sessions() as session:
        yield _region_service(session)


async def get_region_service(tile_sessions: TileSessions):
    async with _open_region_service(tile_sessions) as region_service:
        yield region_service


@asynccontextmanager
async def _open_place_search_reads(tile_sessions: async_sessionmaker[AsyncSession]) -> AsyncIterator[PlaceSearchReads]:
    async with tile_sessions() as session:
        yield PlaceSearchReads(_region_service(session), AddressSearchQuery(session),
                               FacilitySearchQuery(session), PlaceAreaQuery(session), PlaceAddressQuery(session))


def get_place_search_service(tile_sessions: TileSessions):
    return PlaceSearchService(partial(_open_place_search_reads, tile_sessions))


#: 地図のレンズの応答の持ち。サービスは要求ごとに作られるため、プロセスの側で持つ。
_lens_responses = new_response_cache()
#: 時刻で変わる値のコマの一覧の持ち。同じ理由でプロセスの側で持つ。
_time_frames = new_frame_cache()


def get_time_frame_service(weather_service: WeatherService = Depends(get_weather_service)) -> TimeFrameService:
    """時刻で変わる値のコマの一覧と、要求に載ったコマの印を判定の時刻へ戻すこと。"""
    return TimeFrameService(weather_service, _time_frames)


def get_lens_service(weather_service: WeatherService = Depends(get_weather_service),
                     time_frames: TimeFrameService = Depends(get_time_frame_service)):
    """地図のレンズの道ごとの値（フィーチャーも値も、取込範囲全体の道の網から求める）。"""
    return LensService(weather_service, _lens_responses, time_frames)


async def get_road_inspector_service(tile_sessions: TileSessions):
    """道の窓。道の一次属性をDBから引く。"""
    async with _open_region_service(tile_sessions) as region_service:
        yield RoadInspectorService(region_service)


def get_jma_tile_client():
    return JmaTileClient(get_http_client(), _jma_tile_shared)


#: 整備区域外の記憶。クライアントはリクエストごとに作られるため、プロセスの側で持つ。
_gsi_not_found_paths: LRUCache = LRUCache(maxsize=NOT_FOUND_MAX_ENTRIES)


def get_gsi_tile_client():
    return GsiTileClient(get_http_client(), _gsi_not_found_paths)


def get_jma_tile_prewarm() -> Callable[[], Awaitable[None]]:
    """気象庁タイルの定期プリウォームの1回（HTTPの要求の外の定期ジョブが呼ぶ）。"""
    return partial(prewarm_ingested_area, partial(_open_region_service, get_session_factory()), get_jma_tile_client())


async def get_account_service(tile_sessions: TileSessions):
    async with tile_sessions() as session:
        yield AccountService(session)


#: Google の証明書を取る口。接続を使い回すよう、プロセスで1つを持つ。
_google_transport = GoogleRequestsTransport()


def get_google_id_token_verifier() -> GoogleIdTokenVerifier:
    return GoogleIdTokenVerifier(client_id=settings.google_client_id, transport=_google_transport)


async def get_ride_track_service(long_sessions: LongSessions):
    async with long_sessions() as session:
        yield RideTrackService(session, server_commit=settings.git_commit)


# 以下の管理API向けのうち、書き込み・1テーブル読みで足りるものはタイル配信と同じ
# セッション工場を使い、全表走査を伴う集計は長く持つ側のプールを使う（タイル配信の接続を長く塞がない）。
async def get_tuning_service(tile_sessions: TileSessions):
    async with tile_sessions() as session:
        yield TuningService(session, TuningOverrideStore(session))


async def get_road_class_admin_service(tile_sessions: TileSessions):
    async with tile_sessions() as session:
        yield RoadClassAdminService(session)


async def get_cost_axis_admin_service(tile_sessions: TileSessions):
    async with tile_sessions() as session:
        yield CostAxisAdminService(session)


async def get_route_profile_admin_service(tile_sessions: TileSessions):
    async with tile_sessions() as session:
        yield RouteProfileAdminService(session)


async def get_material_coverage_service(long_sessions: LongSessions):
    async with long_sessions() as session:
        yield MaterialCoverageService(MaterialCoverageQuery(session))


async def get_db_status_service(long_sessions: LongSessions):
    async with long_sessions() as session:
        yield DbStatusService(DbStatusQuery(session))


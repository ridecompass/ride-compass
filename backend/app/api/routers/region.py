import asyncio

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError

from app.api.dependencies import (
    get_road_inspector_service,
    LandcoverTileReader,
    get_landcover_tile_reader,
    get_lens_service,
    get_region_service,
    get_time_frame_service,
)
from app.api.rate_limit import enforce_rate_limit
from app.api.routers._tile_http import (
    check_tile_rate_limit,
    region_tile_semaphore,
    tile_response,
    validate_tile_coords,
)
from app.api.routers.cost_axis_catalog import CostPreferenceRequest, cost_preference_query
from app.config import settings
from app.domain.lens_values import RoadInspection
from app.domain.geo import BearingDeg
from app.domain.route_request import ASSUMED_SPEED_KMH, AssumedSpeedKmh
from app.domain.landcover import LandcoverTileZoom
from app.domain.geo import Latitude, Longitude
from app.domain.region import (
    RoadAt,
    RoadsAtRadiusM,
    RoadSurfaceTileZoom,
    RoadTileZoom,
    TileIndex,
)
from app.infrastructure.media_types import PNG_CONTENT_TYPE
from app.infrastructure.point_tile_layers import POINT_TILE_LAYERS
from app.domain.time_frames import TimeFrameKey
from app.services.lens_service import LensService
from app.services.time_frame_service import TimeFrames, TimeFrameService
from app.services.region_service import ROAD_TILE_LAYERS, RegionService, RoadInspectorService
from app.domain.strict_model import StrictModel

router = APIRouter()

# 土地被覆タイルの同時実行上限。DBではなくGeoTIFFの読み取り・再投影（GDAL、スレッドプール）を
# 使うため、DB向けの`_tile_http.py: region_tile_semaphore`とは別に持つ。上限を設けないと、1画面ぶんのタイル要求が
# `asyncio.to_thread`の既定スレッドプールを占有し、同じプールを使う他のディスクI/O
# （タイルキャッシュの読み書き）まで待たされる。
_landcover_tile_semaphore = asyncio.Semaphore(settings.landcover_tile_max_concurrent)


@router.get("/api/region/road-tiles/{layer}/{z}/{x}/{y}.pbf")
async def region_road_tile(
    layer: str,
    z: RoadSurfaceTileZoom,
    x: TileIndex,
    y: TileIndex,
    request: Request,
    frame: TimeFrameKey | None = None,
    region_service: RegionService = Depends(get_region_service),
    time_frames: TimeFrameService = Depends(get_time_frame_service),
) -> Response:
    """道の区間の線のタイル（`services/region_service.py: ROAD_TILE_LAYERS`の名前。地図の道の線の路面タイルと、警察の台帳の
    交通規制の参考の層）。宣言に無いレイヤーは404。ズームの型はどの層も配れる範囲で、レイヤーの一番引いたズームより手前は、型の検査と
    同じ422で断る。レート制限のキーはレイヤーごとに分ける。

    出発の時刻を含む路面タイルのコマの印`frame`（`/api/region/time-frames`の`road_surface`）は、時刻で変わる規制を焼く層
    （`timed`）だけが読む: 渡すと、どのズームでも、規制の当たる道の区分と0次ハードフィルタをそのコマに効く規制で焼く（省くと時刻で
    変わらない規制だけ。今の一覧に無い印は409）。読まない層へ渡すと422。
    """
    road_layer = ROAD_TILE_LAYERS.get(layer)
    if road_layer is None:
        raise HTTPException(status_code=404, detail="指定された道のレイヤーはありません。")
    if z < road_layer.min_zoom:
        raise RequestValidationError([{"type": "greater_than_equal", "loc": ("path", "z"), "input": z,
                                       "msg": f"このレイヤーはズーム{road_layer.min_zoom}から配ります。"}])
    if frame is not None and not road_layer.timed:
        raise RequestValidationError([{"type": "extra_forbidden", "loc": ("query", "frame"), "input": frame,
                                       "msg": "このレイヤーは時刻によらず焼くので、コマの印を受け付けません。"}])
    check_tile_rate_limit(request, f"{layer}-tile")
    validate_tile_coords(z, x, y)
    # 上限を超えた分は429にせず待たせる。キャッシュヒットはすぐ解放するので、待ち行列を作るのはPostGIS問い合わせを伴う要求だけ。
    async with region_tile_semaphore:
        tile = await road_layer.read(region_service, road_layer, z, x, y, frame, time_frames)
    return tile_response(tile)


@router.get("/api/region/point-tiles/{layer}/{z}/{x}/{y}.pbf")
async def region_point_tile(
    layer: str,
    z: RoadTileZoom,
    x: TileIndex,
    y: TileIndex,
    request: Request,
    region_service: RegionService = Depends(get_region_service),
) -> Response:
    """点のレイヤー（`infrastructure/point_tile_layers.py`の名前。例: 停止要因・補給休憩のPOI、事故）。
    宣言に無いレイヤーは404。路面タイルと同じ歯止め・同時実行制御を使い、レート制限のキーはレイヤーごとに分ける。
    """
    point_layer = POINT_TILE_LAYERS.get(layer)
    if point_layer is None:
        raise HTTPException(status_code=404, detail="指定された地点のレイヤーはありません。")
    check_tile_rate_limit(request, f"{layer}-tile")
    validate_tile_coords(z, x, y)
    async with region_tile_semaphore:
        tile = await region_service.get_point_tile(point_layer, z, x, y)
    return tile_response(tile)


@router.get("/api/region/landcover-tiles/{z}/{x}/{y}.png")
async def region_landcover_tile(
    z: LandcoverTileZoom,
    x: TileIndex,
    y: TileIndex,
    request: Request,
    read_tile: LandcoverTileReader = Depends(get_landcover_tile_reader),
) -> Response:
    """土地被覆ラスタ（Esri×Impact Observatory 10m LULC）をそのまま面で塗ったラスタタイル。

    DBを読まないため`region_tile_semaphore`（DB接続プールの取り合いを抑えるもの）には
    乗せず、CPU/ディスクI/Oの上限は`landcover_tile_max_concurrent`の専用semaphoreで持つ。
    """
    check_tile_rate_limit(request, "landcover-tile")
    validate_tile_coords(z, x, y)
    async with _landcover_tile_semaphore:
        tile = await read_tile(z, x, y)
    return tile_response(tile, PNG_CONTENT_TYPE)


@router.get("/api/region/lens-tiles/{lens_id}/{z}/{x}/{y}.pbf")
async def region_lens_tile(
    lens_id: str,
    z: RoadTileZoom,
    x: TileIndex,
    y: TileIndex,
    request: Request,
    speed_kmh: AssumedSpeedKmh = ASSUMED_SPEED_KMH,
    frame: TimeFrameKey | None = None,
    road_surface_frame: TimeFrameKey | None = None,
    preference: CostPreferenceRequest = Depends(cost_preference_query),
    service: LensService = Depends(get_lens_service),
    region_service: RegionService = Depends(get_region_service),
) -> Response:
    """ルートを出す前の地図がレンズ`lens_id`（総合`total`か費用の軸のid。`domain/lens_values.py`）で道を塗るタイル（MVT、レイヤー名は
    生成物`region-tile-config.json`の`lens.layer_name`）: 路面タイル（`/api/region/road-tiles/{layer}`の`road_surface`）の同じz/x/yと同じ道の形に、
    道ごとの材料——道の向きに辿った・逆向きに辿った1kmあたりの代償の秒（辿れない向きは載せない）と道の向き——をプロパティで載せる。
    どちらの向きを塗るかは、`/api/cost-axes`のレンズの`map_lens.formula`が走行方位で選ぶ。値は出発の時刻を含むレンズのコマの印`frame`
    （`/api/region/time-frames`の`lens`。省略すると今。風。風に依るレンズで今の一覧に無い印は409）と想定速度`speed_kmh`（省略すると画面の
    既定の速度。どちらもレンズの`map_lens.material_conditions`に無ければ値を変えない）と利用者の値（つまみ`strength`と、軸id→倍率の
    JSONの`multipliers`と、無効の軸idのJSONの`disabled_axes`。ルート生成と同じ値）で決まり、探索と同じ部品で求める。値を載せる道は、
    路面タイルのコマの印`road_surface_frame`（`/api/region/time-frames`の`road_surface`。地図が路面タイルへ載せる印と同じ。省くと
    時刻で変わらない規制だけ）の時刻に生成が通りうる道で、路面タイルが通れない道として描く道には載せない。今の一覧に無い印は409。

    材料の無い道は、プロパティを持たない道として載る。知らないレンズと、無効にした軸のレンズは404。
    """
    check_tile_rate_limit(request, "lens")
    validate_tile_coords(z, x, y)
    async with region_tile_semaphore:
        tile = await service.lens_tile(lens_id, z, x, y, frame, road_surface_frame, speed_kmh, preference.cost_preference,
                                       preference.settings, region_service.encode_lens_tile)
    if tile is None:
        raise HTTPException(status_code=404, detail="この要因の値はありません。")
    return tile_response(tile)


class RoadInspectorRequest(CostPreferenceRequest):
    # 押したフィーチャーの識別子（押した所に近い道の口が返した`feature_key`。同じ道の続いた区間の範囲）。その道と範囲の区間で値を
    # 求める。
    feature_key: str
    # レンズの値は向き・時刻（風）・速さで決まる。地図のレンズの要求と同じ値を送る（時刻はレンズのコマの印。省くと今）。
    # **1本の道は往復2方向で値が違う**ので、両方の向きを返し、地図がいまの走行方位で塗っている向きを示す。走行方位を省くと
    # （ルートの前の地図）、どちら向きに走るか決まらないので、きつい向きを示す。
    bearing_deg: BearingDeg | None = None
    # 地図が道を塗っているレンズ。地図と同じ木で、窓が出す向きを選ぶ。
    # 塗っていなければ省く（総合の塗り方で選ぶ）。
    lens_id: str | None = None
    frame: TimeFrameKey | None = None
    # 地図が今塗っている路面タイルのコマの印（路面タイルの`frame`と同じ）。その時刻に生成が通らない区間を含む道は値を返さない
    # （路面タイルが通れない道として描く道）。省くと時刻で変わらない規制だけで決める。
    road_surface_frame: TimeFrameKey | None = None
    # 偽なら風を読まずに求め、風で変わる軸と総合を返さない（出発時刻の風のコマが無いとき。今の風で求めない）。
    wind: bool = True
    speed_kmh: AssumedSpeedKmh


class RoadsAtRequest(StrictModel):
    longitude: Longitude
    latitude: Latitude
    # 地図の今の倍率を、路面タイルのズームへ丸めた値。返す道を、そのズームの路面タイルと同じ選び方で選ぶ。
    z: RoadTileZoom
    # 拾う距離。地図が指の幅を今の倍率で m に直して送る。
    radius_m: RoadsAtRadiusM
    # 地図が今塗っている路面タイルのコマの印（路面タイルの`frame`と同じ）。省くと時刻で変わらない規制だけで層の値を求める。
    frame: TimeFrameKey | None = None


@router.get("/api/region/time-frames")
async def region_time_frames(time_frames: TimeFrameService = Depends(get_time_frame_service)) -> TimeFrames:
    """時刻で変わる値（路面タイル・風に依るレンズと道の窓）の、選べる出発時刻の範囲のコマの一覧。画面は出発の時刻を含むコマの
    印だけを要求に載せ、今のコマが終わったときと一定の間隔で読み直す。"""
    return await time_frames.frames()


@router.post("/api/region/roads-at")
async def region_roads_at(
    body: RoadsAtRequest,
    http_request: Request,
    region_service: RegionService = Depends(get_region_service),
    time_frames: TimeFrameService = Depends(get_time_frame_service),
) -> list[RoadAt]:
    """押した所に近い道のフィーチャー（近い順）。フィーチャーはズーム`z`の路面タイルと同じ選び方の区間をつなぎ、地図の線の層の値は
    コマの印`frame`の時刻で求めるので、地図は道のタイルを読まずに道の小窓を開ける。今の一覧に無い印は409。押した位置を URL に
    残さないよう POST で受ける。"""
    enforce_rate_limit(http_request, "roads-at", settings.roads_at_rate_limit_per_minute)
    return await region_service.roads_at(body.longitude, body.latitude, body.z, body.radius_m, body.frame, time_frames)


@router.post("/api/region/road-inspector")
async def region_road_inspector(
    body: RoadInspectorRequest,
    http_request: Request,
    road_inspector: RoadInspectorService = Depends(get_road_inspector_service),
) -> RoadInspection | None:
    """道の窓。押したフィーチャー（押した線の区間）の道の一次属性（highway/tags）と、その区間のレンズの値（地図のレンズ
    `/api/region/lens-tiles`と同じ区間ごとの値を両方の向きで）。道は鍵の道の番号の完全一致で引く（交差点付近での取り違え対策）。
    見つからなければnull。
    """
    # 道を押すたびの単発リクエストなので、タイル向けの上限を流用せず専用の上限を使う。
    enforce_rate_limit(http_request, "road-inspector", settings.road_inspector_rate_limit_per_minute)
    return await road_inspector.inspect(
        body.feature_key, body.bearing_deg, body.lens_id, body.frame, body.road_surface_frame, body.wind, body.speed_kmh,
        body.cost_preference, body.settings,
    )

import asyncio
import logging
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from functools import partial

import numpy as np
import shapely

from app.domain.cost_preference import CostPreference
from app.domain.lens_values import RoadInspection
from app.domain.map_display import TRAFFIC_REGULATION_ATTRIBUTION
from app.domain.region import (
    ROAD_AT_PROPERTIES,
    ROAD_SURFACE_ALL_WAYS_MIN_ZOOM,
    ROAD_SURFACE_TILE_MIN_ZOOM,
    ROAD_TILE_MIN_ZOOM,
    ROADS_AT_LIMIT,
    BoundingBox,
    RoadAt,
    draws_dense_points,
    tile_bounds_lonlat,
)
from app.domain.primary_attributes import PRIMARY_ATTRIBUTES
from app.domain.registry import TileKind
from app.domain.regulation_reference import reference_features
from app.domain.road_classes import RoadClassDefinitions
from app.domain.geo import degrees_covering_m
from app.domain.hard_filters import HARD_FILTER_PROPERTY
from app.domain.road_network import RoadNetwork, rows_in_bbox, rows_in_bounds
from app.domain.road_features import (
    drawn_regulation_variant,
    feature_lines,
    feature_materials,
    layer_codes,
    layer_values_at,
    map_edges,
    materials_at,
    map_features,
    nearest_features,
    parse_feature_key,
    road_layer_columns,
    road_surface_tile,
    travel_rows,
    undrawn_edges,
)
from app.domain.model_settings import ModelSettings, current_model_settings
from app.domain.road_class_catalog import RoadClassCatalog, road_class_catalog
from app.domain.route_profiles import PublishedRouteProfile, current_route_profiles
from app.domain.strict_model import StrictModel
from app.domain.tuning import REBUILT_CLIENT_TUNING_IDS, client_tuning_values
from app.infrastructure.debug_log import log_external_call
from app.infrastructure.footpath_tile_sql import FOOTPATH_TILE_MVT_SQL
from app.infrastructure.point_tile_layers import POINT_TILE_LAYERS, PointTileLayer, check_point_tile_layers
from app.infrastructure.road_graph_repository import RoadGraphRepository
from app.infrastructure import road_network_store
from app.infrastructure.vector_tile import (
    FOOTPATH_LAYER_NAME, LENS_LAYER_NAME, REGULATION_REFERENCE_LAYER_NAME, ROAD_SURFACE_LAYER_NAME, encode_empty_tile,
)
from app.infrastructure.media_types import MVT_CONTENT_TYPE
from app.infrastructure.region_tile_cache import MVT_TILE_GENERATIONS, serve_region_tile
from app.services.lens_service import LensService
from app.services.time_frame_service import TimeFrameService

logger = logging.getLogger("ridecompass.region_service")

# z・x・yとその範囲（経度・緯度）から、PostGISが生成したタイル1枚を返す読み出し。
_TileReader = Callable[[int, int, int, BoundingBox], Awaitable[bytes | None]]


@dataclass(frozen=True)
class RoadTileLayer:
    """道の線のタイル1つ（`/api/region/road-tiles/{name}`）。どの層も同じキャッシュで配る。焼く関数`read`は、この宣言を受け取って
    名前とレイヤー名を読む。"""

    #: 配信のパス・キャッシュのパスに入る名前。
    name: TileKind
    #: タイルの中のレイヤー名（MapLibreのsource-layer）。
    source_layer: str
    #: 配る一番引いたズーム。
    min_zoom: int
    #: 出発の時刻を含む路面タイルのコマの印`frame`を読むか。読まない層は時刻によらず焼き、印を付けた要求を断る。
    timed: bool
    read: Callable[["RegionService", "RoadTileLayer", int, int, int, str | None, TimeFrameService], Awaitable[bytes]]
    #: その層を地図に出している間だけ出す出典（ルートと常設の表示には使わない出典）。無ければNone。
    attribution: str | None = None


@dataclass(frozen=True)
class _InspectedRoad:
    highway: str
    tags: dict[str, str]


class ClientConfigResponse(StrictModel):
    # フロントが使う較正値（id → いま効いている値、`domain/tuning.py`が宣言。作り直しで効く値は作り直しに使った値）。
    client_tuning: dict[str, float]
    # 事故データの収録年（地図の点が読む取込の宣言そのもの）。地図の説明文が範囲を書くために使う。表示側に文字列で
    # 持つと、取り込み直したときに黙って食い違う。
    accident_years: list[int]
    # 道の区分（`domain/road_class_catalog.py: road_class_catalog`）。
    road_classes: RoadClassCatalog
    # 公開したひな形（`domain/route_profiles.py: RouteProfiles.published`。並びは画面に出す順）。
    route_profiles: list[PublishedRouteProfile]


class RegionService:
    """候補ルートに紐づかない「地域全体」のレイヤーを、XYZベクタタイルとして配る。

    カバレッジ外は空タイルを返し、DB障害は投げる（503）。取れなかったときに別の経路から取り直すフォールバックは持たない。
    """

    def __init__(self, repository: RoadGraphRepository):
        self._repository = repository

    async def _get_tile(
        self,
        *,
        read_tile: _TileReader,
        kind: TileKind,
        empty_tile: bytes,
        external_call_name: str,
        z: int, x: int, y: int,
        variant: str = "",
    ) -> bytes:
        async def fetch_tile(fields: dict) -> bytes | None:
            """PostGIS側（ST_AsMVT）でタイル1枚分のMVTを丸ごと生成する。

            `read_tile`は「カバレッジ外はNone・カバレッジ内0件は空バイト列」という契約を
            満たすこと。DB障害は投げる。
            """
            # カバレッジ判定（取込の宣言した範囲か）はMVT生成と同じ1クエリへ畳み込まれて
            # いる（DBの往復1回分を節約。repository側のdocstring参照）。
            tile_bytes = await read_tile(z, x, y, tile_bounds_lonlat(z, x, y))
            if tile_bytes is None:
                # 取込範囲外は取得できないのが正常な場合で、WARNINGにしない（地図を範囲の外へ動かすたびに出る）。
                fields["postgis"] = "uncovered"
                return None
            fields["postgis"] = "hit"
            return tile_bytes

        return await serve_region_tile(
            kind=kind,
            generation=MVT_TILE_GENERATIONS[kind],
            z=z, x=x, y=y,
            extension="pbf",
            empty_tile=empty_tile,
            content_type=MVT_CONTENT_TYPE,
            external_call_name=external_call_name,
            fetch_tile=fetch_tile,
            variant=variant,
        )

    async def get_road_surface_tile(self, layer: RoadTileLayer, z: int, x: int, y: int, frame: str | None,
                                    time_frames: TimeFrameService) -> bytes:
        """地図の道の線のタイル。フィーチャーごとの地図の線の層の値と曲がる所の禁止の標識（`domain/road_features.py: road_surface_tile`）を焼く。路面タイルのコマの印`frame`を
        渡すと、どのズームでも、規制の当たる道の区分と0次ハードフィルタと生成が辿れる向きをそのコマの始まりの時刻に効く規制で焼き、持ちはタイルが
        描く道の規制の効き方（`domain/road_features.py: drawn_regulation_variant`）で分ける。今の一覧に無い印は投げる。"""
        definitions = current_model_settings().road_classes
        # 規制のコマ・規制の効き方・タイルの値が同じ世代を読むよう、道路網はここで1回だけ読む（ディスクの置き場なので、
        # イベントループの外で）。
        network = await asyncio.to_thread(road_network_store.current)
        timed_at = await time_frames.road_surface_at(frame, network)
        # タイルに掛かる区間の行は、規制の効き方の印とタイルの値の両方が読むので1回だけ求める（印が要らず持ちに当たれば求めない）。
        rows: np.ndarray | None = None
        variant = ""
        if timed_at is not None:
            rows = await asyncio.to_thread(rows_in_bounds, network, tile_bounds_lonlat(z, x, y))
            variant = await asyncio.to_thread(drawn_regulation_variant, network, z, rows, definitions, timed_at, turn_signs=True)
            if not variant:
                timed_at = None

        async def read_tile(z: int, x: int, y: int, bbox: BoundingBox) -> bytes | None:
            # 引いたズームのタイルの数万本の道の値と形を並べるのは、イベントループの外で行う。
            tile_rows = rows if rows is not None else await asyncio.to_thread(rows_in_bounds, network, bbox)
            keys, shapes, layer_values = await asyncio.to_thread(road_surface_tile, network, z, tile_rows, definitions,
                                                                 timed_at)
            return await self._repository.get_road_feature_tile_mvt(layer.source_layer, z, x, y, bbox, keys, shapes,
                                                                    layer_values)

        return await self._get_tile(
            read_tile=read_tile,
            kind=layer.name,
            empty_tile=encode_empty_tile(layer.source_layer),
            external_call_name=f"region:{layer.name}-tile",
            z=z, x=x, y=y, variant=variant,
        )

    async def get_regulation_reference_tile(self, layer: RoadTileLayer, z: int, x: int, y: int) -> bytes:
        """地図の参考の層（警察の台帳の交通規制）のタイル。一時停止と曲がる所の点は、密な点を載せるズーム（`domain/region.py: draws_dense_points`）だけに載せる。
        そのズームの路面タイルが描かない区間（`domain/road_features.py: undrawn_edges`）の規制は載せない（自転車の通行規制の層と同じ道に描く）。"""

        async def read_tile(z: int, x: int, y: int, bbox: BoundingBox) -> bytes | None:
            hits, slots = await self._repository.get_reference_regulations(bbox, points=draws_dense_points(z))
            if hits:
                network = await asyncio.to_thread(road_network_store.current)
                undrawn = undrawn_edges(network, z, np.array([hit.osm_way_id for hit in hits]),
                                        np.array([hit.segment_index for hit in hits]), current_model_settings().road_classes)
                hits = [hit for hit, left_out in zip(hits, undrawn.tolist(), strict=True) if not left_out]
            keys, shapes, values = reference_features(hits, slots)
            return await self._repository.get_road_feature_tile_mvt(layer.source_layer, z, x, y, bbox, keys, shapes, values)

        return await self._get_tile(
            read_tile=read_tile,
            kind=layer.name,
            empty_tile=encode_empty_tile(layer.source_layer),
            external_call_name=f"region:{layer.name}-tile",
            z=z, x=x, y=y,
        )

    async def encode_lens_tile(self, z: int, x: int, y: int, keys: Sequence[str], shapes: Sequence[bytes],
                               materials: Mapping[str, Mapping[str, float]]) -> bytes:
        """地図のレンズのタイル（`services/lens_service.py: LensService.lens_tile`）を、路面タイルと同じ焼き方で組む——同じ道の形に、
        道ごとの材料をプロパティで載せる。取込範囲の外は空のタイル。"""
        tile = await self._repository.get_road_feature_tile_mvt(LENS_LAYER_NAME, z, x, y, tile_bounds_lonlat(z, x, y), keys,
                                                               shapes, materials)
        return encode_empty_tile(LENS_LAYER_NAME) if tile is None else tile

    async def get_footpath_tile(self, layer: RoadTileLayer, z: int, x: int, y: int) -> bytes:
        """地図の歩行者用の道の層（`domain/footpaths.py`）のタイル。"""
        return await self._get_tile(
            read_tile=partial(self._repository.get_tile_mvt, FOOTPATH_TILE_MVT_SQL, layer.source_layer),
            kind=layer.name,
            empty_tile=encode_empty_tile(layer.source_layer),
            external_call_name=f"region:{layer.name}-tile",
            z=z, x=x, y=y,
        )

    async def get_point_tile(self, layer: PointTileLayer, z: int, x: int, y: int) -> bytes:
        """点のレイヤー（`infrastructure/point_tile_layers.py`）のタイル。どのレイヤーも同じ道で配る。"""
        return await self._get_tile(
            read_tile=partial(self._repository.get_tile_mvt, layer.sql, layer.source_layer),
            kind=layer.name,
            empty_tile=encode_empty_tile(layer.source_layer),
            external_call_name=f"region:{layer.name}-tile",
            z=z, x=x, y=y,
        )

    async def inspected_road(self, osm_way_id: int) -> _InspectedRoad | None:
        """道の窓が出す、押した道の一次属性。

        引き直しの鍵は押したフィーチャーの鍵の道の番号で、クリック地点の緯度経度から道を空間マッチで選ばない——交差点
        付近など複数の道路が近接する場所で、実際にクリックされたフィーチャーとは別の道路を拾う。

        該当wayが無ければNone。DB障害は投げる。
        """
        with log_external_call("region:road-inspector", osm_way_id=osm_way_id) as fields:
            way_tags_result = await self._repository.get_way_tags_by_osm_way_id(osm_way_id)
            if way_tags_result is None:
                fields["lookup"] = "not_found"
                return None
            fields["lookup"] = "ok"
            highway, tags = way_tags_result
            return _InspectedRoad(highway, tags)

    async def roads_at(self, lon: float, lat: float, z: int, radius_m: float, frame: str | None,
                       time_frames: TimeFrameService) -> list[RoadAt]:
        """押した所に近い道（近い順、最大`ROADS_AT_LIMIT`本。`_roads_at`）。道のタイルを読まずに道を押せるようにする。地図の線の
        層の値は、路面タイルのコマの印`frame`（路面タイルと同じ。省くと時刻で変わらない規制だけ）の時刻で求める。今の一覧に無い
        印は投げる。"""
        network = await asyncio.to_thread(road_network_store.current)
        at = await time_frames.road_surface_at(frame, network)
        with log_external_call("region:roads-at", z=z) as fields:
            found = await asyncio.to_thread(_roads_at, network, lon, lat, z, radius_m, current_model_settings().road_classes, at)
            names = await self._repository.get_way_names(sorted({way_id for way_id, _ in found})) if found else {}
            fields["found"] = len(found)
        return [road.model_copy(update={"properties": {**road.properties, **{
            ROAD_AT_PROPERTIES[column]: value for column, value in zip(("name", "ref"), names.get(way_id, (None, None)),
                                                                             strict=True) if value is not None}}})
                for way_id, road in found]

    async def get_client_config(self) -> ClientConfigResponse:
        """画面が起動のときに1回取る、再デプロイなしに変わる値。区分と較正値はプロセス内の値で、事故の収録年と作り直しで効く
        較正値だけがDBを見る。"""
        settings = current_model_settings()
        with log_external_call("region:rebuilt-client-tuning"):
            rebuilt = await self._repository.get_recorded_tuning(REBUILT_CLIENT_TUNING_IDS)
        # 事故の収録年の正本は、地図の点が読む取込の素性（`source_runs.origin`）だけにする。
        with log_external_call("region:accident-years-covered") as fields:
            years = await self._repository.get_accident_years()
            fields["years_covered"] = len(years)
        return ClientConfigResponse(
            client_tuning={**client_tuning_values(settings.tuning), **rebuilt},
            accident_years=years,
            road_classes=road_class_catalog(settings.road_classes, settings.tuning),
            route_profiles=current_route_profiles().published(),
        )

    async def get_ingested_area(self) -> BoundingBox | None:
        """サービスの対象範囲（取り込んだ道路の範囲）。気象庁タイルのプリウォームが、ここから
        範囲を引く——範囲を持つのは取込の宣言だけで、取込範囲を広げればタイルも同じ範囲へ広がる。

        道路をまだ取り込んでいないときはNone（WARNING）。
        """
        with log_external_call("region:ingested-area") as fields:
            area = await self._repository.get_ingested_area()
            fields["ingested"] = area is not None
            if area is None:
                logger.warning("道路の取込が成功した記録が無く、対象範囲が決まらない")
            return area


#: 名前→道の区間の線のタイル。
ROAD_TILE_LAYERS: dict[str, RoadTileLayer] = {
    layer.name: layer
    for layer in (
        RoadTileLayer(name="road_surface", source_layer=ROAD_SURFACE_LAYER_NAME, min_zoom=ROAD_SURFACE_TILE_MIN_ZOOM, timed=True,
                      read=lambda service, layer, z, x, y, frame, time_frames: service.get_road_surface_tile(layer, z, x, y, frame,
                                                                                                             time_frames)),
        RoadTileLayer(name="regulation_reference", source_layer=REGULATION_REFERENCE_LAYER_NAME, min_zoom=ROAD_TILE_MIN_ZOOM,
                      timed=False,
                      read=lambda service, layer, z, x, y, _frame, _time_frames: service.get_regulation_reference_tile(layer, z, x, y),
                      attribution=TRAFFIC_REGULATION_ATTRIBUTION),
        # 地図が細い道を描き始めるズームから配る。
        RoadTileLayer(name="footpath", source_layer=FOOTPATH_LAYER_NAME, min_zoom=ROAD_SURFACE_ALL_WAYS_MIN_ZOOM, timed=False,
                      read=lambda service, layer, z, x, y, _frame, _time_frames: service.get_footpath_tile(layer, z, x, y)),
    )
}

check_point_tile_layers(POINT_TILE_LAYERS, PRIMARY_ATTRIBUTES, [layer.source_layer for layer in ROAD_TILE_LAYERS.values()])


def _roads_at(network: RoadNetwork, lon: float, lat: float, z: int, radius_m: float, definitions: RoadClassDefinitions,
              at: datetime | None) -> list[tuple[int, RoadAt]]:
    """押した所に近い、ズーム`z`の生成が通りうるフィーチャー（近い順、最大`ROADS_AT_LIMIT`本）の道の番号と、道の名前の無い答え。
    フィーチャーは、載せる材料と辿れる向きと地図の線の層の値（時刻`at`。路面タイルと同じ値）が全部同じ隣り合う区間をつなぐ。
    押した所によらず同じ線になるよう、道の全区間からつなぐ。線はタイルで切らない全体（経度, 緯度）。イベントループの外で呼ぶ。"""
    reach = degrees_covering_m(radius_m)
    edges, touched = map_edges(network, z, rows_in_bbox(network, lon - reach, lat - reach, lon + reach, lat + reach),
                               definitions, whole_ways=True)
    all_day = feature_materials(network, edges.keys, edges.shape_rows)
    travel = travel_rows(network, edges, at)
    materials = materials_at(all_day, travel)
    along, against = travel.directions()
    layers = road_layer_columns(network, edges, definitions, at, all_day, travel)
    features, first = map_features(edges, touched, np.column_stack([materials.tile_values(), along, against, layer_codes(layers)]),
                                   layers[HARD_FILTER_PROPERTY].codes == 0)
    picked = nearest_features(network, features, lon, lat, radius_m, ROADS_AT_LIMIT)
    found = features.take(picked)
    roads = []
    for line, key, way_id, edge in zip(feature_lines(network, found), found.keys, found.way_ids.tolist(), first[picked].tolist(),
                                       strict=True):
        properties = {ROAD_AT_PROPERTIES["feature_key"]: key, **materials.tile_properties(edge)}
        roads.append((way_id, RoadAt(properties=properties, layers=layer_values_at(layers, edge),
                                     shape=[(float(x), float(y)) for x, y in shapely.get_coordinates(line)],
                                     travel_along=bool(along[edge]), travel_against=bool(against[edge]))))
    return roads


class RoadInspectorService:
    """道の窓。押したフィーチャー（押した線の区間）の道の一次属性と、その区間のレンズの値を、地図のレンズと同じ部品
    （`services/lens_service.py: LensService.inspect`）から出す——押した線の区間で地図と同じ1kmあたりの秒を足した値になる。"""

    def __init__(self, region_service: RegionService, lens: LensService):
        self._region_service = region_service
        self._lens = lens

    async def inspect(
        self, feature_key: str, bearing_deg: float | None, lens_id: str | None, frame: str | None,
        road_surface_frame: str | None, wind: bool, speed_kmh: float, cost_preference: CostPreference, settings: ModelSettings,
    ) -> RoadInspection | None:
        """押したフィーチャー`feature_key`の道が見つからないか、鍵の形が違う・区間が配列に無い・路面タイルのコマの印
        `road_surface_frame`（省略すると時刻で変わらない規制だけ）の時刻に生成が通らない区間を含めば
        （`domain/road_features.py: routable_feature_of`）None。路面タイルのコマの印が今の一覧に無ければ投げる。"""
        parsed = parse_feature_key(feature_key)
        road = None if parsed is None else await self._region_service.inspected_road(parsed[0])
        if road is None:
            return None
        lens = await self._lens.inspect(feature_key, bearing_deg, lens_id, frame, road_surface_frame, wind, speed_kmh,
                                        cost_preference, settings)
        if lens is None:
            return None
        return RoadInspection(highway=road.highway, tags=road.tags, lens=lens)

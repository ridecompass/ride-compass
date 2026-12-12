"""地図のレンズの道ごとの値の配信（ルートを出す前の地図の道と道の窓）。

タイルに入る区間は路面タイルと同じ選び方で取込範囲全体の道の網（`infrastructure/road_network_store.py: current`）から選び
（`domain/road_features.py: map_edges`）、区間ごとの値を探索と同じ部品で求め（`domain/lens_values.py`）、焼く値が同じ隣り合う区間を
つなぐ（`domain/road_features.py: map_features`）。地図へは、フィーチャーの形に材料を載せたタイル（MVT）で配り、そのバイト列のまま
プロセスの中で持つ。鍵には値を変える入力だけを入れる（`_response_inputs`）。
"""

import asyncio
import math
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta

import numpy as np
import shapely
from cachetools import LRUCache

from app.domain.cost_preference import CostPreference
from app.domain.wind_context import WeatherContext
from app.domain.gradient import ROAD_BEARING_LEAF
from app.domain.ledger_costs import ledger_parameters
from app.domain.model_settings import ModelSettings
from app.domain.lens_values import (
    LensFactInputs,
    LENS_AGAINST_LEAF,
    LENS_ALONG_LEAF,
    LENS_ROAD_BEARING_DECIMALS,
    LensFeatures,
    LensInspection,
    LensTable,
    lens_conditions,
    lens_inspection,
    lens_table,
    lens_features,
    map_lens,
    painted_direction,
)
from app.domain.lens_total import TOTAL_LENS_ID, round_lens_values
from app.domain.geo import LatLonPoint
from app.domain.region import bbox_covering_points, tile_bounds_lonlat
from app.domain.road_features import (
    MapFeatures,
    feature_lines,
    drawn_regulation_variant,
    map_edges,
    map_features,
    routable,
    routable_feature_of,
    travel_rows,
)
from app.domain.road_network import MaterialFills, RoadNetwork, material_arrays_of, rows_in_bounds, slice_rows
from app.domain.attributes import EdgeMaterialColumns
from app.domain.time_zone import JST, as_series_time
from app.domain.wind import WeatherForecastSeries, nearest_hour
from app.infrastructure import road_network_store
from app.infrastructure.cache_identity import canonical_json, dynamic_tile_key, model_settings_signature
from app.infrastructure.debug_log import log_external_call, mark_failed
from app.infrastructure.msm_client import MsmUnavailableError
from app.services.graph_service import network_burden_fills, network_classes
from app.services.weather_service import WeatherService
from app.services.time_frame_service import TimeFrameService

_CATEGORY = "region:lens"

#: タイルのズーム・x・yと、道の鍵と、同じ並びの道の形（経度・緯度のWKB）と、鍵→材料の名前→値から、地図のレンズのタイル（MVT）を組む。
LensTileEncoder = Callable[[int, int, int, Sequence[str], Sequence[bytes], Mapping[str, Mapping[str, float]]], Awaitable[bytes]]

#: 地図の応答の持ちの上限（バイト）。生成以外のために取り置くメモリ（`services/graph_service.py: RESERVED_BYTES`）の
#: 内側に収める。
RESPONSE_CACHE_BYTES = 256 * 1024**2


def new_response_cache() -> LRUCache[str, bytes]:
    """地図の応答（タイルのバイト列）の持ち。バイト数で上限を持ち、使われていないものから押し出す。"""
    return LRUCache(maxsize=RESPONSE_CACHE_BYTES, getsizeof=len)


@dataclass(frozen=True)
class _TileEdges:
    """タイルの区間ごとのフィーチャー（`domain/road_features.py: map_edges`）と、区間ごとにタイルに掛かるか・生成が通りうるか
    （レンズの値の表の行は、生成が通りうる区間の順）。"""

    edges: MapFeatures
    touched: np.ndarray
    kept: np.ndarray


@dataclass(frozen=True)
class _LensInputs:
    """フィーチャーのレンズの値を求める、風に依らない入力（フィーチャーと行・材料・欠けを埋める材料の平均と道のストレスの重さの
    平均・行の向きの登り）。"""

    features: LensFeatures
    materials: EdgeMaterialColumns
    fills: MaterialFills
    burden_fills: Mapping[str, float]
    elevation_gain_m: np.ndarray


#: 風の格子を引く矩形を、区間の中点の並ぶ矩形から広げる幅（km）。中点の並ぶ矩形は、南北・東西にまっすぐな道で幅0になる。格子点は
#: 格子の原点から数えるので、広げても区間が引く格子点は変わらない。
_LATTICE_MARGIN_KM = 0.1


class LensService:
    def __init__(self, weather_service: WeatherService, responses: LRUCache[str, bytes], time_frames: TimeFrameService):
        self._weather_service = weather_service
        self._responses = responses
        self._time_frames = time_frames

    async def lens_tile(self, lens_id: str, z: int, x: int, y: int, frame: str | None, road_surface_frame: str | None,
                        speed_kmh: float, preference: CostPreference, settings: ModelSettings,
                        encode: LensTileEncoder) -> bytes | None:
        """レンズ`lens_id`の、レンズのコマの印`frame`（省略すると今）の風と巡航速度`speed_kmh`と利用者の値`preference`（つまみと倍率。
        ルート生成と同じ値で塗る）での地図のタイル: 路面タイルと同じ選び方の道の形に、フィーチャーごとの材料（`_painted_features`）を
        載せたもの（`encode`が組む）。載せる道は、路面タイルのコマの印`road_surface_frame`（省略すると時刻で変わらない規制だけ）の
        時刻に生成が通りうる道（路面タイルが通れない道の印を描かない道）。知らないレンズか、利用者が無効にした軸のレンズ（表に無い）ならNone。風に依るレンズで、風を読めない・時刻が予報の範囲の外・
        今の一覧に無い印なら投げる（風に依らないレンズは`frame`を読まない）。路面タイルのコマの印が今の一覧に無くても投げる。
        較正値・区分・軸の定義は写し`settings`だけを読む。"""
        conditions = lens_conditions(settings.cost_axes).get(lens_id)
        if conditions is None:
            return None
        at = await self._time_frames.lens_at(frame) if "at" in conditions else None
        # 道路網は規制のコマと鍵と値で同じ世代を使うよう、ここで1回だけ読む（読むのはディスクの置き場なので、イベントループの外で）。
        network = await asyncio.to_thread(road_network_store.current)
        regulated_at = await self._time_frames.road_surface_at(road_surface_frame, network)
        # 持ちはタイルが描く道の規制の効き方で分ける。コマの印を受けた要求は、描く道があれば印を省いた要求と持ちを分ける。
        # 区間の行は、印を作るときだけ鍵より先に読み、ほかは持ちに外れたときだけ読む。
        rows: np.ndarray | None = None
        variant = ""
        if regulated_at is not None:
            rows = await asyncio.to_thread(rows_in_bounds, network, tile_bounds_lonlat(z, x, y))
            variant = await asyncio.to_thread(drawn_regulation_variant, network, z, rows, settings.road_classes,
                                            regulated_at, turn_signs=False)
        with log_external_call(_CATEGORY, z=z, x=x, y=y) as fields:
            key = dynamic_tile_key("lens", road_network_store.directory_name(network.revision), model_settings_signature(settings),
                                   lens_id, z, x, y, _response_inputs(conditions, at, speed_kmh, preference,
                                                                      self._weather_service.forecast_version(), variant))
            cached = self._responses.get(key)
            fields["cache"] = "miss" if cached is None else "hit"
            if cached is not None:
                return cached
            if rows is None:
                rows = await asyncio.to_thread(rows_in_bounds, network, tile_bounds_lonlat(z, x, y))
            tile, inputs = await asyncio.to_thread(_tile_inputs, network, z, rows, regulated_at, settings)
            table, _ = await self._values(inputs, settings, at, speed_kmh, preference, fields, wind="at" in conditions)
            if lens_id not in table.values:
                return None
            body = await encode(z, x, y, *await asyncio.to_thread(_painted_features, network, tile, table,
                                                                  table.values[lens_id]))
            self._responses[key] = body
            return body

    async def inspect(self, feature_key: str, bearing_deg: float | None, lens_id: str | None, frame: str | None,
                      road_surface_frame: str | None, wind: bool, speed_kmh: float, preference: CostPreference,
                      settings: ModelSettings) -> LensInspection | None:
        """押したフィーチャー（鍵`feature_key`の区間をつないだもの）の、レンズのコマの印`frame`（省略すると今）の、地図と同じ区間ごとの
        秒を区間の長さぶん足したものと、その元の事実と、塗る向き（押した範囲の値を、走行方位`bearing_deg`（ルートの前の地図は
        None）でレンズ`lens_id`の地図と同じ木へ入れて選ぶ。塗っていない・知らないレンズなら総合の塗り方）。`wind`が偽か、風を読めない
        （予報が無い・時刻が予報の範囲の外）なら、風を読まずに求め、風で変わる軸と総合を載せない。そのときは塗る向きも風を読まない
        値で選ぶので、地図が風を読んだ値できつい向きを選んでいれば、向きが入れ替わりうる。鍵の形が違うか、区間が配列に無いか、路面タイルの
        コマの印`road_surface_frame`（省略すると時刻で変わらない規制だけ）の時刻に生成が通らない区間を含めば
        （`domain/road_features.py: routable_feature_of`）None。路面タイルのコマの印が今の一覧に無ければ投げる。"""
        network = await asyncio.to_thread(road_network_store.current)
        regulated_at = await self._time_frames.road_surface_at(road_surface_frame, network)
        with log_external_call(_CATEGORY) as fields:
            inputs = await asyncio.to_thread(_pressed_inputs, network, feature_key, regulated_at, settings)
            if inputs is None:
                return None
            if wind:
                try:
                    table, facts = await self._values(inputs, settings, await self._time_frames.lens_at(frame), speed_kmh,
                                                      preference, fields, wind=True)
                except MsmUnavailableError as exc:
                    mark_failed(fields, exc)
                    wind = False
            if not wind:
                table, facts = await self._values(inputs, settings, None, speed_kmh, preference, fields, wind=False)
        lenses = lens_conditions(settings.cost_axes)
        # 塗っていない・知らない・無効にした軸のレンズは、総合の塗り方で選ぶ。
        painted_id = lens_id if lens_id in lenses and lens_id in table.values else TOTAL_LENS_ID
        # 塗っている向きは、押した範囲の値（両向きの値を範囲の長さで均したものと範囲の向き。タイルと同じ桁に丸めた有限の値）を、
        # 地図と同じ式の木へ入れて選ぶ（押した範囲の中で地図の塗る向きが分かれていれば、範囲で選んだ向きになる）。
        along, against, road_bearing = _lens_leaves(table, table.values[painted_id])[0].tolist()
        painted = painted_direction(map_lens(lenses[painted_id], settings.tuning),
                                    math.nan if bearing_deg is None else bearing_deg, road_bearing, along, against)
        return lens_inspection(table.features, 0, painted, facts)

    async def _values(self, inputs: _LensInputs, settings: ModelSettings, at: datetime | None, speed_kmh: float,
                      preference: CostPreference, fields: dict[str, object], *, wind: bool
                      ) -> tuple[LensTable, LensFactInputs]:
        """入力`inputs`のレンズの値と、道の窓が引く事実の入力。`wind`が偽なら風を読まずに求める（風に依るレンズの値は無風の
        ものになる）。"""
        fields["directed_rows"] = int(inputs.materials.distance_m.size)
        weather = await self._weather(at, inputs.materials.mid_lat, inputs.materials.mid_lon) if wind else None
        return await asyncio.to_thread(_lens_table, inputs, settings, speed_kmh, preference, weather)

    async def _weather(self, at: datetime | None, mid_lat: np.ndarray, mid_lon: np.ndarray,
                       ) -> tuple[WeatherForecastSeries, datetime] | None:
        """区間の中点`mid_lat`・`mid_lon`を覆う格子の、時刻`at`（Noneは今）の予報。区間が無ければNone。"""
        if not len(mid_lat):
            return None
        target = as_series_time(at or datetime.now(JST))
        series = await asyncio.to_thread(self._weather_service.get_weather_forecast_lattice, bbox_covering_points(
            [LatLonPoint(float(mid_lat.min()), float(mid_lon.min())), LatLonPoint(float(mid_lat.max()), float(mid_lon.max()))],
            _LATTICE_MARGIN_KM))
        if not series.covers(target):
            raise MsmUnavailableError(f"MSMの天気の予報が、求める時刻 {target.isoformat()} を含みません")
        return series, target


def _lens_inputs(network: RoadNetwork, painted: MapFeatures, at: datetime | None, settings: ModelSettings) -> _LensInputs:
    """フィーチャー`painted`の、時刻`at`に生成が辿れる向きのレンズの値を求める、風に依らない入力。道路網ごとの初回に取込範囲全体の
    区分の列と平均を求めるのを含むので、イベントループの外で呼ぶ。"""
    features = lens_features(network, painted, travel_rows(network, painted, at))
    materials = material_arrays_of(slice_rows(network, network_classes(network, settings.road_classes), features.rows), settings.tuning)
    return _LensInputs(features, materials, MaterialFills(numeric_means=network.numeric_means),
                       network_burden_fills(network, settings), network.elevation_gain_m[features.rows])


def _tile_inputs(network: RoadNetwork, z: int, rows: np.ndarray, at: datetime | None, settings: ModelSettings
                 ) -> tuple[_TileEdges, _LensInputs]:
    """ズーム`z`のタイルに掛かる区間の行`rows`の区間と、そのうち時刻`at`に生成が通りうる区間ごとの入力（`_lens_inputs`）。レンズの
    タイルの鍵をタイルどうしで突き合わせる読み手は無いので、タイルに掛かる区間だけを読む。イベントループの外で呼ぶ。"""
    edges, touched = map_edges(network, z, rows, settings.road_classes, whole_ways=False)
    kept = routable(network, edges, at)
    return _TileEdges(edges, touched, kept), _lens_inputs(network, edges.take(np.flatnonzero(kept)), at, settings)


def _pressed_inputs(network: RoadNetwork, key: str, at: datetime | None, settings: ModelSettings) -> _LensInputs | None:
    """押したフィーチャーの鍵`key`の区間をつないだフィーチャー1つの入力（`_lens_inputs`）。時刻`at`に求められなければ
    （`domain/road_features.py: routable_feature_of`）None。イベントループの外で呼ぶ。"""
    pressed = routable_feature_of(network, key, at)
    return None if pressed is None else _lens_inputs(network, pressed, at, settings)


def _lens_table(inputs: _LensInputs, settings: ModelSettings, speed_kmh: float, preference: CostPreference,
               weather: tuple[WeatherForecastSeries, datetime] | None) -> tuple[LensTable, LensFactInputs]:
    components = None
    if weather is not None:
        series, target = weather
        components = WeatherContext.of(series, inputs.materials).components(series.time_index(target, 0.0))
    materials = inputs.materials
    return lens_table(inputs.features, materials.columns, materials.distance_m, materials.elevation_spans, settings,
                      ledger_parameters(preference, settings.tuning), speed_kmh, inputs.fills, inputs.burden_fills, components,
                      inputs.elevation_gain_m)


#: レンズの材料の名前（`_lens_leaves`の列の順。タイルへ焼き、道の窓が塗る向きを選ぶ）。
_LEAVES = (LENS_ALONG_LEAF, LENS_AGAINST_LEAF, ROAD_BEARING_LEAF)


def _lens_leaves(table: LensTable, values: np.ndarray) -> np.ndarray:
    """レンズの値`values`（`(フィーチャー, 辿る向き)`）の、フィーチャーごとのレンズの材料（`_LEAVES`の列。値は
    `domain/lens_total.py: round_lens_values`、道の向きは`LENS_ROAD_BEARING_DECIMALS`の桁で丸める）。NaN（辿れない向き・方位の無い道）と無限大（長さの無い区間）は値の無い材料（NaN）にする（タイルの
    値は有限の数だけ）。"""
    leaves = np.column_stack([round_lens_values(values), np.round(table.features.bearing_deg, LENS_ROAD_BEARING_DECIMALS)])
    return np.where(np.isfinite(leaves), leaves, np.nan)


def _painted_features(network: RoadNetwork, tile: _TileEdges, table: LensTable, values: np.ndarray
                      ) -> tuple[tuple[str, ...], list[bytes], dict[str, dict[str, float]]]:
    """タイルの生成が通りうる区間ごとのレンズの値`values`から、焼く材料（`_lens_leaves`。両向きの値と区間の道の向き）が全部同じ
    隣り合う区間をつないだフィーチャー（`domain/road_features.py: map_features`）の鍵と形（経度・緯度のWKB）と、鍵→材料（値の無い
    材料は載せない）。向きも同じ区間だけをつなぐので、つないだ線のどこでも地図が選ぶ辿る向きが同じになる。どちらの向きにも値の
    無いフィーチャーは材料を載せない——タイルは道の形でどのフィーチャーも持つので、材料の無い道が値の無い道になる。"""
    leaves = np.full((len(tile.edges), len(_LEAVES)), np.nan)
    leaves[tile.kept] = _lens_leaves(table, values)
    features, first = map_features(tile.edges, tile.touched, leaves, tile.kept)
    materials: dict[str, dict[str, float]] = {}
    for key, row in zip(features.keys, leaves[first].tolist(), strict=True):
        painted = {name: value for name, value in zip(_LEAVES, row, strict=True) if not math.isnan(value)}
        if LENS_ALONG_LEAF in painted or LENS_AGAINST_LEAF in painted:
            materials[key] = painted
    return features.keys, shapely.to_wkb(feature_lines(network, features)).tolist(), materials


def _response_inputs(conditions: Sequence[str], at: datetime | None, speed_kmh: float,
                     preference: CostPreference, forecast_version: str, regulation_variant: str) -> tuple[str, ...]:
    """地図の応答の値を変える入力。走る条件はレンズが依るものだけを入れる。利用者の値は受けたものを全部入れる。載せる道を決める
    規制の効き方の印`regulation_variant`（路面タイルのコマの印を省いた要求と、描く道の無いタイルは空）はどのレンズも入れる。

    時刻は、引く予報の版`forecast_version`と、時刻に最も近い予報の1時間のコマへ読み替える（同じコマの時刻は同じ風を引く。寄せ方は
    `domain/wind.py: nearest_hour`）。予報を読む範囲は今の正時から始まるので、その正時も入れる——
    入れないと、範囲の外へ出た時刻（断るべき要求）に前の正時の持ちを返す。"""
    inputs = [canonical_json(preference), f"regulation={regulation_variant}"]
    if "speed_kmh" in conditions:
        inputs.append(f"speed={speed_kmh!r}")
    if "at" in conditions:
        hour = timedelta(hours=1)
        now = as_series_time(datetime.now(JST))
        now_hour = now.replace(minute=0, second=0, microsecond=0)
        # コマは今の正時から数える（`datetime.min`から数えた時間を浮動小数にすると、µsの桁が落ちる）。
        slot = int(nearest_hour(((now if at is None else as_series_time(at)) - now_hour) / hour))
        inputs.append(f"wind={forecast_version}/{(now_hour - datetime.min) // hour}/{slot}")
    return tuple(inputs)

"""FastAPIアプリのOpenAPIスキーマをJSONへ書き出す。

フロントエンドの型生成（openapi-typescript、frontend/package.jsonのgenerate:api）の
入力になる。出力先をfrontend/src/types/generated/へ置いてコミットするのは、
(1) フロントの型生成・ビルドがbackendの起動なしで完結する、
(2) CIのドリフト検知（backendから再生成→git diffで差分が無いことを確認）が成立する、
の2点のため。レスポンスモデルを変更したら、このスクリプトとfrontendの
npm run generate:apiを実行して生成物を同じコミットに含めること。

**この生成物は契約だけを運ぶ**（名前・型・required・enum）。散文は`_strip_prose`が
落とす——載せると、docstringを直しただけで生成物が動き、追従のコミットを要求される。
散文は実行中のアプリの`/docs`・`/openapi.json`が配るため失われない。

実行方法（backendディレクトリから）:
    .venv\\Scripts\\python.exe scripts\\export_openapi.py
"""

import json
from typing import get_args
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.domain.map_marks import MAX_MAP_MARKS, MAX_RIDE_BAND_POINTS, MAX_RIDE_BAND_WIDTH_M, MIN_RIDE_BAND_WIDTH_M
from app.domain.route_request import (
    ASSUMED_SPEED_KMH,
    DEFAULT_MAX_ROUTES,
    MAX_ASSUMED_SPEED_KMH,
    MAX_ROUTE_DISTANCE_KM,
    MAX_ROUTES,
    MAX_WAYPOINTS,
    MIN_ASSUMED_SPEED_KMH,
    MIN_ROUTES,
)
from app.api.routers.debug_admin import LogLevelName
from app.api.routers.derived_database import DERIVED_DATABASE_PATH
from app.infrastructure.source_models import REGULATION_KIND_CODES, SOURCE_RUN_STATUS_LABELS
from app.infrastructure.point_tile_layers import POINT_TILE_LAYERS
from app.infrastructure.vector_tile import LENS_LAYER_NAME
from app.infrastructure.road_tile_layers import ROAD_TILE_LAYERS
from app.main import app
from app.domain.address_area import ADDRESS_AREA_LEVELS
from app.domain.geo import COMPASS_LABELS, EARTH_RADIUS_KM
from app.domain.place_search import (
    PLACE_KIND_LABELS,
    PLACE_MATCH_LEVEL_LABELS,
    PLACE_PREDICTION_DELAY_SECONDS,
    PLACE_PREDICTION_MIN_LENGTH,
    PlaceKind,
    PlaceMatchLevel,
)
from cross_language_expectations import EXPECTATIONS
from app.domain.weather_elements import (
    LEVELS_OF_SCALE,
    MSM_FORECAST_HOURS,
    WEATHER_ELEMENTS,
    WEATHER_LAYER_GROUPS,
    WeatherElement,
    weather_element_deliveries,
    weather_element_tile,
)
from app.domain.cycling_speed import CRUISE_SPEED_LABEL, TRAVEL_MODEL_WORDING
from app.domain.road_classes import NO_DATA_VALUE
from app.domain.attributes import VALUE_SEPARATOR
from app.domain.map_display import (
    ALWAYS_SHOWN_ATTRIBUTIONS,
    MODEL_VALUE_DISCLAIMER,
    AXIS_LAYER_SPECS,
    LayerText,
    LEGEND_SHARED_ROWS,
    MAP_LAYER_CATEGORIES,
    MAP_LAYERS,
    map_layer_label,
    MapLayerSpec,
    ROUTE_ARROW_HALO_SCALE,
    RIDE_BAND_DISPLAY,
    ROUTE_ARROW_SIZE_BY_ZOOM,
    ROUTE_ARROW_SPACING_PX,
    ROUTE_CASING_WIDTHS_PX,
    ROUTE_LINE_OPACITIES,
    ROUTE_LINE_WIDTHS_PX,
    ROUTE_SPLICE_DASH,
    ROUTE_SPLICE_END_PX,
    ROUTE_SPLICE_FIT_MAX_ZOOM,
    AREA_OPACITY,
    ELEVATION_SATURATION,
    LANDCOVER_OPACITY,
    HAZARD_OPACITY,
    FLOOD_LINE_WIDTH_BY_ZOOM,
    RAINBAND_OUTLINE_CASING_WIDTH_PX,
    RAINBAND_OUTLINE_WIDTH_PX,
    WEATHER_MARK_FRAME_PX,
    HAZARD_MARK_SPACING_PX,
    HILLSHADE_EXAGGERATION,
    HILLSHADE_HIGHLIGHT_COLOR,
    HILLSHADE_ILLUMINATION_DEG,
    HILLSHADE_METHOD,
    HILLSHADE_SHADOW_COLOR,
    MARK_SIZE_BY_ZOOM,
    LIGHTNING_ICON_SCALE,
    TERRAIN_EXAGGERATION,
    WIND_FULL_SCALE_MS,
    WIND_ICON_SCALE_RANGE,
    POINT_OPACITY_BY_ATTR,
    POINT_RADIUS_PX,
    POINT_ICON_SIZE_PX,
    POINT_COUNT_TEXT_HALO_WIDTH_PX,
    POINT_COUNT_TEXT_SIZE_PX,
    POINT_COUNT_PROPERTY,
    POINT_MEMBERS_PROPERTY,
    POINT_SOURCE_KEY_PROPERTY,
    POINT_STROKE_WIDTH_PX,
    SEGMENT_NEARBY_POINT_MAX_DISTANCE_M,
    ROAD_INSPECTED_WIDTH_PX,
    ROAD_INSPECTED_POINT_PX,
    ROAD_INSPECTED_RING_STROKES_PX,
    AVOIDANCE_RAIL_WIDTH_PX,
    AVOIDANCE_RAIL_GAP_PX,
    AVOIDANCE_AVOIDED_DASH,
    ROAD_KNOWN_OPACITY,
    ROAD_LINE_WIDTH_PX,
    ROAD_TRACK_OFFSET_STEP_PX,
    NO_DATA_DASH,
    ROAD_UNKNOWN_OPACITY,
    MAP_LAYER_DATA_NATURES,
    MAP_LAYER_DATA_SOURCES,
    MAP_OVERLAY_GROUPS,
)
from app.domain.footpaths import footpath_display
from app.domain.regulation_display import regulation_display
from app.domain.warning_display import WARNING_BADGE_DISPLAY
from app.domain.weather_display import (
    WEATHER_CATEGORIES,
    LINEAR_RAINBAND_OUTLINE_CASING_COLOR,
    LINEAR_RAINBAND_OUTLINE_COLOR,
    PRECIPITATION_COLOR_STOPS,
    WIND_CALM_BELOW_MS,
    WIND_SPEED_COLOR_STOPS,
    tile_pixel_colors,
)
from app.domain.display_palette import (
    BASEMAP_DARK_ICON_OPACITY_SCALE,
    BASEMAP_DARK_LIGHTNESS_RANGE,
    BASEMAP_DARK_SATURATION_SCALE,
    SEMANTIC_COLORS,
    SEMANTIC_COLORS_ON_DARK,
    resolved_display_axes,
)
from app.api.routers.gsi_tile import TERRAIN_TILE_URL
from app.services.terrain_tile_service import TERRAIN_TILE_REVISION
from app.domain.gsi_tiles import (
    GSI_TILE_SIZE_PX,
    RELIEF_ATTRIBUTION,
    RELIEF_MAX_ZOOM,
    RELIEF_TILE_URL,
    TERRAIN_MAX_ZOOM,
)
from app.domain.terrain_rgb import TERRAIN_RGB_BASE_M, TERRAIN_RGB_UNIT_M
from app.domain.landcover import (
    LANDCOVER_CLASSES,
    LANDCOVER_TILE_MAX_ZOOM,
    LANDCOVER_TILE_MIN_ZOOM,
    LANDCOVER_TILE_SIZE_PX,
)
from app.infrastructure.cache_identity import LANDCOVER_TILE_VERSION
from app.domain.jma_tile_specs import JMA_ELEMENTS, JMA_RASTER_TILE_SIZE_PX, JMA_TILE_MIN_ZOOM, effective_max_zoom
from app.domain.material_catalog import MATERIAL_CATALOG, display_axis_missing_semantics
from app.domain.material_coverage_spec import MISSING_SEMANTICS_DISPLAY, POPULATION_LABELS
from app.domain.primary_attributes import PRIMARY_ATTRIBUTES
from app.domain.region import (
    MAX_MERCATOR_LATITUDE,
    ROAD_AT_PROPERTIES,
    ROAD_TILE_MAX_ZOOM,
    DENSE_POINT_MIN_ZOOM,
    ROAD_TILE_MIN_ZOOM,
)
from app.domain.leg_costs import MISSING_TRAVEL_DATA_HEADING, MISSING_TRAVEL_DATA_WORDING
from app.domain.route_search import CANDIDATE_ORDER_WORDING
from app.domain.road_avoidance import AVOIDANCE_MULTIPLIER_WORDING
from app.domain.cost_axes import EFFORT_AXES, LENS_QUANTITY_LABEL, LENS_UNIT
from app.config import Settings
from app.domain.cost_preference import COST_MULTIPLIER_LEVELS, COST_STRENGTH_LEVELS, DISABLED_LABEL, STANDARD_COST_FACTOR
from app.domain.tuning import client_tuning_ids
from app.domain.weather import PRECIPITATION_MIN_MM
from app.infrastructure.msm_client import DEFAULT_UPDATE_INTERVAL_SECONDS as MSM_UPDATE_INTERVAL_SECONDS
from app.infrastructure.jma_amedas_client import AMEDAS_REFRESH_INTERVAL_MINUTES
from app.infrastructure.job_registry import JOB_WAIT_MAX_SECONDS

GENERATED_DIR = Path(__file__).resolve().parents[2] / "frontend" / "src" / "types" / "generated"
OUTPUT_PATH = GENERATED_DIR / "openapi.json"
REGION_TILE_CONFIG_PATH = GENERATED_DIR / "region-tile-config.json"
GEO_CONFIG_PATH = GENERATED_DIR / "geo-config.json"
PRIMARY_ATTRIBUTES_PATH = GENERATED_DIR / "primaryAttributes.ts"
ROUTE_GENERATE_CONFIG_PATH = GENERATED_DIR / "route-generate-config.json"
REFRESH_INTERVALS_PATH = GENERATED_DIR / "refresh-intervals.json"
MATERIAL_CATALOG_PATH = GENERATED_DIR / "material-catalog.json"
LANDCOVER_CLASSES_PATH = GENERATED_DIR / "landcover-classes.json"
PALETTE_PATH = GENERATED_DIR / "palette.json"
WEATHER_SCALES_PATH = GENERATED_DIR / "weather-scales.json"
MAP_DISPLAY_PATH = GENERATED_DIR / "mapDisplay.ts"
VOCABULARY_PATH = GENERATED_DIR / "vocabulary.ts"
#: 画面が静的ファイルとして配る置き場（中のファイルは`/`からの同じパスで配られる）。
FRONTEND_PUBLIC_DIR = Path(__file__).resolve().parents[2] / "frontend" / "public"


def _strip_prose(node: object, *, keep: bool = False) -> object:
    """docstring由来の`description`・`summary`を落とす。

    応答オブジェクトの`description`だけは残す——OpenAPIが必須にしており、落とすと
    生成物が仕様を満たさなくなる（FastAPIが入れる"Successful Response"等の定型で、
    docstringとは無関係）。
    """
    if isinstance(node, dict):
        out: dict[str, object] = {}
        for key, value in node.items():
            if key in ("description", "summary") and not keep:
                continue
            if key == "responses" and isinstance(value, dict):
                out[key] = {code: _strip_prose(r, keep=True) for code, r in value.items()}
            elif key == "properties" and isinstance(value, dict):
                # ここのキーはキーワードではなく**フィールド名**。`description`という名前の
                # フィールドを持つモデルがあり、落とすと契約からフィールドが消える。
                out[key] = {name: _strip_prose(sub) for name, sub in value.items()}
            else:
                out[key] = _strip_prose(value)
        return out
    if isinstance(node, list):
        return [_strip_prose(item) for item in node]
    return node


def _write_json(path: Path, data: dict | list) -> None:
    # ensure_ascii=False: 日本語のdescription（レート制限メッセージ等）を可読なまま残す。
    # indent固定・末尾改行あり: 再生成のdiffが内容の変化だけを反映するようにする。
    # newline="\n"固定: Windowsで実行してもCRLFにならないようにする（CI（Linux）の
    # ドリフト検知と生成環境によらずバイト単位で一致させるため）。
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(f"wrote {path}")


def _write_ts(path: Path, name: str, data: dict | list) -> None:
    """生成物をTypeScriptの`as const`で書く。

    **JSONで出すと型が`string`へ広がり、存在しない値を渡しても型検査が通る**
    （実際に広げた実績あり）。値の集合そのものが契約になるものは、この形で出す。
    """
    body = json.dumps(data, ensure_ascii=False, indent=2)
    header = "// 生成物。`backend/scripts/export_openapi.py`が書き出す。手で編集しない。"
    text = header + "\n" + f"export const {name} = {body} as const;" + "\n"
    path.write_text(text, encoding="utf-8", newline="\n")
    print(f"wrote {path}")


def _map_layer_entry(spec: MapLayerSpec) -> dict:
    return {
        "dataSource": spec.data_source,
        "category": spec.category,
        "dataNature": spec.data_nature,
        "drawMinZoom": spec.draw_min_zoom,
        "initiallyShown": spec.initially_shown,
    }


def _layer_text(text: LayerText) -> list:
    """説明の文。文はそのまま、差し込み口は名前と前後の文の組にする。"""
    return [part if isinstance(part, str) else part._asdict() for part in text]


def _public_path(*parts: str) -> str:
    """画面が配る静的ファイルのパス。ファイルが無ければ落とす（出典のリンクが切れたまま焼かない）。"""
    path = FRONTEND_PUBLIC_DIR.joinpath(*parts)
    if not path.is_file():
        raise FileNotFoundError(path)
    return "/" + path.relative_to(FRONTEND_PUBLIC_DIR).as_posix()


def _always_shown_attributions() -> list[str]:
    """出典の差し込み口へ、リンク先を配る口・ファイルのパスを埋める。"""
    links = {
        "derived_database": DERIVED_DATABASE_PATH,
        "apache_license": _public_path("licenses", "apache-2.0.txt"),
        "foursquare_notice": _public_path("licenses", "foursquare-places-NOTICE.txt"),
    }
    return [attribution.format_map(links) for attribution in ALWAYS_SHOWN_ATTRIBUTIONS]


def _weather_element_entry(element: WeatherElement) -> dict:
    tile = weather_element_tile(element)
    return {
        "group": element.group,
        "source": element.source,
        "kind": element.kind,
        "label": element.label,
        "frameRule": {"kind": element.frame_rule.kind, "windowMinutes": element.frame_rule.window_minutes},
        "gridValue": element.grid_value,
        "levelScale": element.level_scale,
        "description": element.description,
        "legendColor": element.legend_color,
        "initiallyHidden": element.initially_hidden,
        # 時刻の段の順（近い時刻から）。画面のデータ層は、時刻一覧をそのパスから取り、行を読み方に従って
        # コマにし、コマの時刻と系列でパスのテンプレートを埋めて取りに行く。
        "jmaElements": [
            {
                "id": delivery.element_id,
                "targetTimesPaths": list(delivery.target_times_paths),
                "urlTemplate": delivery.url_template,
                "reader": delivery.reader,
                "refreshIntervalMs": delivery.refresh_interval_seconds * 1000,
                "dataDelayMinutes": delivery.data_delay_minutes,
                # 予測が届く先（分）。凡例が「実況〜N分先」と書く。
                "forecastMinutes": JMA_ELEMENTS[delivery.element_id].forecast_minutes,
            }
            for delivery in weather_element_deliveries(element)
        ],
        # タイルで描くものだけが持つ。ズームの上限は配信元に実データがある範囲から導く。
        "tile": None
        if tile is None
        else {
            "minZoom": JMA_TILE_MIN_ZOOM,
            "maxZoom": effective_max_zoom(tile),
            "vectorLayer": tile.vector_layer,
            # ラスタのタイルの一辺（画素）。ベクタのタイルはNone。
            "rasterSizePx": JMA_RASTER_TILE_SIZE_PX if element.kind == "rasterTile" else None,
        },
    }


def main() -> None:
    GENERATED_DIR.mkdir(parents=True, exist_ok=True)
    openapi = _strip_prose(app.openapi())
    _write_json(OUTPUT_PATH, openapi)  # type: ignore[arg-type]
    # 地域タイルのレイヤー名・ズーム範囲等。画面はこのJSONを読み、値を手で写さない
    # （生成物と宣言のずれはCIのapi-contractジョブが検知する）。
    _write_json(
        REGION_TILE_CONFIG_PATH,
        {
            # **DBの中身から決まる世代はここへ書かない**（バッチが中身を作り直してもデプロイは起きない）。
            # 下の`landcover.tile_version`は、コードとクラス定義だけから決まる（DBを読まない）ためビルド時に確定する。
            # 実際に開いているラスタの構成はサーバー側のディスクキャッシュの鍵が持ち、URLには入らない
            # （環境ごとに違う値をビルド機の設定で固定してしまうため）。
            # 道の区間の線のタイルの名前→source-layer名・配り始めるズーム・路面タイルのコマの印を読むか・その層を出している間だけ
            # 出す出典。画面はタイルのURLをこの名前で組み、source-layerとズームを写さない。
            "road_layers": {
                layer.name: {"source_layer": layer.source_layer, "min_zoom": layer.min_zoom, "timed": layer.timed,
                             "attribution": layer.attribution}
                for layer in ROAD_TILE_LAYERS.values()
            },
            # 押した所に近い道（`/api/region/roads-at`）のフィーチャーが材料の外に持つ列の名前。
            "roads_at": {"properties": ROAD_AT_PROPERTIES},
            # 地図のレンズのタイル（`/api/region/lens-tiles`）のレイヤー名。材料の名前は
            # 式の木の`feature`の節の名前。
            "lens": {"layer_name": LENS_LAYER_NAME},
            # 点のレイヤーの名前→source-layer名。画面はタイルのURLをこの名前で組み、source-layerを写さない。
            "point_layers": {layer.name: layer.source_layer for layer in POINT_TILE_LAYERS.values()},
            # 道のタイルを要求するズーム範囲。frontendのMapLibreソース設定
            # （minzoom/maxzoom）とタイル要求のガードがこの値を使う。手書きで複製すると、
            # backendだけ広げてもfrontendが要求せずレイヤーが黙って消える。道の区間の線のタイルが配り始めるズームは
            # 上の`road_layers`が層ごとに持ち、路面タイルは`road_tile_min_zoom`の手前までは層の値の同じ道をつなぐ。
            "road_tile_min_zoom": ROAD_TILE_MIN_ZOOM,
            "road_tile_max_zoom": ROAD_TILE_MAX_ZOOM,
            # 交差点ごと・道沿いに密に並ぶ点を描き始めるズーム。
            "dense_point_min_zoom": DENSE_POINT_MIN_ZOOM,
            # 画面が点からタイル座標を求めるときに緯度を挟む限界（`domain/region.py`と同じ式を使う）。
            "max_mercator_latitude": MAX_MERCATOR_LATITUDE,
            # 国土地理院タイル（色別標高図・標高）。配信元が実データを持つ範囲・画面が
            # 要求するURL（色別標高図は配信元の住所、標高はbackendの口）・タイルの一辺の画素数・出典表記・標高の読み戻し係数は、すべてbackendが正本を持つ
            # （domain/gsi_tiles.py・domain/terrain_rgb.py）。**画面はこれを写さない**。
            "gsi": {
                "relief": {
                    "tile_url": RELIEF_TILE_URL,
                    "max_zoom": RELIEF_MAX_ZOOM,
                    "tile_size_px": GSI_TILE_SIZE_PX,
                    "attribution": RELIEF_ATTRIBUTION,
                },
                "terrain": {
                    # 変換の版をURLに入れ、ブラウザが覚えた前の変換のタイルを読ませない。
                    "tile_url": f"{TERRAIN_TILE_URL}?v={TERRAIN_TILE_REVISION}",
                    "max_zoom": TERRAIN_MAX_ZOOM,
                    # 陰影の口は、元の標高タイルを同じ一辺のまま Terrain-RGB へ移して返す。
                    "tile_size_px": GSI_TILE_SIZE_PX,
                    # 標高(m) = base + (R*65536 + G*256 + B) * unit。画面は係数を持たず、
                    # この2つから組み立てる。
                    "rgb_unit_m": TERRAIN_RGB_UNIT_M,
                    "rgb_base_m": TERRAIN_RGB_BASE_M,
                },
            },
            # 土地被覆ラスタタイル。ズーム範囲は元データの分解能と読み取り量から、タイルの一辺の画素数とともに
            # backendが決める（domain/landcover.py）。
            "landcover": {
                "tile_version": LANDCOVER_TILE_VERSION,
                "min_zoom": LANDCOVER_TILE_MIN_ZOOM,
                "max_zoom": LANDCOVER_TILE_MAX_ZOOM,
                "tile_size_px": LANDCOVER_TILE_SIZE_PX,
            },
        },
    )
    # 地球を球とみなす半径（domain/geo.py）。画面の大円距離の式がこれを読む。
    _write_json(GEO_CONFIG_PATH, {"earth_radius_km": EARTH_RADIUS_KM})
    # 役割ごとの色（domain/display_palette.py）。**画面は色の値を持たず、この名前で引く**。
    # 色を変えるときに触るのはbackendの1ファイルだけになる。
    _write_json(
        PALETTE_PATH,
        {
            "semantic": SEMANTIC_COLORS,
            "semantic_on_dark": SEMANTIC_COLORS_ON_DARK,
            "basemap_dark": {
                "lightness_range": list(BASEMAP_DARK_LIGHTNESS_RANGE),
                "saturation_scale": BASEMAP_DARK_SATURATION_SCALE,
                "icon_opacity_scale": BASEMAP_DARK_ICON_OPACITY_SCALE,
            },
        },
    )
    # 地図に出すものの最上位の束ね方（domain/map_display.py）。並びが地図に重ねる情報の一覧の並び順。
    # **JSONではなくTypeScriptで出す。** JSONのimportは型が`string`へ広がり、
    # 存在しない値を渡しても型検査が通ってしまう（実際に広げた実績あり）。`as const`で
    # 出すと、画面側の型は源泉の値そのものに狭まる。
    _write_ts(
        MAP_DISPLAY_PATH,
        "mapDisplay",
        {
            "overlayGroups": [
                {"key": g.key, "label": g.label, "initialItems": g.initial_items} for g in MAP_OVERLAY_GROUPS
            ],
            # 凡例の受け皿の行の名前と説明。
            "legendSharedRows": {key: row._asdict() for key, row in LEGEND_SHARED_ROWS.items()},
            "layerCategories": [c._asdict() for c in MAP_LAYER_CATEGORIES],
            "layerDataSources": [
                {"key": source.key, "minZoom": source.min_zoom}
                for source in MAP_LAYER_DATA_SOURCES
            ],
            "layerDataNatures": list(MAP_LAYER_DATA_NATURES),
            # 地図に載るものの、描き方以外の宣言（種別・情報源・性質・最初に隠す行）。
            "layers": [
                {
                    "id": layer_id,
                    "label": map_layer_label(layer_id, spec),
                    **_map_layer_entry(spec),
                    "description": _layer_text(spec.description),
                    "panelHint": _layer_text(spec.panel_hint) or None,
                    "hideMissingRows": spec.hide_missing_rows,
                    "segmentSeries": spec.segment_series,
                }
                for layer_id, spec in MAP_LAYERS
            ],
            "axisLayers": {kind: _map_layer_entry(spec) for kind, spec in AXIS_LAYER_SPECS.items()},
            # 動的気象のチップ（1つが複数の名前付きソースを束ねる）。画面が写しを持たない。
            "weatherLayerGroups": list(WEATHER_LAYER_GROUPS),
            # 動的気象で描くもの。画面はこれをループし、描き方（paint・layout・filter・記号）だけを持つ。
            "weatherElements": [_weather_element_entry(element) for element in WEATHER_ELEMENTS],
            # 方位の呼び名。**画面が写しを持たない**——丸め規則が違うと境界で
            # ラベルが食い違うため、並びは1箇所（domain/geo.py）だけが持つ。
            "compassLabels": list(COMPASS_LABELS),
            # 数値予報モデルの計算値に添える断りの文。
            "modelValueDisclaimer": MODEL_VALUE_DISCLAIMER,
            # 地図へ常に出す出典。
            "alwaysShownAttributions": _always_shown_attributions(),
            # 値が無い線の破線（道・レンズ・ルートで共有）。
            "noDataDash": list(NO_DATA_DASH),
            # 1つの区間が2つ以上の値（区分の組・タグに並んだ値）を持つときの、値の区切り。
            "valueSeparator": VALUE_SEPARATOR,
            "road": {
                "lineWidthPx": ROAD_LINE_WIDTH_PX,
                "trackOffsetStepPx": ROAD_TRACK_OFFSET_STEP_PX,
                "knownOpacity": ROAD_KNOWN_OPACITY,
                "unknownOpacity": ROAD_UNKNOWN_OPACITY,
                "inspectedWidthPx": ROAD_INSPECTED_WIDTH_PX,
                "inspectedPointPx": ROAD_INSPECTED_POINT_PX,
                "inspectedRingStrokesPx": ROAD_INSPECTED_RING_STROKES_PX,
                # 地図の線の層の値で「データなし」。
                "noDataValue": NO_DATA_VALUE,
            },
            # 好む・避けるの道を通ったルートの区間の両脇に添える線。
            "avoidanceRail": {
                "widthPx": AVOIDANCE_RAIL_WIDTH_PX,
                "gapPx": AVOIDANCE_RAIL_GAP_PX,
                "avoidedDash": list(AVOIDANCE_AVOIDED_DASH),
            },
            # 道に規制を描く層の描き方。
            "regulation": regulation_display(set(REGULATION_KIND_CODES.values())),
            # 歩行者用の道の層の描き方。
            "footpath": footpath_display(),
            "point": {
                "radiusPx": POINT_RADIUS_PX,
                "strokeWidthPx": POINT_STROKE_WIDTH_PX,
                "iconSizePx": POINT_ICON_SIZE_PX,
                "countTextSizePx": POINT_COUNT_TEXT_SIZE_PX,
                "countTextHaloWidthPx": POINT_COUNT_TEXT_HALO_WIDTH_PX,
                "opacityByLayer": POINT_OPACITY_BY_ATTR,
                "segmentNearbyMaxDistanceM": SEGMENT_NEARBY_POINT_MAX_DISTANCE_M,
                "countProperty": POINT_COUNT_PROPERTY,
                "membersProperty": POINT_MEMBERS_PROPERTY,
                "sourceKeyProperty": POINT_SOURCE_KEY_PROPERTY,
            },
            "area": {
                "opacity": AREA_OPACITY,
                "landcoverOpacity": LANDCOVER_OPACITY,
                "hazardOpacity": HAZARD_OPACITY,
                "elevationSaturation": ELEVATION_SATURATION,
                "hillshadeIlluminationDeg": HILLSHADE_ILLUMINATION_DEG,
                "hillshadeMethod": HILLSHADE_METHOD,
                "hillshadeExaggeration": HILLSHADE_EXAGGERATION,
                "hillshadeShadowColor": HILLSHADE_SHADOW_COLOR,
                "hillshadeHighlightColor": HILLSHADE_HIGHLIGHT_COLOR,
                "terrainExaggeration": TERRAIN_EXAGGERATION,
            },
            "weather": {
                "windIconScaleRange": list(WIND_ICON_SCALE_RANGE),
                "windFullScaleMs": WIND_FULL_SCALE_MS,
                "lightningIconScale": LIGHTNING_ICON_SCALE,
                "markSizeByZoom": [list(pair) for pair in MARK_SIZE_BY_ZOOM],
                "floodLineWidthByZoom": [list(pair) for pair in FLOOD_LINE_WIDTH_BY_ZOOM],
                "rainbandOutlineWidthPx": RAINBAND_OUTLINE_WIDTH_PX,
                "rainbandOutlineCasingWidthPx": RAINBAND_OUTLINE_CASING_WIDTH_PX,
                "markFramePx": WEATHER_MARK_FRAME_PX,
                "hazardMarkSpacingPx": HAZARD_MARK_SPACING_PX,
                # MSMの予報を読む先の長さ（時間）。出発時刻を選べる先の長さがこれを読む。
                "msmForecastHours": MSM_FORECAST_HOURS,
            },
            "route": {
                "lineWidthsPx": ROUTE_LINE_WIDTHS_PX,
                "casingWidthsPx": ROUTE_CASING_WIDTHS_PX,
                "opacities": ROUTE_LINE_OPACITIES,
                "spliceDash": list(ROUTE_SPLICE_DASH),
                "spliceEndPx": ROUTE_SPLICE_END_PX,
                "spliceFitMaxZoom": ROUTE_SPLICE_FIT_MAX_ZOOM,
                "arrowSpacingPx": ROUTE_ARROW_SPACING_PX,
                "arrowHaloScale": ROUTE_ARROW_HALO_SCALE,
                "arrowSizeByZoom": [list(pair) for pair in ROUTE_ARROW_SIZE_BY_ZOOM],
            },
            "band": RIDE_BAND_DISPLAY,
        },
    )
    # backendの語彙に付く、画面に出す名前と色。画面は写しを持たずこれを読む。キーで引く画面側の表（アイコン等）が
    # 語彙の増減で型検査に落ちるよう、mapDisplayと同じくTypeScriptの`as const`で出す。
    _write_ts(
        VOCABULARY_PATH,
        "vocabulary",
        {
            "warningBadge": {
                source: [level._asdict() for level in levels] for source, levels in WARNING_BADGE_DISPLAY.items()
            },
            "weatherCategories": [{"key": c.key, "label": c.label, "codes": list(c.codes)} for c in WEATHER_CATEGORIES],
            "materialPopulations": [{"key": key, "label": label} for key, label in POPULATION_LABELS.items()],
            # backendのログのレベル（軽い順）。画面の絞り込みの選択肢と、ログ行からレベルを読む正規表現がこの並びを使う。
            "logLevels": list(get_args(LogLevelName)),
            "materialMissingSemantics": [
                {"key": key, **display._asdict()} for key, display in MISSING_SEMANTICS_DISPLAY.items()
            ],
            # 取込のrunの状態の呼び名（DB状態の「最後の取込」）。宣言に無い状態は画面が生のまま出す。
            "sourceRunStatuses": [{"key": key, "label": label} for key, label in SOURCE_RUN_STATUS_LABELS.items()],
            # 地点の検索の候補の種類と、当たった段（粗い→細かい）の呼び名。
            "placeKinds": [{"key": key, "label": PLACE_KIND_LABELS[key]} for key in get_args(PlaceKind)],
            # `area`は住所の区画の段で、位置は区画の代表点（行きたい所から離れうる）。
            "placeMatchLevels": [
                {"key": key, "label": PLACE_MATCH_LEVEL_LABELS[key], "area": key in ADDRESS_AREA_LEVELS}
                for key in get_args(PlaceMatchLevel)
            ],
            # 道のりのグラフが標高の図に塗る負荷の軸（坂を上る重力の費目を持つ体力の軸）。
            "climbAxisId": next(axis_id for axis_id, item in EFFORT_AXES.items() if item == "gravity"),
            # 区間の小窓が止まる所の数を添える負荷の軸（漕ぎ出しの費目を持つ体力の軸）。
            "stoppingAxisId": next(axis_id for axis_id, item in EFFORT_AXES.items() if item == "inertia"),
        },
    )
    # 気象の値を色へ写す段（domain/weather_display.py）。危険度・雷・竜巻は配信元が
    # 決めた配色に合わせるもので、画面の好みではない。
    _write_json(
        WEATHER_SCALES_PATH,
        {
            "precipitation": [s._asdict() for s in PRECIPITATION_COLOR_STOPS],
            "wind_speed": [s._asdict() for s in WIND_SPEED_COLOR_STOPS],
            "linear_rainband_outline_color": LINEAR_RAINBAND_OUTLINE_COLOR,
            "linear_rainband_outline_casing_color": LINEAR_RAINBAND_OUTLINE_CASING_COLOR,
            # 段ごとの`pixel_color`は、配信元のタイルの画素をその段と見分ける色の[R, G, B]（`domain/weather_display.py: tile_pixel_colors`。描かない段はNone）。
            **{
                scale: [
                    {**level._asdict(), "pixel_color": color}
                    for level, color in zip(levels, tile_pixel_colors(levels), strict=True)
                ]
                for scale, levels in LEVELS_OF_SCALE.items()
            },
            "wind_calm_below_ms": WIND_CALM_BELOW_MS,
            "precipitation_none_below_mm": PRECIPITATION_MIN_MM,
        },
    )
    # 画面が取り直す間隔。新しい値が出る間隔（配信元の更新・backendの作り直し）そのもので、これより短く
    # 取り直しても新しい値は無い。実行時に変わりうるもの（プリウォームの間隔は環境変数、MSMのrun更新間隔は
    # 配信元のメタ情報）も、生成物は宣言の既定値を運ぶ——ずれても画面の鮮度が遅れるか取り直しが増えるだけ。
    _write_json(
        REFRESH_INTERVALS_PATH,
        {
            "amedas_seconds": AMEDAS_REFRESH_INTERVAL_MINUTES * 60,
            "jma_tile_index_seconds": Settings.model_fields["jma_tile_prewarm_interval_minutes"].default * 60,
            "msm_seconds": MSM_UPDATE_INTERVAL_SECONDS,
        },
    )
    # 土地被覆のクラス（割合列・表示名・色）。地図タイルの塗りと同じレジストリから
    # 書き出し、frontendの凡例・道の窓の表示名がこれを読む。
    _write_json(
        LANDCOVER_CLASSES_PATH,
        [
            {
                "percent_field": cls.percent_field,
                "label": cls.label,
                "color": cls.color,
                "description": cls.description,
                "painted": cls.painted,
                "assumed": cls.assumed,
            }
            for cls in LANDCOVER_CLASSES
        ],
    )
    # 材料の一覧。frontendが材料を知る唯一の経路（材料はコードの宣言で決まり、再デプロイでしか変わらない）。
    # value_labels（smoothness等の値→日本語ラベル）も含める——同じ対訳表をfrontendが
    # 独自に持つと、地図のポップアップと管理画面で同じ値の呼び方が食い違う。
    _write_json(
        MATERIAL_CATALOG_PATH,
        [
            {
                "material_id": spec.material_id,
                # 「論理名 - 物理名」（管理画面向け）。論理名だけは`name`。frontendで`name`と
                # idから組み立て直さない——組み立て方の正本は`MaterialSpec.full_label`。
                "label": spec.full_label(),
                "name": spec.label,
                "value_labels": dict(spec.value_labels) if spec.value_labels else None,
                # 路面タイルがこの材料を載せる属性の名前（載せない材料はnull）。
                "tile_property": spec.tile_property,
                "osm_key": spec.osm_key,
                "not_applicable_values": sorted(spec.not_applicable_values),
                "road_fact": spec.road_fact.model_dump() if spec.road_fact else None,
            }
            for spec in MATERIAL_CATALOG.values()
        ],
    )
    # backendと画面が同じ計算を持つところの「入力→答え」の表（組ごとに1ファイル）。
    for name, build in EXPECTATIONS.items():
        _write_json(GENERATED_DIR / f"{name}-expectations.json", build())
    # **軸そのものはここへ書き出さない。** 軸定義の正本は本番DBで、実行時の
    # `GET /api/client-config`が配る。ビルド時に写しを持つと、API障害時に古い軸で
    # 地図が描かれ、伝播の失敗が見えなくなる。
    _write_ts(
        PRIMARY_ATTRIBUTES_PATH,
        "primaryAttributes",
        # 一次属性カタログ（地図レイヤー階層の次数反転）。宣言
        # （`domain/primary_attributes.py: PRIMARY_ATTRIBUTES`）だけから決まり、DBを読まない。
        # 宣言をそのまま配る。色だけは宣言に無いので`resolved_display_axes`が決め、値が欠けたときの意味は
        # その値を載せる材料の宣言から引く（地図の凡例が「不明」を出すかを決める）。
        [
            {
                # 点の不透明度は地図の見た目の宣言として`mapDisplay`の`point.opacityByLayer`が配る。
                **attr.model_dump(exclude={"display_axes", "point_opacity"}),
                "display_axes": [
                    {**axis, "missing_semantics": display_axis_missing_semantics(attr, axis["property"])}
                    for axis in resolved_display_axes(attr)
                ],
            }
            for attr in PRIMARY_ATTRIBUTES
        ],
    )
    # ルート生成の上限・既定値。frontendが独立にハードコードすると、backendだけ変えた
    # ときに入力の上限と受理される値がずれる。
    _write_json(
        ROUTE_GENERATE_CONFIG_PATH,
        {
            "max_distance_km": MAX_ROUTE_DISTANCE_KM,
            "min_routes": MIN_ROUTES,
            "max_routes": MAX_ROUTES,
            "default_max_routes": DEFAULT_MAX_ROUTES,
            "default_assumed_speed_kmh": ASSUMED_SPEED_KMH,
            # 画面は経由地をこの数まで置け、超える点は置かない。
            "max_waypoints": MAX_WAYPOINTS,
            # 要求が運べる走りたい帯の数と、帯1本の線の点の数・幅の範囲。外れた要求は断る。
            "max_map_marks": MAX_MAP_MARKS,
            "max_ride_band_points": MAX_RIDE_BAND_POINTS,
            "min_ride_band_width_m": MIN_RIDE_BAND_WIDTH_M,
            "max_ride_band_width_m": MAX_RIDE_BAND_WIDTH_M,
            # 住所の検索の欄が打ちかけで引き始める長さと、打つのが止まってから引くまでの間。口の回数制限はこの間から導く。
            "place_prediction_min_length": PLACE_PREDICTION_MIN_LENGTH,
            "place_prediction_delay_seconds": PLACE_PREDICTION_DELAY_SECONDS,
            # 代償の全体に掛けるつまみと、費用の軸ごとの倍率の標準と、画面が選ばせる段。
            "standard_cost_factor": STANDARD_COST_FACTOR,
            "cost_strength_levels": [level._asdict() for level in COST_STRENGTH_LEVELS],
            "cost_multiplier_levels": [level._asdict() for level in COST_MULTIPLIER_LEVELS],
            # 難所を数えないことの名前（費用の軸の無効の段と、全体のつまみの0の段）。
            "disabled_label": DISABLED_LABEL,
            "min_assumed_speed_kmh": MIN_ASSUMED_SPEED_KMH,
            "max_assumed_speed_kmh": MAX_ASSUMED_SPEED_KMH,
            # フロントが状態を問い合わせるとき、終わるまで待たせる秒（口が受け付ける上限そのもの）。
            "job_wait_seconds": JOB_WAIT_MAX_SECONDS,
            # 利用者が入れる巡航速度の名前と、区間の速度の決め方の文。
            "cruise_speed_label": CRUISE_SPEED_LABEL,
            "travel_model_wording": TRAVEL_MODEL_WORDING,
            # 道の避け方の倍率が何に掛かるかの文（名詞句）。避け方を述べる画面の文が差し込む。
            "avoidance_multiplier_wording": AVOIDANCE_MULTIPLIER_WORDING,
            # データが欠けた道のりの割合（百分率）に続ける注意の文と、所要時間の計算が値の無い区間をどう数えるかの文。
            "missing_travel_data_heading": MISSING_TRAVEL_DATA_HEADING,
            "missing_travel_data_wording": MISSING_TRAVEL_DATA_WORDING,
            # 生成した候補を返す並び（おすすめ順）の比べ方を言う文（周回と、目的地へ行く経路）。
            "candidate_order_wording": CANDIDATE_ORDER_WORDING,
            # 地図のレンズ（総合と費用の軸ごと）の量の名前と単位。レンズを述べる画面の文が差し込む。
            "lens_quantity_label": LENS_QUANTITY_LABEL,
            "lens_unit": LENS_UNIT,
            # フロントが使う較正値のid（値は持たない。フロントはidの型にだけ使う）。効いている値はGET /api/client-configが
            # 返し、取れるまではその値を使う機能を出さない。
            "client_tuning": dict.fromkeys(client_tuning_ids()),
        },
    )


if __name__ == "__main__":
    main()

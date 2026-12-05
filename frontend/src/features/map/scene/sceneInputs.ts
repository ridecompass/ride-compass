/** 画面の状態から、地図に載せる各家族の入力（`buildMapScene`が読む）を組む。地図へ当てるのは`features/map/scene/applyToMap.ts: applyScene`。 */
import type * as maplibregl from "maplibre-gl";

import type { MapLayerVisibility } from "@/features/map/layers/mapLayers";
import type { MapLens } from "@/lib/mapDisplay/mapLens";
import { debugLog } from "@/lib/debugLog";
import type {
  DynamicWeatherGroupState,
  DynamicWeatherLayerId,
  DynamicWeatherRenderPayload,
} from "@/features/map/layers/dynamicWeather";
import { semanticColorsOn, type MapTheme } from "@/lib/mapTheme";
import {
  LENS_NEUTRAL_COLOR,
  ROUTE_LENS_SECONDS_PROPERTY,
  UNSELECTED_LENS_ID,
  type LensId,
  type RouteStyleMode,
} from "@/lib/mapDisplay/routeStyleModes";
import type { RoadMapLayerView, RouteCandidate, SelectedRouteSegment } from "@/types/route";
import { valueBands } from "@/lib/mapDisplay/valueScale";
import type { BasemapRoadWidth } from "@/features/map/layers/basemapRoadWidth";
import { mapDisplay } from "@/types/generated/mapDisplay";
import { routeStretches, segmentPath, splitSegmentAt } from "@/lib/routeDistance";
import {
  ROUTE_SEGMENT_AVOIDED_PROPERTY,
  ROUTE_SEGMENT_INDEX_PROPERTY,
  ROUTE_SEGMENT_PREFERRED_PROPERTY,
} from "@/features/map/scene/groups/routeSources";
import { tileBaseUrl } from "@/lib/tileBaseUrl";
import {
  ROAD_SURFACE_TILE_MIN_ZOOM,
  ROAD_TILE_MAX_ZOOM,
  ROAD_TILE_MIN_ZOOM,
  landcoverTileUrl,
  pointTileUrl,
  regulationReferenceTileUrl,
  roadSurfaceTileUrl,
} from "@/features/map/regionApi";
import type { PointTileLayer } from "@/lib/mapDisplay/pointLayers";
import regionTileConfig from "@/types/generated/region-tile-config.json";

import type { AxisLineState } from "./groups/axisLines";
import type { WayConditions } from "./wayValueFormula";
import { POINT_TILE_LAYERS } from "./groups/points";
import type { BasemapLook } from "@/features/map/basemapTheme";
import type { AvoidanceChoice } from "@/lib/roadAvoidance";
import type { RouteState } from "./groups/routes";
import { weatherElementKey, type WeatherState } from "./groups/weather";
import type { SceneInputs } from "./buildScene";

/** ベクタタイル内のレイヤー名。源泉が配る値をそのまま使う。 */
export const ROAD_TILE_SOURCE_LAYER = regionTileConfig.road_surface.layer_name;

/** 乗り換えられる区間1本ぶんの入力。`index`は押されたときに呼び出し側が見分ける値。 */
export interface SpliceStretchInput {
  readonly index: number;
  readonly coordinates: readonly GeoJSON.Position[];
}

/** 凡例の保存先id → 隠した行の鍵。 */
export type HiddenLegendKeys = Readonly<Record<string, readonly string[]>>;

/** 地図の見え方の状態。**状態そのものだけ**で、ここから導けるもの（どのレイヤーを出すか・
 * 家族ごとの隠した行）はこのファイルが導く。 */
export interface SceneLook {
  readonly layerVisibility: MapLayerVisibility;
  readonly dynamicWeather: Partial<Record<DynamicWeatherLayerId, DynamicWeatherGroupState>>;
  /** 段で塗る災害の範囲の印の地物（`useHazardRanges.ts`）。 */
  readonly hazardRanges?: GeoJSON.FeatureCollection;
  /** ルート線の色分けのモード。 */
  readonly lens: LensId;
  /** 難所を数える軸があるか。無ければルートの線を難所で塗らず、中立色の1色にする。 */
  readonly costsCounted: boolean;
  /** 道に付く層（塗る難所の周りの道・点の層）を地図全体に出すか。偽の間は、周りの道を塗らず、点はルート沿いだけに出す。 */
  readonly surroundingsShown: boolean;
  /** 地図の道に塗る、道路タブの段。 */
  readonly roadAvoidance: AvoidanceChoice;
  /** 道路タブを地図で見ているか。 */
  readonly roadAvoidanceShown: boolean;
  /** 塗っているレンズのタイルのURL（`lensTiles.ts: useLensTileUrl`。取れない間はnullかundefined）。 */
  readonly lensTileUrl: string | null | undefined;
  /** 道の値の式が読む走る条件。 */
  readonly wayConditions: WayConditions;
  /** 出発の時刻を含む路面タイルのコマの印（`useTimeFrames`）。道の線の区分のうち時刻で変わる交通規制の区分は、このコマの値で塗る。 */
  readonly roadSurfaceFrame: string | null | undefined;
  readonly hiddenLegendKeys: HiddenLegendKeys;
  /** 地図の地の明るさ。 */
  readonly mapTheme: MapTheme;
}

/** 地図に載るもの全部の入力。**実行時にしか決まらない値だけ**をここで集める。**sceneの側で宣言する**——上位の画面部品のpropsから借りると、
 * sceneと画面部品が互いをimportし合い、sceneの語彙が画面部品の都合で決まる。 */
type SceneWiringProps = {
  readonly look: SceneLook;
  readonly catalog: {
    readonly lenses: readonly MapLens[];
    readonly routeStyleModes: readonly RouteStyleMode[];
    readonly roadLayers: readonly RoadMapLayerView[];
  };
  readonly routes: readonly RouteCandidate[];
  readonly selectedRouteId: string | null;
  /** 比較相手が別の道を通る区間。空なら帯を出さない。 */
  readonly spliceStretches: readonly SpliceStretchInput[];
  /** 編集中に「いま作っているルート」として描く座標列（編集していなければnull）。 */
  readonly splicedRoute: readonly GeoJSON.Position[] | null;
  /** 詳細を見ている道の線の形（小窓が開いている間だけ非null）。 */
  readonly inspectedShape: readonly (readonly [number, number])[] | null;
  /** 選んだ候補の上で走り終えた距離（km）。走っていなければnull。 */
  readonly travelledKm: number | null;
  /** 道のりのグラフか地図で選んだ地点と、その地点を含む区間。選んでいなければnull。 */
  readonly selectedRouteSegment: SelectedRouteSegment | null;
  /** 選んでいるルートの線。無ければnull。編集中は、点を`splicedRoute`の線の近くに絞る。 */
  readonly routePath: readonly (readonly [number, number])[] | null;
  /** 背景の地図が道を描く太さの式。背景の地図を読み込むまでは null。 */
  readonly basemapRoadWidth: BasemapRoadWidth | null;
};

function routeStateFrom(props: SceneWiringProps): RouteState {
  const { look } = props;
  const selected = props.routes.find((route) => route.id === props.selectedRouteId) ?? null;
  const mode = look.costsCounted
    ? getRouteStyleMode(props.catalog.routeStyleModes, look.lens)
    : UNPAINTED_ROUTE_STYLE_MODE;
  const segments = selected?.segments ?? [];
  const bands = props.spliceStretches;
  const composite = props.splicedRoute;
  const picked = props.selectedRouteSegment;
  const pickedSegment = picked !== null && segments.includes(picked.segment) ? picked.segment : null;
  return {
    candidates: props.routes.map((route) => ({
      routeId: route.id,
      path: route.geometry.coordinates,
    })),
    selectedRouteId: props.selectedRouteId,
    segments: routeStretches(segments).flatMap(({ segment, startKm, endKm }, index) => {
      // 地物の属性は、区間の番号と線を塗る値（色分けのモードの式と凡例の絞り込みが読む値）だけ。押した区間の中身は、
      // 選んでいる候補の同じ番号の区間から引く（`docs/architecture/data-model.md`の、押したときにしか使わない詳しさは載せない決まり）。
      const properties = {
        [ROUTE_SEGMENT_INDEX_PROPERTY]: index,
        [ROUTE_SEGMENT_PREFERRED_PROPERTY]: segment.penalty.preferred_seconds < 0,
        [ROUTE_SEGMENT_AVOIDED_PROPERTY]: segment.penalty.avoided_seconds > 0,
        [ROUTE_LENS_SECONDS_PROPERTY]: segment.lens_seconds_per_km ?? {},
        sustained_gradient_percent: segment.sustained_gradient_percent,
      };
      const travelled = { ...properties, travelled: true };
      const km = props.travelledKm;
      if (km === null || km <= startKm) return [{ path: segmentPath(segment), properties }];
      if (km >= endKm) return [{ path: segmentPath(segment), properties: travelled }];
      // 走り終えた地点で区間を分け、手前だけを薄める。
      const { before, after } = splitSegmentAt(segment, (km - startKm) / (endKm - startKm));
      return [
        { path: before, properties: travelled },
        { path: after, properties },
      ];
    }),
    segmentColor: mode.colorExpression as maplibregl.ExpressionSpecification,
    ...(mode.noDataExpression === undefined
      ? {}
      : { segmentNoData: mode.noDataExpression as maplibregl.ExpressionSpecification }),
    spliceBands: bands.map((band) => ({
      path: band.coordinates,
      properties: { index: band.index },
    })),
    composite: composite !== null && composite.length > 1 ? { path: composite } : null,
    selectedSection: pickedSegment === null ? null : segmentPath(pickedSegment),
    semantic: semanticColorsOn(look.mapTheme),
  };
}

function axisStateFrom(props: SceneWiringProps): AxisLineState {
  const { look } = props;
  // 道の線を塗るレンズは、選んでいる1本だけ。
  const lens = look.surroundingsShown
    ? props.catalog.lenses.find((candidate) => candidate.lensId === look.lens)
    : undefined;
  const painted =
    lens && typeof look.lensTileUrl === "string"
      ? { axisId: lens.lensId, bands: valueBands(lens.display), formula: lens.formula, tileUrl: look.lensTileUrl }
      : null;
  return { painted, conditions: look.wayConditions };
}

/** 届いている中身を、要素の鍵（`groups/weather.ts: weatherElementKey`）で引ける形へ移す。 */
export function weatherStateFrom(
  dynamicWeather: SceneLook["dynamicWeather"],
  hazardRanges?: GeoJSON.FeatureCollection,
): WeatherState {
  const shown = new Map<string, { visible: boolean; payload?: DynamicWeatherRenderPayload }>();
  for (const [groupId, group] of Object.entries(dynamicWeather)) {
    if (group === undefined) continue;
    for (const [sourceId, source] of Object.entries(group)) {
      if (source === undefined) continue;
      shown.set(weatherElementKey({ group: groupId, source: sourceId }), {
        visible: source.visible,
        ...(source.payload === undefined ? {} : { payload: source.payload }),
      });
    }
  }
  return { shown, ...(hazardRanges === undefined ? {} : { hazardRanges }) };
}

/** 点のタイルごとのURL。 */
function pointTileUrls(): Record<PointTileLayer, readonly string[]> {
  const urls = POINT_TILE_LAYERS.map((name) => [name, [pointTileUrl(name)]]);
  return Object.fromEntries(urls) as Record<PointTileLayer, readonly string[]>;
}

export function sceneInputsFrom(props: SceneWiringProps): SceneInputs {
  const pointZoom = { minZoom: ROAD_TILE_MIN_ZOOM, maxZoom: ROAD_TILE_MAX_ZOOM };
  const roadTiles = {
    urls: [roadSurfaceTileUrl(props.look.roadSurfaceFrame)],
    sourceLayer: ROAD_TILE_SOURCE_LAYER,
    minZoom: ROAD_SURFACE_TILE_MIN_ZOOM,
    maxZoom: ROAD_TILE_MAX_ZOOM,
  };
  // 家族はどれも自分の役割の鍵だけを読むため、状態をそのまま渡す。
  const visible = props.look.layerVisibility;
  const hiddenKeys = props.look.hiddenLegendKeys;
  return {
    area: {
      visible,
      tileOrigin: tileBaseUrl(),
      landcoverTileUrl: landcoverTileUrl(),
    },
    road: {
      layers: props.catalog.roadLayers,
      tiles: roadTiles,
      visible,
      hiddenKeys,
      avoidance: props.look.roadAvoidance,
      avoidanceShown: props.look.roadAvoidanceShown,
      inspectedShape: props.inspectedShape,
      legalShown: visible[mapDisplay.legalRestriction.layerId] === true,
      basemapRoadWidth: props.basemapRoadWidth,
    },
    regulationReference: {
      tiles: {
        urls: [regulationReferenceTileUrl()],
        sourceLayer: regionTileConfig.regulation_reference.layer_name,
        attribution: regionTileConfig.regulation_reference.attribution,
      },
      shown: visible[mapDisplay.regulationReference.layerId] === true,
      hiddenKeys: hiddenKeys[mapDisplay.regulationReference.layerId] ?? [],
      roadWidth: props.basemapRoadWidth,
    },
    axis: axisStateFrom(props),
    point: {
      tiles: { urls: pointTileUrls(), ...pointZoom },
      visible,
      hiddenKeys,
      nearPath: props.look.surroundingsShown ? null : (props.splicedRoute ?? props.routePath),
    },
    weather: weatherStateFrom(props.look.dynamicWeather, props.look.hazardRanges),
    route: routeStateFrom(props),
  };
}

/** 基礎地図の見え方。道路タブの段を道に塗っている間は、塗った道を読ませるため灰色に薄める。 */
export function basemapLookOf(look: Pick<SceneLook, "mapTheme" | "roadAvoidanceShown">): BasemapLook {
  return { theme: look.mapTheme, muted: look.roadAvoidanceShown };
}

// 難所を数える軸が無い間と、費用の軸の一覧が届く前・失敗の間（モードが0件）のルートの線。値を読まず中立色の1色で塗り、凡例を持たない。
const UNPAINTED_ROUTE_STYLE_MODE: RouteStyleMode = {
  id: UNSELECTED_LENS_ID,
  legend: [],
  colorExpression: ["to-color", LENS_NEUTRAL_COLOR],
};

function getRouteStyleMode(modes: readonly RouteStyleMode[], id: LensId): RouteStyleMode {
  const found = modes.find((mode) => mode.id === id);
  if (found) return found;
  if (modes.length === 0) return UNPAINTED_ROUTE_STYLE_MODE;
  // 軸が消えた等でidのモードが無くなっていたら先頭へ倒す。選択中の色分けが黙って変わるため警告を残す。
  debugLog(
    "map:route-style-mode",
    `route style mode "${id}" not found, falling back to "${modes[0].id}"`,
    { requestedId: id, availableIds: modes.map((mode) => mode.id) },
    "warn",
  );
  return modes[0];
}

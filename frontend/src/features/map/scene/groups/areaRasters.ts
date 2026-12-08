/** 地域に固定され、時間で変わらない面（色別標高図・土地被覆・起伏の陰影）。
 *
 * どれも基礎地図の道路網より下へ入る。色別標高図と土地被覆は**明示的にONにしたものだけ**が出て、陰影は坂の在りかを
 * 示す下地としていつも描く。
 */
import { sceneSourceId, type SceneSourceId } from "@/features/map/scene/sceneBuilders";
import { mapDisplay } from "@/types/generated/mapDisplay";
import { primaryAttributes } from "@/types/generated/primaryAttributes";
import regionTileConfig from "@/types/generated/region-tile-config.json";

import { declareGroup, type SceneLayerEntry, type SceneSourceEntry } from "@/features/map/scene/mapSceneGroups";

/** 面の濃さ。**動かす前に`docs/modules/frontend/static-map-layers.md`「面の濃さ」を読む**
 * ——下限・上限の両方に根拠がある。 */
const AREA = mapDisplay.area;

/** 土地被覆タイル（実データを持つ範囲・タイルの一辺。正本は配信側で、生成物から受け取る）。 */
const LANDCOVER = regionTileConfig.landcover;

/** 国土地理院タイル（実データを持つ上限・タイルの一辺・要求するURL・出典表記）。色別標高図のURLは配信元の住所で、画面が直に読む。 */
const GSI = regionTileConfig.gsi;

/** 標高(m) = 原点 + (R*65536 + G*256 + B) * 刻み。**係数は詰め方から決まる**ので、
 * backendが配る刻みと原点だけから組み立てる。 */
const TERRAIN_RGB = {
  red: 256 * 256 * GSI.terrain.rgb_unit_m,
  green: 256 * GSI.terrain.rgb_unit_m,
  blue: GSI.terrain.rgb_unit_m,
  baseShift: -GSI.terrain.rgb_base_m,
} as const;

type AreaRasterRole = Extract<(typeof primaryAttributes)[number], { geometry: "area" }>["attr_id"] | "hillshade";

export type AreaRasterState = {
  /** 表示ON/OFF。指定が無い役割は出さない。陰影はいつも描くので読まない。 */
  readonly visible: Readonly<Partial<Record<Exclude<AreaRasterRole, "hillshade">, boolean>>>;
  /** タイルを取りに行くオリジン（環境で変わる）。 */
  readonly tileOrigin: string;
  /** 土地被覆タイルのURL（世代込みで配信側が組み立てたもの）。 */
  readonly landcoverTileUrl: string;
};

export const AREA_SOURCE_ID: Record<AreaRasterRole, SceneSourceId> = {
  elevation: sceneSourceId("area-elevation"),
  landcover: sceneSourceId("area-landcover"),
  hillshade: sceneSourceId("area-hillshade"),
};

function sourcesFor(state: AreaRasterState): readonly SceneSourceEntry[] {
  return [
    {
      id: AREA_SOURCE_ID.elevation,
      spec: {
        type: "raster",
        tileSize: GSI.relief.tile_size_px,
        maxzoom: GSI.relief.max_zoom,
        attribution: GSI.relief.attribution,
      },
      tiles: [GSI.relief.tile_url],
    },
    {
      id: AREA_SOURCE_ID.landcover,
      spec: {
        type: "raster",
        tileSize: LANDCOVER.tile_size_px,
        minzoom: LANDCOVER.min_zoom,
        maxzoom: LANDCOVER.max_zoom,
      },
      tiles: [state.landcoverTileUrl],
    },
    {
      id: AREA_SOURCE_ID.hillshade,
      spec: {
        type: "raster-dem",
        tileSize: GSI.terrain.tile_size_px,
        maxzoom: GSI.terrain.max_zoom,
        // backendが配信元の独自エンコードをTerrain-RGBへ移して返す。係数へ強調倍率を
        // 掛けるためcustomにする。
        encoding: "custom",
        redFactor: TERRAIN_RGB.red * AREA.terrainExaggeration,
        greenFactor: TERRAIN_RGB.green * AREA.terrainExaggeration,
        blueFactor: TERRAIN_RGB.blue * AREA.terrainExaggeration,
        baseShift: TERRAIN_RGB.baseShift * AREA.terrainExaggeration,
      },
      tiles: [`${state.tileOrigin}${GSI.terrain.tile_url}`],
    },
  ];
}

function layersFor(state: AreaRasterState): readonly SceneLayerEntry[] {
  const visible = (role: Exclude<AreaRasterRole, "hillshade">) => state.visible[role] === true;
  const raster = (role: "elevation" | "landcover", paint: Record<string, number>): SceneLayerEntry => ({
    role,
    tier: "area",
    source: AREA_SOURCE_ID[role],
    type: "raster",
    paint,
    visible: visible(role),
  });
  return [
    raster("elevation", { "raster-opacity": AREA.opacity, "raster-saturation": AREA.elevationSaturation }),
    raster("landcover", { "raster-opacity": AREA.landcoverOpacity }),
    {
      role: "hillshade",
      tier: "area",
      source: AREA_SOURCE_ID.hillshade,
      type: "hillshade",
      paint: {
        "hillshade-method": AREA.hillshadeMethod,
        "hillshade-exaggeration": AREA.hillshadeExaggeration,
        "hillshade-shadow-color": AREA.hillshadeShadowColor,
        "hillshade-highlight-color": AREA.hillshadeHighlightColor,
        "hillshade-illumination-direction": AREA.hillshadeIlluminationDeg,
        "hillshade-illumination-anchor": "map",
      },
      visible: true,
    },
  ];
}

export const areaRasterGroup = declareGroup<AreaRasterState>((state) => ({
  sources: sourcesFor(state),
  layers: layersFor(state),
}));

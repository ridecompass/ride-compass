/** 道の区間の線のタイル（生成物の`road_layers`の層ごと）の配信先と、地図のソースの宣言。同じタイルを読む部品は
 * ソースを分け合い、合成（`composeScene`）が1本へ畳む。 */
import { sceneSourceId, type SceneSourceId } from "@/features/map/scene/sceneBuilders";
import { ROAD_TILE_MAX_ZOOM, roadTileUrl } from "@/features/map/regionApi";

import type { SceneSourceEntry } from "@/features/map/scene/mapSceneGroups";

/** 道の区間の線のタイル（名前`layer`）のソース。 */
export function roadTileSourceId(layer: string): SceneSourceId {
  return sceneSourceId(`road-tiles-${layer}`);
}

/** 道の区間の線のタイル1つの配信先。 */
export type RoadTiles = {
  readonly urls: readonly string[];
  readonly sourceLayer: string;
  readonly minZoom: number;
  readonly maxZoom: number;
  /** そのタイルを読む層を出している間だけ、地図の出典の欄に出す出典。 */
  readonly attribution?: string;
};

/** 道の区間の線のタイル1つの宣言（生成物の`road_layers`の値）。 */
export type RoadTileDeclaration = {
  readonly source_layer: string;
  readonly min_zoom: number;
  /** 時刻で変わる交通規制で焼くか。焼く層だけが路面タイルのコマの印を読む。 */
  readonly timed: boolean;
  readonly attribution: string | null;
};

/** 道の区間の線のタイルの宣言ごとの配信先。路面タイルのコマの印`frame`は、時刻で変わる層のURLにだけ付ける
 * （読まない層へ付けると、コマが変わるたびに同じタイルを引き直す）。 */
export function roadTilesFrom<L extends string>(
  layers: Readonly<Record<L, RoadTileDeclaration>>,
  frame: string | null | undefined,
): Record<L, RoadTiles> {
  const tiles = Object.entries<RoadTileDeclaration>(layers).map(([name, layer]) => [
    name,
    {
      urls: [roadTileUrl(name, layer.timed ? frame : null)],
      sourceLayer: layer.source_layer,
      minZoom: layer.min_zoom,
      maxZoom: ROAD_TILE_MAX_ZOOM,
      ...(layer.attribution === null ? {} : { attribution: layer.attribution }),
    },
  ]);
  return Object.fromEntries(tiles) as Record<L, RoadTiles>;
}

/** 道の区間の線のタイルの宣言ごとの、地図のソースとsource-layer。 */
export function roadTileSources<L extends string>(
  layers: Readonly<Record<L, RoadTileDeclaration>>,
): Record<L, { readonly sourceId: SceneSourceId; readonly sourceLayer: string }> {
  const sources = Object.entries<RoadTileDeclaration>(layers).map(([name, layer]) => [
    name,
    { sourceId: roadTileSourceId(name), sourceLayer: layer.source_layer },
  ]);
  return Object.fromEntries(sources) as Record<L, { readonly sourceId: SceneSourceId; readonly sourceLayer: string }>;
}

/** 道の区間の線のタイル（名前`layer`）のソースの宣言。 */
export function roadTileSource(layer: string, tiles: RoadTiles): SceneSourceEntry {
  return {
    id: roadTileSourceId(layer),
    spec: {
      type: "vector",
      minzoom: tiles.minZoom,
      maxzoom: tiles.maxZoom,
      ...(tiles.attribution === undefined ? {} : { attribution: tiles.attribution }),
    },
    tiles: tiles.urls,
  };
}

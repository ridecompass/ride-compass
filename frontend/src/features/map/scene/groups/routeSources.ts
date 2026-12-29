/** ルートの線のソース（候補・選択中・区間・ルート編集で押せる候補と囲む区間・選んだ区間）。どのレイヤーがどのソースを
 * どの順に描くかは`scene/groups/routes.ts: routeGroup`が決める。 */
import type { Feature, LineString, Position } from "geojson";

import type { SceneSourceEntry } from "@/features/map/scene/mapSceneGroups";
import { sceneSourceId, type SceneSourceId } from "@/features/map/scene/sceneBuilders";

/** [経度, 緯度] の並び。 */
export type RoutePath = readonly Position[];

export type RouteShape = { readonly path: RoutePath; readonly properties?: Readonly<Record<string, unknown>> };

/** 区間の線の地物が持つ、選んでいる候補の中の区間の番号（`segments`の並びの位置）。 */
export const ROUTE_SEGMENT_INDEX_PROPERTY = "index";
/** 区間の線の地物が持つ、利用者が好む・避けるにした道の区分を通ったか（区間の内訳の好む道で下げた秒・避ける道で上乗せした秒が
 * 0でないか）。両脇の線を絞る。 */
export const ROUTE_SEGMENT_PREFERRED_PROPERTY = "preferred";
export const ROUTE_SEGMENT_AVOIDED_PROPERTY = "avoided";

/** 区間の線の地物が持つ、薄めて描くか（走り終えた所と、ルート編集で選んでいない道）。 */
export const ROUTE_SEGMENT_FADED_PROPERTY = "faded";

export type RouteLine = { readonly routeId: string; readonly path: RoutePath };

export const ROUTE_SOURCE = {
  candidates: sceneSourceId("route-candidates"),
  selected: sceneSourceId("route-selected"),
  segments: sceneSourceId("route-segments"),
  editOptions: sceneSourceId("route-edit-options"),
  ringed: sceneSourceId("route-ringed"),
  selectedSection: sceneSourceId("route-selected-section"),
} as const;

function line(path: RoutePath, properties: Readonly<Record<string, unknown>> = {}): Feature<LineString> {
  return {
    type: "Feature",
    geometry: { type: "LineString", coordinates: path.map(([lng, lat]) => [lng, lat]) },
    properties: { ...properties },
  };
}

function geojsonSource(id: SceneSourceId, features: readonly Feature<LineString>[]): SceneSourceEntry {
  return { id, spec: { type: "geojson" }, data: { type: "FeatureCollection", features: [...features] } };
}

export function routeSourceEntries(parts: {
  /** 参考線として描く候補。 */
  readonly references: readonly RouteLine[];
  readonly selected: RouteLine | null;
  readonly segments: readonly RouteShape[];
  /** ルート編集の候補。 */
  readonly editOptions: readonly RouteLine[];
  /** ルート編集で囲む区間。 */
  readonly ringed: readonly RoutePath[];
  readonly selectedSection: RoutePath | null;
}): readonly SceneSourceEntry[] {
  const routes = (list: readonly RouteLine[]) => list.map(({ routeId, path }) => line(path, { routeId }));
  const only = (path: RoutePath | null) => (path === null ? [] : [line(path)]);
  return [
    geojsonSource(ROUTE_SOURCE.candidates, routes(parts.references)),
    geojsonSource(ROUTE_SOURCE.selected, only(parts.selected?.path ?? null)),
    geojsonSource(
      ROUTE_SOURCE.segments,
      parts.segments.map((s) => line(s.path, s.properties)),
    ),
    geojsonSource(ROUTE_SOURCE.editOptions, routes(parts.editOptions)),
    geojsonSource(
      ROUTE_SOURCE.ringed,
      parts.ringed.map((path) => line(path)),
    ),
    geojsonSource(ROUTE_SOURCE.selectedSection, only(parts.selectedSection)),
  ];
}

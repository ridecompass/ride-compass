/** ルートの線のソース（候補・選択中・区間・入れ替え先の帯・外れる区間とその両端・選んだ区間）。どのレイヤーがどのソースを
 * どの順に描くかは`scene/groups/routes.ts: routeGroup`が決める。 */
import type { Feature, LineString, Point, Position } from "geojson";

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
/** 区間の線の地物が持つ、道のりのグラフか地図で選んだ区間か。選んだ区間の線を、ほかの区間の線より手前へ描き直すのに絞る。 */
export const ROUTE_SEGMENT_SELECTED_PROPERTY = "selected";

/** 入れ替え先の帯の地物が持つ、選んでいる入れ替え先か。 */
export const SPLICE_BAND_FOCUSED_PROPERTY = "focused";
/** 外れる区間の端の地物が持つ、地点のピンと重なるか。 */
export const SPLICE_END_ON_PIN_PROPERTY = "onPin";

type RouteLine = { readonly routeId: string; readonly path: RoutePath };

export const ROUTE_SOURCE = {
  candidates: sceneSourceId("route-candidates"),
  selected: sceneSourceId("route-selected"),
  segments: sceneSourceId("route-segments"),
  spliceBands: sceneSourceId("route-splice-bands"),
  spliceReplaced: sceneSourceId("route-splice-replaced"),
  spliceEnds: sceneSourceId("route-splice-ends"),
  selectedSection: sceneSourceId("route-selected-section"),
} as const;

function line(path: RoutePath, properties: Readonly<Record<string, unknown>> = {}): Feature<LineString> {
  return {
    type: "Feature",
    geometry: { type: "LineString", coordinates: path.map(([lng, lat]) => [lng, lat]) },
    properties: { ...properties },
  };
}

function geojsonSource(id: SceneSourceId, features: readonly Feature<LineString | Point>[]): SceneSourceEntry {
  return { id, spec: { type: "geojson" }, data: { type: "FeatureCollection", features: [...features] } };
}

export function routeSourceEntries(parts: {
  /** 参考線として描く候補。 */
  readonly references: readonly RouteLine[];
  readonly selected: RouteLine | null;
  readonly segments: readonly RouteShape[];
  readonly spliceBands: readonly RouteShape[];
  readonly spliceReplaced: readonly RouteShape[];
  readonly spliceEnds: readonly { readonly point: Position; readonly onPin: boolean }[];
  readonly selectedSection: RoutePath | null;
}): readonly SceneSourceEntry[] {
  const shapes = (list: readonly RouteShape[]) => list.map((s) => line(s.path, s.properties));
  return [
    geojsonSource(
      ROUTE_SOURCE.candidates,
      parts.references.map((c) => line(c.path, { routeId: c.routeId })),
    ),
    geojsonSource(ROUTE_SOURCE.selected, parts.selected === null ? [] : [line(parts.selected.path)]),
    geojsonSource(ROUTE_SOURCE.segments, shapes(parts.segments)),
    geojsonSource(ROUTE_SOURCE.spliceBands, shapes(parts.spliceBands)),
    geojsonSource(ROUTE_SOURCE.spliceReplaced, shapes(parts.spliceReplaced)),
    geojsonSource(
      ROUTE_SOURCE.spliceEnds,
      parts.spliceEnds.map(({ point: [lng, lat], onPin }) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [lng, lat] },
        properties: { [SPLICE_END_ON_PIN_PROPERTY]: onPin },
      })),
    ),
    geojsonSource(ROUTE_SOURCE.selectedSection, parts.selectedSection === null ? [] : [line(parts.selectedSection)]),
  ];
}

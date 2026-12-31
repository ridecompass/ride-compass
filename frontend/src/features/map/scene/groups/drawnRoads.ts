/**
 * 道指定で地図に置いた必ず通る道。経由地の色の実線と走る向きの矢印で出し、通れない所を近くの道でつないだ道は破線にする。
 * 引きかけの道の始まりは点で出す。
 */
import type { ExpressionSpecification } from "maplibre-gl";

import { mapDisplay } from "@/types/generated/mapDisplay";
import type { Coordinates } from "@/types/route";
import type { SemanticColors } from "@/lib/mapTheme";

import { declareGroup } from "@/features/map/scene/mapSceneGroups";
import { sceneSourceId } from "@/features/map/scene/sceneBuilders";
import { HIT_WIDTH_PX, ROUTE_ARROW_IMAGE } from "@/features/map/scene/groups/routes";

const SOURCE = {
  roads: sceneSourceId("drawn-roads"),
  start: sceneSourceId("drawn-road-start"),
};
const ROUND_CAP = { "line-cap": "round", "line-join": "round" } as const;

// 選んだ道の縁取りの太さと始まりの点は、帯の選びと番号の丸に揃える。
const BAND = mapDisplay.band;
const ROUTE = mapDisplay.route;

const ROAD_ID = "id";
const JOINED = "j";
const SELECTED = "s";
const IS_SELECTED: ExpressionSpecification = ["==", ["get", SELECTED], 1];
/** 必ず通る道を押して選ぶ当たり判定の対象。地物の`id`は道の番号。 */
export const ROAD_HIT_TARGET = "drawnRoad";
export const ROAD_ID_PROPERTY = ROAD_ID;
/** 通れない所をつないだ道の破線（線の太さを1とした、線と間の長さ）。 */
const JOINED_DASH = [1.5, 1];
const IS_JOINED: ExpressionSpecification = ["==", ["get", JOINED], 1];

/** 地図に出す必ず通る道。`joined`は、選んでいる候補がその道の通れない所を近くの道でつないだか。 */
export interface RoadMark {
  readonly id: number;
  readonly line: readonly Coordinates[];
  readonly joined: boolean;
}

export type DrawnRoadState = {
  /** 必ず通る道（通る順）と、選んでいる道の番号（選んでいなければnull）、引きかけの道の始まり（引いていなければnull）。 */
  readonly roads: readonly RoadMark[];
  readonly selected: number | null;
  readonly start: Coordinates | null;
  readonly semantic: SemanticColors;
};

export const drawnRoadGroup = declareGroup<DrawnRoadState>(({ roads, selected, start, semantic }) => ({
  sources: [
    {
      id: SOURCE.roads,
      spec: { type: "geojson" },
      data: {
        type: "FeatureCollection",
        features: roads.map((road) => ({
          type: "Feature" as const,
          geometry: { type: "LineString" as const, coordinates: road.line.map((p) => [p.longitude, p.latitude]) },
          properties: {
            [ROAD_ID]: road.id,
            [JOINED]: road.joined ? 1 : 0,
            [SELECTED]: road.id === selected ? 1 : 0,
          },
        })),
      },
    },
    {
      id: SOURCE.start,
      spec: { type: "geojson" },
      data: {
        type: "FeatureCollection",
        features:
          start === null
            ? []
            : [
                {
                  type: "Feature" as const,
                  geometry: { type: "Point" as const, coordinates: [start.longitude, start.latitude] },
                  properties: {},
                },
              ],
      },
    },
  ],
  // 縁取り・線・矢印の順に描く。選んだ道は縁取りを太くする。
  layers: [
    {
      role: "roadCasing",
      tier: "route",
      source: SOURCE.roads,
      type: "line",
      visible: roads.length > 0,
      layout: ROUND_CAP,
      paint: {
        "line-color": semantic.mark_stroke,
        "line-width": [
          "case",
          IS_SELECTED,
          ROUTE.casingWidthsPx.detail + BAND.selectedEdgeWidthPx * 2,
          ROUTE.casingWidthsPx.detail,
        ],
      },
    },
    {
      role: "roadLine",
      tier: "route",
      source: SOURCE.roads,
      type: "line",
      visible: roads.some((road) => !road.joined),
      layout: ROUND_CAP,
      filter: ["!", IS_JOINED],
      paint: { "line-color": semantic.pin_waypoint, "line-width": ROUTE.lineWidthsPx.detail },
    },
    {
      role: "roadJoinedLine",
      tier: "route",
      source: SOURCE.roads,
      type: "line",
      visible: roads.some((road) => road.joined),
      filter: IS_JOINED,
      paint: {
        "line-color": semantic.pin_waypoint,
        "line-width": ROUTE.lineWidthsPx.detail,
        "line-dasharray": JOINED_DASH,
      },
    },
    {
      role: "roadArrow",
      tier: "route",
      source: SOURCE.roads,
      type: "symbol",
      visible: roads.length > 0,
      layout: {
        "icon-image": ROUTE_ARROW_IMAGE.id,
        "symbol-placement": "line",
        "symbol-spacing": ROUTE.arrowSpacingPx,
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
      paint: { "icon-color": semantic.route_arrow },
    },
    {
      role: "roadHit",
      tier: "route",
      source: SOURCE.roads,
      type: "line",
      visible: roads.length > 0,
      layout: ROUND_CAP,
      paint: { "line-color": semantic.hit, "line-opacity": 0, "line-width": HIT_WIDTH_PX },
      hitTargets: [ROAD_HIT_TARGET],
    },
    {
      role: "roadStart",
      tier: "route",
      source: SOURCE.start,
      type: "circle",
      visible: start !== null,
      paint: {
        "circle-color": semantic.pin_waypoint,
        "circle-radius": BAND.numberDiscRadiusPx / 2,
        "circle-stroke-color": semantic.mark_stroke,
        "circle-stroke-width": BAND.numberDiscStrokeWidthPx,
      },
    },
  ],
  images: [ROUTE_ARROW_IMAGE],
}));

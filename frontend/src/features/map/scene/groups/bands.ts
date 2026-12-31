/**
 * 道指定で地図に置いたもの。走りたい所として描いた帯は、描いた幅（地上の長さ）の太い半透明の線と、見分ける番号（描いた順。走る順ではない。
 * 1本だけなら出さない）と、描いた向きの矢印で出す。必ず通る道は、経由地の色の実線と走る向きの矢印で出し、通れない所を近くの道でつないだ
 * 道は破線にする。引きかけの道の始まりは点で出す。
 */
import type { ExpressionSpecification } from "maplibre-gl";

import { mapDisplay } from "@/types/generated/mapDisplay";
import type { Coordinates, RideBand } from "@/types/route";
import { groundMetersPerPixel } from "@/lib/mapScale";
import type { SemanticColors } from "@/lib/mapTheme";

import { declareGroup } from "@/features/map/scene/mapSceneGroups";
import { sceneSourceId } from "@/features/map/scene/sceneBuilders";
import { HIT_WIDTH_PX, ROUTE_ARROW_IMAGE } from "@/features/map/scene/groups/routes";

const SOURCE = {
  lines: sceneSourceId("ride-bands"),
  starts: sceneSourceId("ride-band-starts"),
  roads: sceneSourceId("drawn-roads"),
  roadStart: sceneSourceId("drawn-road-start"),
};
const ROUND_CAP = { "line-cap": "round", "line-join": "round" } as const;

const BAND = mapDisplay.band;
const ROUTE = mapDisplay.route;

const WIDTH_AT_ZOOM_0 = "w0";
const NUMBER = "n";
const SELECTED = "s";
const IS_SELECTED: ExpressionSpecification = ["==", ["get", SELECTED], 1];

/** 帯を押して選ぶ当たり判定の対象。地物の`n`は1から数えた帯の番号。 */
export const BAND_HIT_TARGET = "rideBand";
export const BAND_NUMBER_PROPERTY = NUMBER;

const ROAD_ID = "id";
const JOINED = "j";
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

/** 帯の幅を、どの拡大でも同じ地上の長さに見える線の太さにする式（緯度は帯の始まりで決める）。 */
const BAND_WIDTH: ExpressionSpecification = [
  "interpolate",
  ["exponential", 2],
  ["zoom"],
  0,
  ["get", WIDTH_AT_ZOOM_0],
  24,
  ["*", ["get", WIDTH_AT_ZOOM_0], 2 ** 24],
];

export type BandState = {
  readonly bands: readonly RideBand[];
  /** 地図で選んだ帯（0から数えた番号）。選んでいなければnull。 */
  readonly selected: number | null;
  /** 帯を通る道が無かったか。 */
  readonly refused: boolean;
  /** 必ず通る道（通る順）と、選んでいる道の番号（選んでいなければnull）、引きかけの道の始まり（引いていなければnull）。 */
  readonly roads: readonly RoadMark[];
  readonly selectedRoad: number | null;
  readonly roadStart: Coordinates | null;
  readonly semantic: SemanticColors;
};

export const bandGroup = declareGroup<BandState>(
  ({ bands, selected, refused, roads, selectedRoad, roadStart, semantic }) => ({
    sources: [
      {
        id: SOURCE.lines,
        spec: { type: "geojson" },
        data: {
          type: "FeatureCollection",
          features: bands.map((band, index) => {
            const metersPerPx = groundMetersPerPixel(band.path[0].latitude, 0);
            return {
              type: "Feature",
              geometry: { type: "LineString", coordinates: band.path.map((p) => [p.longitude, p.latitude]) },
              properties: {
                [WIDTH_AT_ZOOM_0]: band.widthM / metersPerPx,
                [NUMBER]: index + 1,
                [SELECTED]: index === selected ? 1 : 0,
              },
            };
          }),
        },
      },
      {
        id: SOURCE.starts,
        spec: { type: "geojson" },
        data: {
          type: "FeatureCollection",
          features: bands.map((band, index) => ({
            type: "Feature" as const,
            geometry: { type: "Point" as const, coordinates: [band.path[0].longitude, band.path[0].latitude] },
            properties: { [NUMBER]: index + 1 },
          })),
        },
      },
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
              [SELECTED]: road.id === selectedRoad ? 1 : 0,
            },
          })),
        },
      },
      {
        id: SOURCE.roadStart,
        spec: { type: "geojson" },
        data: {
          type: "FeatureCollection",
          features:
            roadStart === null
              ? []
              : [
                  {
                    type: "Feature" as const,
                    geometry: { type: "Point" as const, coordinates: [roadStart.longitude, roadStart.latitude] },
                    properties: {},
                  },
                ],
        },
      },
    ],
    layers: [
      {
        role: "band",
        tier: "route",
        source: SOURCE.lines,
        type: "line",
        visible: bands.length > 0,
        layout: ROUND_CAP,
        paint: {
          "line-color": refused ? semantic.ride_band_refused : semantic.ride_band,
          "line-opacity": ["case", IS_SELECTED, BAND.selectedOpacity, BAND.opacity],
          "line-width": BAND_WIDTH,
        },
      },
      // 選んだ帯の縁取り（帯の幅の外側の細い線）。
      {
        role: "bandSelectedEdge",
        tier: "route",
        source: SOURCE.lines,
        type: "line",
        visible: selected !== null,
        layout: ROUND_CAP,
        filter: IS_SELECTED,
        paint: {
          "line-color": refused ? semantic.ride_band_refused : semantic.ride_band_mark,
          "line-width": BAND.selectedEdgeWidthPx,
          "line-gap-width": BAND_WIDTH,
        },
      },
      // 押す当たりは帯の芯の指の幅だけ（と番号の丸）。帯の幅いっぱいにすると、帯の中の道に地点を置けない。
      {
        role: "bandHit",
        tier: "route",
        source: SOURCE.lines,
        type: "line",
        visible: bands.length > 0,
        layout: ROUND_CAP,
        paint: { "line-color": semantic.hit, "line-opacity": 0, "line-width": HIT_WIDTH_PX },
        hitTargets: [BAND_HIT_TARGET],
      },
      {
        role: "bandArrow",
        tier: "route",
        source: SOURCE.lines,
        type: "symbol",
        visible: bands.length > 0,
        // 帯の向きはルートの線の向きと同じ印として読ませるので、矢印の絵と間隔をルートの矢印の宣言から引く。
        layout: {
          "icon-image": ROUTE_ARROW_IMAGE.id,
          "symbol-placement": "line",
          "symbol-spacing": ROUTE.arrowSpacingPx,
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
        paint: { "icon-color": semantic.ride_band_mark, "icon-opacity": BAND.arrowOpacity },
      },
      {
        role: "bandNumberDisc",
        tier: "route",
        source: SOURCE.starts,
        type: "circle",
        visible: bands.length > 1,
        paint: {
          "circle-color": semantic.ride_band_mark,
          "circle-radius": BAND.numberDiscRadiusPx,
          "circle-stroke-color": semantic.mark_stroke,
          "circle-stroke-width": BAND.numberDiscStrokeWidthPx,
        },
        hitTargets: [BAND_HIT_TARGET],
      },
      {
        role: "bandNumber",
        tier: "route",
        source: SOURCE.starts,
        type: "symbol",
        visible: bands.length > 1,
        layout: {
          "text-field": ["to-string", ["get", NUMBER]],
          "text-font": ["Noto Sans Bold"],
          "text-size": BAND.numberTextSizePx,
          "text-allow-overlap": true,
          "text-ignore-placement": true,
        },
        paint: { "text-color": semantic.mark_glyph },
      },
      // 必ず通る道は帯より上に、縁取り・線・矢印の順に描く。選んだ道は縁取りを太くする。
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
        source: SOURCE.roadStart,
        type: "circle",
        visible: roadStart !== null,
        paint: {
          "circle-color": semantic.pin_waypoint,
          "circle-radius": BAND.numberDiscRadiusPx / 2,
          "circle-stroke-color": semantic.mark_stroke,
          "circle-stroke-width": BAND.numberDiscStrokeWidthPx,
        },
      },
    ],
    images: [ROUTE_ARROW_IMAGE],
  }),
);

/**
 * 道指定で地図に置いたもの。走りたい所として描いた帯は、描いた幅（地上の長さ）の太い半透明の線と、見分ける番号（描いた順。走る順ではない。
 * 1本だけなら出さない）と、描いた向きの矢印で出す。
 */
import type { ExpressionSpecification } from "maplibre-gl";

import { mapDisplay } from "@/types/generated/mapDisplay";
import type { RideBand } from "@/types/route";
import { groundMetersPerPixel } from "@/lib/mapScale";
import type { SemanticColors } from "@/lib/mapTheme";

import { declareGroup } from "@/features/map/scene/mapSceneGroups";
import { sceneSourceId } from "@/features/map/scene/sceneBuilders";
import { HIT_WIDTH_PX, ROUTE_ARROW_IMAGE } from "@/features/map/scene/groups/routes";

const SOURCE = {
  lines: sceneSourceId("ride-bands"),
  starts: sceneSourceId("ride-band-starts"),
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
  readonly semantic: SemanticColors;
};

export const bandGroup = declareGroup<BandState>(({ bands, selected, refused, semantic }) => ({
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
  ],
  images: [ROUTE_ARROW_IMAGE],
}));

/** 詳細を見ている道の強調と、地点・点の小窓が指す所の印。どちらも渡された形を自分のソースで描き、道のタイルを読まない
 * （道の層を出していなくても強調が出る）。 */
import type { FilterSpecification } from "maplibre-gl";

import { mapDisplay } from "@/types/generated/mapDisplay";
import palette from "@/types/generated/palette.json";

import { sceneSourceId } from "@/features/map/scene/sceneBuilders";

import { declareGroup, type SceneLayerEntry, type SceneSourceEntry } from "@/features/map/scene/mapSceneGroups";

const INSPECTED_SOURCE_ID = sceneSourceId("road-inspected");
const INSPECTED_POINT_RADIUS_PX = 6;
const INSPECTED_POINT_STROKE_PX = 3;
const INSPECTED_POINT_HALO_PX = 1;
/** 押した所を囲む輪の、中心から輪の内側の縁までの半径（px。MapLibre の丸の縁は半径の外へ描く）。一番大きく描いた地点の印の外に、隙間を空けて回す。 */
const INSPECTED_RING_RADIUS_PX = mapDisplay.point.iconSizePx / 2 + 6;
/** 輪の縁を下から積む順の色と太さ（px）。MapLibre の丸の縁は1本なので、暗い細線・白い縁・選んだ道の色の線を、太い順に下へ敷いて重ねる。 */
const INSPECTED_RING_STROKES = [
  { part: "halo", color: palette.semantic.mark_halo, widthPx: 7 },
  { part: "edge", color: palette.semantic.mark_stroke, widthPx: 5.5 },
  { part: "line", color: palette.semantic.inspected, widthPx: 3 },
] as const;
/** 地点・点の小窓が指す印（丸と、それを囲む輪）の、中心から縁の外までの半径（px）。小窓はこの分だけ離して置く。 */
export const INSPECTED_POINT_EXTENT_PX = INSPECTED_RING_RADIUS_PX + INSPECTED_RING_STROKES[0].widthPx;

export type InspectedState = {
  /** 詳細を見ている道の線の形か、地点・点の小窓が指す1点（経度, 緯度）。開いていなければ null。 */
  readonly shape: readonly (readonly [number, number])[] | null;
};

export const inspectedGroup = declareGroup<InspectedState>(({ shape }) => {
  const source: SceneSourceEntry = {
    id: INSPECTED_SOURCE_ID,
    spec: { type: "geojson" },
    data: {
      type: "FeatureCollection",
      features:
        shape === null
          ? []
          : [
              {
                type: "Feature",
                properties: {},
                geometry:
                  shape.length === 1
                    ? { type: "Point", coordinates: shape[0] }
                    : { type: "LineString", coordinates: shape },
              },
            ],
    },
  };
  const visible = shape !== null;
  const point = { tier: "observedLine", source: INSPECTED_SOURCE_ID, type: "circle", visible } as const;
  const pointFilter: FilterSpecification = ["==", ["geometry-type"], "Point"];
  const line: SceneLayerEntry = {
    role: "inspected",
    tier: "observedLine",
    source: INSPECTED_SOURCE_ID,
    type: "line",
    paint: {
      "line-color": palette.semantic.inspected,
      "line-width": mapDisplay.road.inspectedWidthPx,
      "line-opacity": 1,
    },
    filter: ["==", ["geometry-type"], "LineString"],
    visible,
  };
  // 地点・点の小窓が指す所。選んだ道と同じ色の丸に白い縁を付け、その外に暗い細線を引く（白い縁だけでは淡い地図の地に溶ける）。
  // MapLibre の丸の縁は1本なので、暗い細線は一回り大きい丸を下に敷いて描く。
  const pointHalo: SceneLayerEntry = {
    ...point,
    role: "inspectedPointHalo",
    paint: {
      "circle-color": palette.semantic.mark_halo,
      "circle-radius": INSPECTED_POINT_RADIUS_PX + INSPECTED_POINT_STROKE_PX + INSPECTED_POINT_HALO_PX,
    },
    filter: pointFilter,
  };
  const pointMark: SceneLayerEntry = {
    ...point,
    role: "inspectedPoint",
    paint: {
      "circle-color": palette.semantic.inspected,
      "circle-radius": INSPECTED_POINT_RADIUS_PX,
      "circle-stroke-color": palette.semantic.mark_stroke,
      "circle-stroke-width": INSPECTED_POINT_STROKE_PX,
    },
    filter: pointFilter,
  };
  // 押した所の丸は地点の印の下に隠れるので、印の外を輪で囲んで、印が密な所でもどの印の小窓かを見せる。
  const ring: SceneLayerEntry[] = INSPECTED_RING_STROKES.map(({ part, color, widthPx }) => ({
    ...point,
    role: `inspectedRing-${part}`,
    paint: {
      "circle-opacity": 0,
      "circle-radius": INSPECTED_RING_RADIUS_PX,
      "circle-stroke-color": color,
      "circle-stroke-width": widthPx,
    },
    filter: pointFilter,
  }));
  return { sources: [source], layers: [line, pointHalo, pointMark, ...ring] };
});

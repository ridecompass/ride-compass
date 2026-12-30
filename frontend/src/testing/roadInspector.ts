// 道の窓の応答（backend `POST /api/region/road-inspector`）を組み立てる道具。
import type { RoadInspection } from "@/features/map/regionApi";

/** 押した道の事実（東へ約90m、平らで、道の区分の並びは無い）。 */
const ROAD_SECTION: NonNullable<RoadInspection["section"]> = {
  geometry: {
    type: "LineString",
    coordinates: [
      [139.7, 35.68, 10],
      [139.701, 35.68, 10],
    ],
  },
  point_distances_m: [0, 90],
  point_grades_percent: [null, 0],
  start_latitude: 35.68,
  start_longitude: 139.7,
  end_latitude: 35.68,
  end_longitude: 139.701,
  distance_km: 0.09,
  sustained_gradient_percent: 0,
  average_gradient_percent: 0,
  regulations: [],
  road_classes: {},
};

/** 道の窓の応答。 */
export function inspectorResult(overrides: Partial<RoadInspection> = {}): RoadInspection {
  return { highway: "residential", tags: { toll: "yes", name: "明治通り" }, section: ROAD_SECTION, ...overrides };
}

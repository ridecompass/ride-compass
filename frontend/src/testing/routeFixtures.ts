// ルート候補とその周り（生成の条件・区間）の組み立て。呼び出し側は変えたいフィールドだけ渡す。
// **既定値は型を満たすための空だけ。** 見たい値（id・方位・距離等）は呼び出し側が書く。
import { haversineKm } from "@/lib/geoDistance";
import type { GenerationConditions, PlaceCandidate, RouteCandidate, RouteSegmentDetail } from "@/types/route";
import { STANDARD_COST_PREFERENCE } from "@/lib/costPreference";

/** `RouteCandidate`の組み立て（backendは既定値の項目も必ず返すため、型は全フィールドが必須）。 */
export function makeRouteCandidate(overrides: Partial<RouteCandidate> = {}): RouteCandidate {
  return {
    id: "",
    kind: "loop",
    direction_label: "",
    is_fastest: false,
    order: { per_km: false, seconds: 0 },
    network_revision: 1,
    distance_km: 0,
    geometry: { type: "LineString", coordinates: [] },
    point_distances_m: [],
    elevation_gain_m: null,
    segments: [],
    estimated_duration_seconds: 0,
    wind_previous_run_from: null,
    cost_seconds: 0,
    penalty: {
      axis_seconds: {},
      preferred_seconds: 0,
      avoided_seconds: 0,
      ride_band_seconds: 0,
      turn_penalty_seconds: 0,
      total_seconds: 0,
      burden_seconds: 0,
    },
    penalty_seconds_per_km: 0,
    missing_travel_data_share: 0,
    edge_ids: [],
    edge_point_offsets: [],
    node_ids: [],
    turns: [],
    waypoint_distances_km: [],
    ride_band_km: [],
    hard_spots: [],
    edit: null,
    ...overrides,
  };
}

/** 地点の名前 → [経度, 緯度]。 */
export type Places = Readonly<Record<string, readonly [number, number]>>;

/**
 * 地点を順に通る経路の形（`edge_ids`・`edge_point_offsets`・`node_ids`・`geometry`・`segments`）を、backendの契約
 * （`backend/app/domain/route.py: RouteCandidate`）どおりに組む。Edge idは両端の地点の名前を「-」でつないだもの、
 * Node idは地点の名前。Edgeごとに中間点を1つ挟むので、Edgeの境界の位置（`edge_point_offsets`）は座標の位置と食い違う。
 * 区間はEdge1本ずつで、長さはEdgeごとの`segmentKm`（省いたら形の大円距離）。点ごとの道のり（`point_distances_m`）は、
 * Edgeの始まりまでの長さの和に、中間点は長さの半分、終わりは長さを足したもの。
 */
export function routeThrough(
  places: Places,
  names: readonly string[],
  segmentKm?: readonly number[],
): Pick<
  RouteCandidate,
  "edge_ids" | "edge_point_offsets" | "node_ids" | "geometry" | "point_distances_m" | "segments"
> {
  const coordinates: number[][] = [];
  const distances: number[] = [];
  const segments: RouteSegmentDetail[] = [];
  let startM = 0;
  names.forEach((name, index) => {
    const [lon, lat] = places[name];
    if (index > 0) {
      const [prevLon, prevLat] = places[names[index - 1]];
      const middle = [(prevLon + lon) / 2, (prevLat + lat) / 2];
      coordinates.push(middle);
      const shape = [[prevLon, prevLat], middle, [lon, lat]];
      const shapeKm = shape
        .slice(1)
        .reduce(
          (km, [toLon, toLat], i) =>
            km + haversineKm({ latitude: shape[i][1], longitude: shape[i][0] }, { latitude: toLat, longitude: toLon }),
          0,
        );
      const distanceKm = segmentKm?.[index - 1] ?? shapeKm;
      const shapeM = [startM, startM + (distanceKm * 1000) / 2, startM + distanceKm * 1000];
      distances.push(shapeM[1]);
      startM = shapeM[2];
      segments.push(
        makeRouteSegment({
          geometry: { type: "LineString", coordinates: shape },
          point_distances_m: shapeM,
          start_latitude: prevLat,
          start_longitude: prevLon,
          end_latitude: lat,
          end_longitude: lon,
          distance_km: distanceKm,
        }),
      );
    }
    coordinates.push([lon, lat]);
    distances.push(startM);
  });
  return {
    edge_ids: names.slice(1).map((name, index) => `${names[index]}-${name}`),
    edge_point_offsets: names.map((_, index) => index * 2),
    node_ids: [...names],
    geometry: { type: "LineString", coordinates },
    point_distances_m: distances,
    segments,
  };
}

/** `GenerationConditions`（生成に使われた条件）の組み立て。 */
export function makeGenerationConditions(overrides: Partial<GenerationConditions> = {}): GenerationConditions {
  return {
    latitude: 0,
    longitude: 0,
    distance_km: 0,
    cost_preference: STANDARD_COST_PREFERENCE,
    road_avoidance: {},
    max_routes: 0,
    start_time: "",
    assumed_speed_kmh: 0,
    waypoints: null,
    destination: null,
    map_marks: [],
    corrected_destination: null,
    ...overrides,
  };
}

/** `RouteSegmentDetail`（候補の区間1つ）の組み立て。 */
export function makeRouteSegment(overrides: Partial<RouteSegmentDetail> = {}): RouteSegmentDetail {
  return {
    geometry: null,
    point_distances_m: null,
    point_grades_percent: null,
    start_latitude: 0,
    start_longitude: 0,
    end_latitude: 0,
    end_longitude: 0,
    distance_km: 0,
    estimated_arrival_time: null,
    penalty: {
      axis_seconds: {},
      preferred_seconds: 0,
      avoided_seconds: 0,
      ride_band_seconds: 0,
      turn_penalty_seconds: 0,
      total_seconds: 0,
      burden_seconds: 0,
    },
    lens_seconds_per_km: {},
    regulations: [],
    average_gradient_percent: null,
    sustained_gradient_percent: null,
    road_classes: {},
    avoidance_stretches: [],
    regulation_margin: false,
    stops: [],
    elevation_gain_m: null,
    ...overrides,
  };
}

/** 字・丁目で当たった住所（その範囲の代表の位置）。 */
export const AZA_CANDIDATE: PlaceCandidate = {
  kind: "address",
  level: "aza",
  name: "東京都千代田区丸の内二丁目",
  area: null,
  latitude: 35.679,
  longitude: 139.764,
};

/** 名前で当たった施設（辺りを持つ）。 */
export const FACILITY_CANDIDATE: PlaceCandidate = {
  kind: "facility",
  level: "point",
  name: "浅草寺",
  area: "台東区浅草二丁目",
  latitude: 35.7148,
  longitude: 139.7967,
};

/** 区間の代償の内訳（`penalty`）と、backend がそれから導く和（`total_seconds`）・負担の秒（`burden_seconds`）と地図のレンズと同じ1kmあたりの値
 * （`lens_seconds_per_km`。避ける道で上乗せした秒は入れない。`backend/app/domain/route.py`）を対で返す。足場は内訳だけ・1kmあたりだけの
 * backend が返さない組を作らない。 */
export function penaltyFields(
  axisSeconds: Record<string, number>,
  distanceKm: number,
  avoidedSeconds = 0,
): Pick<RouteSegmentDetail, "penalty" | "lens_seconds_per_km"> {
  const axisTotal = Object.values(axisSeconds).reduce((sum, seconds) => sum + seconds, 0);
  return {
    penalty: {
      axis_seconds: axisSeconds,
      preferred_seconds: 0,
      avoided_seconds: avoidedSeconds,
      ride_band_seconds: 0,
      turn_penalty_seconds: 0,
      total_seconds: axisTotal + avoidedSeconds,
      burden_seconds: axisTotal,
    },
    lens_seconds_per_km: {
      total: axisTotal / distanceKm,
      ...Object.fromEntries(Object.entries(axisSeconds).map(([axisId, seconds]) => [axisId, seconds / distanceKm])),
    },
  };
}

/** 候補の代償の内訳（`penalty`）と、backend がそれから導く和（`total_seconds`）とルート全体の1kmあたりの負担の秒
 * （`penalty_seconds_per_km`。負荷の設定が標準のときの値。避ける道で上乗せした秒は入れない。`backend/app/domain/route.py`）を対で返す。 */
export function candidatePenaltyFields(
  axisSeconds: Record<string, number>,
  distanceKm: number,
  avoidedSeconds = 0,
): Pick<RouteCandidate, "penalty" | "penalty_seconds_per_km"> {
  const { penalty } = penaltyFields(axisSeconds, distanceKm, avoidedSeconds);
  return { penalty, penalty_seconds_per_km: penalty.burden_seconds / distanceKm };
}

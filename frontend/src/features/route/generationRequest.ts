import { isDrawnRoad } from "@/features/route/usePointPlacement";
import type {
  Coordinates,
  CostPreference,
  PlacedWaypoint,
  RideBand,
  RoadAvoidanceOverride,
  RouteGenerateRequest,
} from "@/types/route";

// 生成リクエストのpayloadと、前に作ったときから変えた条件（`changedConditions`）を**同じ入力から**決める。
// 比べるのは入力の欄の全部（出発時刻だけは選んだときだけ）なので、送るのに比べない値を作れない。

/** 生成リクエストを決める入力一式（画面の状態から実効値へ解決済み）。 */
export interface GenerationInput {
  origin: Coordinates;
  /** 距離の目標距離。nullなら距離の目標を置かない（送らない）。 */
  distanceKm: number | null;
  maxRoutes: number;
  assumedSpeedKmh: number;
  startTime: Date;
  /** 道の区分の行ごとに選んだ避け方（選んでいない行は、backendが今の行へ揃える）。 */
  roadAvoidance: RoadAvoidanceOverride;
  /** つまみと軸ごとの倍率（利用者が選んだまま。今の費用の軸の一覧に無い軸の倍率と無効は除く）。 */
  costPreference: CostPreference;
  /** 置いた経由地（通る順。点と必ず通る道）と目的地。目的地が無ければ出発地へ戻る。 */
  waypoints: readonly PlacedWaypoint[];
  destination: Coordinates | null;
  /** 地図に描いた走りたい帯（描いた順。帯は通る点でなく、近くを描いた向きに走る道を安く見積もる目安）。 */
  rideBands: readonly RideBand[];
  /** 利用者が出発時刻を明示的に選んだか。falseの間の`startTime`は「今」へ張り付いて
   * 5分ごとに勝手に進むため、条件の比較には使えない（下記`changedConditions`）。 */
  startTimePinned: boolean;
}

/** 走りたい帯を、送る印の形にする。 */
export const mapMark = ({ path, widthM }: RideBand) => ({
  kind: "ride_band" as const,
  path: [...path],
  width_m: widthM,
});

/** 経由地を、送る形にする（必ず通る道は、つなぐ口が返した点と線）。 */
const sentWaypoint = (waypoint: PlacedWaypoint) =>
  isDrawnRoad(waypoint) ? { points: [...waypoint.points], line: [...waypoint.line] } : waypoint;

/** 画面の状態からbackendへ送るpayloadを組み立てる。 */
export function buildGenerateRequest(input: GenerationInput): RouteGenerateRequest {
  return {
    latitude: input.origin.latitude,
    longitude: input.origin.longitude,
    ...(input.distanceKm !== null ? { distance_km: input.distanceKm } : {}),
    road_avoidance: input.roadAvoidance,
    max_routes: input.maxRoutes,
    assumed_speed_kmh: input.assumedSpeedKmh,
    start_time: input.startTime.toISOString(),
    cost_preference: input.costPreference,
    ...(input.waypoints.length > 0 ? { waypoints: input.waypoints.map(sentWaypoint) } : {}),
    ...(input.destination !== null ? { destination: input.destination } : {}),
    ...(input.rideBands.length > 0
      ? {
          map_marks: input.rideBands.map(mapMark),
        }
      : {}),
  };
}

/** キー順に依存しないJSON化。`road_avoidance`・`cost_preference`のように、同じ内容でも
 * 組み立て方（保存値からの復元・キー整合による補完）でプロパティの並びが変わりうる
 * オブジェクトを、並びの違いだけで「条件が変わった」と誤判定しないため。配列
 * （`waypoints`）は順序自体に意味があるのでそのまま保つ。 */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** 比べる入力の欄。 */
export type ComparedField = Exclude<keyof GenerationInput, "startTimePinned">;

/** 比べる値。出発時刻は、利用者が選んだときだけ比べる——選んでいない間は「今」へ5分刻みで追従するので、
 * 放置するだけで値が変わり、何もしていないのに変えたことになってしまう。 */
function comparedValue(input: GenerationInput, field: ComparedField): unknown {
  if (field === "startTime") return input.startTimePinned ? input.startTime.toISOString() : null;
  return input[field];
}

/** 前に作ったときの入力から変えた、送る条件の欄（変えていなければ空）。 */
export function changedConditions(before: GenerationInput, after: GenerationInput): ComparedField[] {
  return (Object.keys(after) as (keyof GenerationInput)[])
    .filter((field): field is ComparedField => field !== "startTimePinned")
    .filter((field) => stableStringify(comparedValue(before, field)) !== stableStringify(comparedValue(after, field)));
}

import { translate } from "@/i18n/config";
import { ROUTE_SHAPE_NAMES } from "@/features/route/savedConditions";
import type { Coordinates, CostPreference, RoadAvoidanceOverride, RouteGenerateRequest } from "@/types/route";

// 生成リクエストのpayloadと、前に作ったときからの「変えた所」（`conditionChanges`）を**同じ入力から**決める。
// 変えた所の言葉は入力の欄ごとの表で持ち、欄を足すと表の型が落ちるので、送るのに比べない値を作れない。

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
  /** 置いた経由地（通る順）と目的地。目的地が無ければ出発地へ戻る。 */
  waypoints: readonly Coordinates[];
  destination: Coordinates | null;
  /** 利用者が出発時刻を明示的に選んだか。falseの間の`startTime`は「今」へ張り付いて
   * 5分ごとに勝手に進むため、条件の比較には使えない（下記`conditionChanges`）。 */
  startTimePinned: boolean;
}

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
    ...(input.waypoints.length > 0 ? { waypoints: [...input.waypoints] } : {}),
    ...(input.destination !== null ? { destination: input.destination } : {}),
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

type ComparedField = Exclude<keyof GenerationInput, "startTimePinned">;

const distanceText = (km: number | null) =>
  km === null
    ? translate("route.routeForm.noDistance")
    : translate("route.routeForm.distanceValue", { distance: String(km) });

const shapeName = (input: GenerationInput) => ROUTE_SHAPE_NAMES[input.destination === null ? "loop" : "destination"];

const fromTo = (before: string, after: string) => translate("route.conditionChanges.fromTo", { before, after });

/** 欄ごとの、変わったときに出す言葉。 */
const CHANGE_WORDING: Record<ComparedField, (before: GenerationInput, after: GenerationInput) => string> = {
  origin: () => translate("route.conditionChanges.origin"),
  distanceKm: (before, after) => fromTo(distanceText(before.distanceKm), distanceText(after.distanceKm)),
  maxRoutes: (before, after) =>
    translate("route.conditionChanges.maxRoutes", { before: String(before.maxRoutes), after: String(after.maxRoutes) }),
  assumedSpeedKmh: () => translate("route.conditionChanges.speed"),
  startTime: () => translate("route.conditionChanges.startTime"),
  roadAvoidance: () => translate("route.conditionChanges.details"),
  costPreference: () => translate("route.conditionChanges.details"),
  waypoints: () => translate("route.conditionChanges.waypoints"),
  destination: (before, after) =>
    shapeName(before) === shapeName(after)
      ? translate("route.conditionChanges.destination")
      : fromTo(shapeName(before), shapeName(after)),
};

/** 比べる値。出発時刻は、利用者が選んだときだけ比べる——選んでいない間は「今」へ5分刻みで追従するので、
 * 放置するだけで値が変わり、何もしていないのに「変えた所」が出てしまう。 */
function comparedValue(input: GenerationInput, field: ComparedField): unknown {
  if (field === "startTime") return input.startTimePinned ? input.startTime.toISOString() : null;
  return input[field];
}

/** 前に作ったときの入力から変えた所を、利用者へ見せる言葉で返す（同じ言葉は1つにまとめる。変えていなければ空）。 */
export function conditionChanges(before: GenerationInput, after: GenerationInput): string[] {
  const changed = (Object.keys(CHANGE_WORDING) as ComparedField[]).filter(
    (field) => stableStringify(comparedValue(before, field)) !== stableStringify(comparedValue(after, field)),
  );
  return [...new Set(changed.map((field) => CHANGE_WORDING[field](before, after)))];
}

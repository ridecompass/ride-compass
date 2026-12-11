import type { Coordinates, RoadAvoidanceOverride } from "@/types/route";
import { translate } from "@/i18n/config";

/** 生成の条件（「ルート設定」の入力）。出発地は位置の持ち主が持つので含まず、その日の走行条件（出発時刻・巡航速度）と、
 * 生成した候補も持たない。 */
export interface GenerationConditionsSnapshot {
  /** 周回か（終点を出発地にする）。 */
  loop: boolean;
  /** 目的地へ向かうとき、距離の目標を決めるか（周回はいつも決める。`targetsDistance`）。外している間も距離の入力は残す
   * （入れ直すと前の値に戻る）。 */
  distanceTargeted: boolean;
  /** 距離の入力（文字列のまま。「ルート設定」が持つ形）。 */
  distance: string;
  /** 候補数の入力（同上）。 */
  maxRoutes: string;
  waypoints: Coordinates[];
  /** 道の区分の行ごとに選んだ避け方（選んでいない行は無い）。 */
  roadAvoidance: RoadAvoidanceOverride;
}

/** 距離の刻み（km）。backendは0より大きい距離を受け付けるが、画面は狙った値へ合わせやすいよう、この刻みで選ばせる。
 * 距離の入力の下限も1刻み分。 */
export const DISTANCE_STEP_KM = 5;

/** 作るルートの形の名前。 */
export const ROUTE_SHAPE_NAMES = {
  loop: translate("route.shape.loop"),
  destination: translate("route.shape.destination"),
} as const;

/** 距離の目標を送るか。周回はいつも長さを決めて作り、目的地へ向かうときだけ決めないこともできる。 */
export function targetsDistance(conditions: Pick<GenerationConditionsSnapshot, "loop" | "distanceTargeted">): boolean {
  return conditions.loop || conditions.distanceTargeted;
}

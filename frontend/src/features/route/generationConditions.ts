import { translate } from "@/i18n/config";

/** 距離の刻み（km）。backendは0より大きい距離を受け付けるが、画面は狙った値へ合わせやすいよう、この刻みで選ばせる。
 * 距離の入力の下限も1刻み分。 */
export const DISTANCE_STEP_KM = 5;

/** 作るルートの形の名前。 */
export const ROUTE_SHAPE_NAMES = {
  loop: translate("route.shape.loop"),
  destination: translate("route.shape.destination"),
} as const;

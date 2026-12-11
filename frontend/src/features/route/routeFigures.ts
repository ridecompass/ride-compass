/**
 * 候補を見比べる値（距離・所要時間・負荷）の取り出しと、距離の表記。書式は使う側が選ぶ。
 */
import type { RouteCandidate } from "@/types/route";

/** 項目（名前の ID は辞書の`route.figures`）ごとに、候補の値を候補の単位（距離は km、所要時間と負荷は秒）で取り出す。
 * どの項目も小さいほど良い。所要時間を持たない候補は null。 */
export const ROUTE_FIGURES = {
  distance: (route: RouteCandidate): number | null => route.distance_km,
  duration: (route: RouteCandidate): number | null => route.estimated_duration_seconds,
  burden: (route: RouteCandidate): number | null => route.penalty.total_seconds,
};
export type RouteFigure = keyof typeof ROUTE_FIGURES;

/** 距離の表示の桁と単位。差を丸めて色を決めるのも同じ桁。 */
export const DISTANCE_SHOWN = { digits: 1, unit: "km" } as const;

/** 値の表記（例: `12.3km`・`38分`）。 */
export function formatMetric(shown: { digits: number; unit: string }, value: number): string {
  return `${value.toFixed(shown.digits)}${shown.unit}`;
}

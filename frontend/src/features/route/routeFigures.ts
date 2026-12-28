/**
 * 候補を見比べる値（距離・所要時間・負荷）の取り出し。書式は使う側が選ぶ。
 */
import type { RouteCandidate } from "@/types/route";

/** 見比べる値。候補そのものか、候補の一部の区間だけの値。 */
export type RouteFigures = Pick<RouteCandidate, "distance_km" | "estimated_duration_seconds"> & {
  penalty: Pick<RouteCandidate["penalty"], "burden_seconds">;
};

/** 項目（名前の ID は辞書の`route.figures`）ごとに、値を候補の単位（距離は km、所要時間と負荷は秒）で取り出す。
 * どの項目も小さいほど良い。 */
export const ROUTE_FIGURES = {
  distance: (route: RouteFigures): number => route.distance_km,
  duration: (route: RouteFigures): number => route.estimated_duration_seconds,
  burden: (route: RouteFigures): number => route.penalty.burden_seconds,
};
export type RouteFigure = keyof typeof ROUTE_FIGURES;

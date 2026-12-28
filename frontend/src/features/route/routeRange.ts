// ルートの一部の区間だけの、見比べる値。
import type { RouteFigures } from "@/features/route/routeFigures";
import { routeClock } from "@/lib/routeClock";
import { routeStretches } from "@/lib/routeDistance";
import type { RouteCandidate } from "@/types/route";

/** ルートの上の範囲。 */
export interface RouteRange {
  readonly route: RouteCandidate;
  readonly loKm: number;
  readonly hiKm: number;
}

/** 範囲の区間だけの値。 */
export function rangeFigures({ route, loKm, hiKm }: RouteRange): RouteFigures {
  const clock = routeClock(route);
  return {
    distance_km: hiKm - loKm,
    estimated_duration_seconds:
      clock === null
        ? (route.estimated_duration_seconds * (hiKm - loKm)) / route.distance_km
        : (clock(hiKm) - clock(loKm)) / 1000,
    penalty: {
      burden_seconds: routeStretches(route.segments).reduce((sum, { segment, startKm, endKm }) => {
        const inside = Math.min(hiKm, endKm) - Math.max(loKm, startKm);
        return inside > 0 ? sum + (segment.penalty.burden_seconds * inside) / (endKm - startKm) : sum;
      }, 0),
    },
  };
}

/** `now`の範囲を候補`after`の道に替えたときの、その区間だけの値。範囲の外も時刻と負荷が動くので、全体どうしの差を足す。 */
export function rangeFiguresAfter(now: RouteRange, after: RouteCandidate): RouteFigures {
  const section = rangeFigures(now);
  const moved = (valueOf: (figures: RouteFigures) => number) =>
    Math.max(0, valueOf(section) + valueOf(after) - valueOf(now.route));
  return {
    distance_km: moved((figures) => figures.distance_km),
    estimated_duration_seconds: moved((figures) => figures.estimated_duration_seconds),
    penalty: { burden_seconds: moved((figures) => figures.penalty.burden_seconds) },
  };
}

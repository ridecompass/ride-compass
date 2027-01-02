// 標高と負荷のグラフの見出しに出す、ルートの合計の値。走行中は、今いる所から先の残りだけを合わせる。

import { secondsToMinutes } from "@/lib/duration";
import { routeClock } from "@/lib/routeClock";
import { routeStretches } from "@/lib/routeDistance";
import { vocabulary } from "@/types/generated/vocabulary";
import type { RouteCandidate } from "@/types/route";

type TotalledRoute = Pick<RouteCandidate, "segments" | "penalty" | "elevation_gain_m" | "estimated_duration_seconds">;

export interface RouteTotals {
  /** 走る時間と待ち時間（分）。足すと、分へ丸めた所要時間になる。 */
  readonly ridingMinutes: number;
  readonly waitingMinutes: number;
  readonly signals: number;
  /** 標高の無いルートはnull。 */
  readonly elevationGainM: number | null;
  readonly burdenSeconds: number;
}

/** ルートの、始まりから`fromKm`の所より先の合計。`fromKm`がnullならルート全体。`fromKm`の所の区間は、残りの長さの割合だけ数える。 */
export function routeTotals(route: TotalledRoute, fromKm: number | null): RouteTotals {
  const ahead = routeStretches(route.segments).map(({ segment, startKm, endKm }) => {
    if (fromKm === null || fromKm <= startKm) return { segment, share: 1 };
    return { segment, share: fromKm < endKm ? (endKm - fromKm) / (endKm - startKm) : 0 };
  });
  const sum = (of: (segment: TotalledRoute["segments"][number]) => number) =>
    ahead.reduce((total, { segment, share }) => total + share * of(segment), 0);
  const clock = fromKm === null ? null : routeClock(route);
  const seconds =
    fromKm === null || clock === null
      ? route.estimated_duration_seconds
      : (clock(Number.POSITIVE_INFINITY) - clock(fromKm)) / 1000;
  const waitingMinutes = Math.round(secondsToMinutes(sum(({ wait_seconds }) => wait_seconds)));
  const signals = sum(({ stops }) => stops.find(({ label }) => label === vocabulary.signalCountLabel)?.count ?? 0);
  const climb = sum(({ elevation_gain_m }) => elevation_gain_m ?? 0);
  return {
    // 別々に丸めると、足した値が所要時間と1分ずれることがある。
    ridingMinutes: Math.max(0, Math.round(secondsToMinutes(seconds)) - waitingMinutes),
    waitingMinutes,
    signals: Math.round(signals),
    elevationGainM: fromKm === null || route.elevation_gain_m === null ? route.elevation_gain_m : climb,
    burdenSeconds: fromKm === null ? route.penalty.burden_seconds : sum(({ penalty }) => penalty.burden_seconds),
  };
}

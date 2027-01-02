/** 編集したルートの、元のルートとの差（距離・所要時間・負荷）。 */
import { MINUTE_UNIT, secondsToMinutes } from "@/lib/duration";
import { DISTANCE_SHOWN, roundToDigits } from "@/lib/numberFormat";
import type { RouteCandidate } from "@/types/route";

/** 見比べる値。候補そのものか、候補の一部の区間だけの値。 */
export type RouteFigures = Pick<RouteCandidate, "distance_km" | "estimated_duration_seconds"> & {
  penalty: Pick<RouteCandidate["penalty"], "burden_seconds">;
};

const MINUTES = { digits: 0, unit: MINUTE_UNIT };
/** 負荷は分に直した数で書き、所要時間と読み違える単位は付けない（`lib/routePenalty.ts: formatBurden`）。 */
const BURDEN = { digits: 0, unit: "" };

/** 指標ごとの元の値`base`と差`delta`（編集後 − 元）と、表示の桁・単位。差は画面に出す丸めた値どうしで引く（並べて見たときに、
 * 引き算が合わない数字を出さない）。 */
export function metricDifferences(origin: RouteFigures, edited: RouteFigures) {
  const compared = (shown: { digits: number; unit: string }, valueOf: (route: RouteFigures) => number) => {
    const [base, value] = [origin, edited].map((route) => roundToDigits(valueOf(route), shown.digits));
    return { ...shown, base, delta: roundToDigits(value - base, shown.digits) };
  };
  return {
    distance: compared(DISTANCE_SHOWN, (route) => route.distance_km),
    duration: compared(MINUTES, (route) => secondsToMinutes(route.estimated_duration_seconds)),
    burden: compared(BURDEN, (route) => secondsToMinutes(route.penalty.burden_seconds)),
  };
}
export type MetricDifference = ReturnType<typeof metricDifferences>["distance"];

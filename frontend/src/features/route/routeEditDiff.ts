/** 編集したルートの、元のルートとの差（距離・所要時間・負荷）と、その書き方。 */
import { ROUTE_FIGURES, type RouteFigure, type RouteFigures } from "@/features/route/routeFigures";
import { MINUTE_UNIT, secondsToMinutes } from "@/lib/duration";
import { DISTANCE_SHOWN, roundToDigits, signMark } from "@/lib/numberFormat";

/** 編集の前後で見比べる指標の1つ。値は表示の単位（所要は分）。 */
interface EditMetric {
  figure: RouteFigure;
  /** 表示の桁。差を丸めて色を決めるのも同じ桁。 */
  digits: number;
  unit: string;
  /** 候補の単位（`ROUTE_FIGURES`）から表示の単位へ。 */
  toShown: (value: number) => number;
}

/** 見比べる指標。 */
const EDIT_METRICS: readonly EditMetric[] = [
  { figure: "distance", ...DISTANCE_SHOWN, toShown: (km) => km },
  { figure: "duration", digits: 0, unit: MINUTE_UNIT, toShown: secondsToMinutes },
  { figure: "burden", digits: 0, unit: MINUTE_UNIT, toShown: secondsToMinutes },
];

/** 指標1つの元の値と差（編集後 − 元）。 */
export type MetricDifference = Omit<EditMetric, "toShown"> & {
  base: number;
  delta: number;
};

/** 指標ごとの元の値と差。差は画面に出す丸めた値どうしで引く（並べて見たときに、引き算が合わない数字を出さない）。 */
export function metricDifferences(origin: RouteFigures, edited: RouteFigures): MetricDifference[] {
  return EDIT_METRICS.map(({ toShown, ...metric }) => {
    const value = (figures: RouteFigures) =>
      roundToDigits(toShown(ROUTE_FIGURES[metric.figure](figures)), metric.digits);
    return { ...metric, base: value(origin), delta: value(edited) - value(origin) };
  });
}

/** 差の色の向き（増えたら`data-worse`・減ったら`data-better`）。表示する桁で丸めた差で決める——生の差で判断すると、
 * 画面には「±0」と出ているのに色だけ増減を主張する。 */
export function deltaTone({ delta, digits }: Pick<MetricDifference, "delta" | "digits">) {
  const shown = roundToDigits(delta, digits);
  return { "data-worse": shown > 0, "data-better": shown < 0 };
}

/** 差の表記（例: `+0.4`・`−2`・`±0`）。 */
export function formatDelta(value: number, digits: number): string {
  const rounded = roundToDigits(value, digits);
  if (rounded === 0) return "±0";
  return `${signMark(rounded)}${Math.abs(rounded).toFixed(digits)}`;
}

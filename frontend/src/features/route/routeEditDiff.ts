/**
 * 編集で作ったルートが、元にしたルートから何を変えたか。
 *
 * 変えた区間は、編集の手順（適用した乗り換えの列）からではなく**できた2本のEdge id列の差**から求める
 * ——乗り換えの範囲はそれぞれ適用した時点の経路に対する位置で、続けて当てた乗り換えを元の位置へ戻す
 * には手順の全部が要る。差なら、隣り合った乗り換えが1つの区間にまとまることも含めて、利用者が
 * 地図で見比べる形そのものになる。
 */
import { pairedStretches } from "@/features/route/routeSplice";
import { MINUTE_UNIT, secondsToMinutes } from "@/lib/duration";
import { roundToDigits, signMark } from "@/lib/numberFormat";
import { routeEdgeKms } from "@/lib/routeDistance";
import type { RouteCandidate } from "@/types/route";
import { tone } from "@/components/ui/Text/Text";

/** 変えた区間1つ。位置は元のルートの始点からの距離。 */
interface ChangedStretch {
  startKm: number;
  endKm: number;
  /** 変えた後の区間の長さ − 元の区間の長さ。 */
  lengthDiffKm: number;
}

/** 編集の前後で見比べる指標の1つ。`value`は表示の単位（所要は分）で、値が無ければnull。 */
interface EditMetric {
  /** 名前の ID（辞書の`route.figures`）。 */
  figure: "distance" | "duration" | "burden";
  /** 表示の桁。差を丸めて色を決めるのも同じ桁。 */
  digits: number;
  unit: string;
  value: (route: RouteCandidate) => number | null;
}

/** 見比べる指標（ルート結果と同じ項目）。編集面とできたルートの「元との違い」がこの1つの表を読む。 */
const EDIT_METRICS: readonly EditMetric[] = [
  { figure: "distance", digits: 1, unit: "km", value: (route) => route.distance_km },
  {
    figure: "duration",
    digits: 0,
    unit: MINUTE_UNIT,
    value: (route) =>
      route.estimated_duration_seconds === null ? null : secondsToMinutes(route.estimated_duration_seconds),
  },
  {
    figure: "burden",
    digits: 0,
    unit: MINUTE_UNIT,
    value: (route) => secondsToMinutes(route.penalty.total_seconds),
  },
];

/** 指標1つの元・編集後と差（編集後 − 元）。値を持たない側があれば差はnull。 */
export type MetricDifference = Omit<EditMetric, "value"> & {
  base: number | null;
  after: number | null;
  delta: number | null;
};

/** 元との差。 */
export interface EditDifference {
  metrics: MetricDifference[];
  /** 起点に近い順。元と編集後で変えた区間を対応づけられなければ（`pairedStretches`）null。 */
  stretches: ChangedStretch[] | null;
}

/** 指標ごとの元・編集後と差。編集後がまだ無ければ（評価する前）元の値だけを持つ。 */
export function metricDifferences(origin: RouteCandidate, edited: RouteCandidate | null): MetricDifference[] {
  return EDIT_METRICS.map(({ value, ...metric }) => {
    const base = value(origin);
    const after = edited === null ? null : value(edited);
    return { ...metric, base, after, delta: base === null || after === null ? null : after - base };
  });
}

/** 指標の値の表記（例: `12.3km`・`38分`・`42`）。 */
export function formatMetric(metric: Pick<MetricDifference, "digits" | "unit">, value: number): string {
  return `${value.toFixed(metric.digits)}${metric.unit}`;
}

export function editDifference(origin: RouteCandidate, edited: RouteCandidate): EditDifference {
  const pairs = pairedStretches(origin.edge_ids, edited.edge_ids);
  const originKm = routeEdgeKms(origin);
  const editedKm = routeEdgeKms(edited);
  const stretches =
    pairs === null
      ? null
      : pairs.map((pair) => {
          const startKm = originKm[pair.displayed.start];
          const endKm = originKm[pair.displayed.end];
          const editedStartKm = editedKm[pair.target.start];
          const editedEndKm = editedKm[pair.target.end];
          return { startKm, endKm, lengthDiffKm: editedEndKm - editedStartKm - (endKm - startKm) };
        });
  return { metrics: metricDifferences(origin, edited), stretches };
}

/** 差の色の向き（増えたら`data-worse`・減ったら`data-better`）。表示する桁で丸めた差で決める——生の差で判断すると、
 * 画面には「±0」と出ているのに色だけ増減を主張する。 */
export function deltaTone({ delta, digits }: Pick<MetricDifference, "delta" | "digits">) {
  const shown = delta === null ? 0 : roundToDigits(delta, digits);
  return { "data-worse": shown > 0, "data-better": shown < 0 };
}

/** 差の色（良くなればアクセント、悪くなれば合成の色）。 */
export function deltaToneClass(attrs: ReturnType<typeof deltaTone>): string {
  return attrs["data-better"] ? tone.accent : attrs["data-worse"] ? tone.splice : "";
}

/** 差の表記（例: `+0.4`・`−2`・`±0`）。 */
export function formatDelta(value: number, digits: number): string {
  const rounded = roundToDigits(value, digits);
  if (rounded === 0) return "±0";
  return `${signMark(rounded)}${Math.abs(rounded).toFixed(digits)}`;
}

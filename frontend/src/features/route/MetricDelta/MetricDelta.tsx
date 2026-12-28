import type { MetricDifference } from "@/features/route/routeEditDiff";
import { cn } from "@/lib/cn";
import { signMark } from "@/lib/numberFormat";

/** 指標1つの、元のルートとの差（例: `+0.4km`・`−2分`・`±0分`）。良くなったか悪くなったかを色で示す。 */
export function MetricDelta({ metric: { delta, digits, unit } }: { metric: MetricDifference }) {
  return (
    <span className={cn("font-bold", delta < 0 && "text-accent-text", delta > 0 && "text-worse")}>
      {delta === 0 ? "±0" : `${signMark(delta)}${Math.abs(delta).toFixed(digits)}`}
      {unit}
    </span>
  );
}

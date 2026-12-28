import { deltaTone, formatDelta, type MetricDifference } from "@/features/route/routeEditDiff";
import { cn } from "@/lib/cn";

/** 指標1つの、元のルートとの差。良くなったか悪くなったかを色で示す。 */
export function MetricDelta({ metric }: { metric: MetricDifference }) {
  const tone = deltaTone(metric);
  return (
    <span
      className={cn("font-bold", tone["data-better"] && "text-accent-text", tone["data-worse"] && "text-worse")}
      {...tone}
    >
      {formatDelta(metric.delta, metric.digits)}
      {metric.unit}
    </span>
  );
}

"use client";

import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/Badge/Badge";
import type { CandidateNews } from "@/features/route/useRouteResults";
import { MetricDelta } from "@/features/route/MetricDelta/MetricDelta";
import { metricDifferences, type MetricDifference, type RouteFigures } from "@/features/route/routeEditDiff";
import { formatDurationShort } from "@/lib/duration";
import { DISTANCE_SHOWN, formatMetric } from "@/lib/numberFormat";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import type { RouteCandidate } from "@/types/route";

/** カードの上の縁に載せる言葉の札（おすすめ・最速）。どれに付けるかはbackendが決める。 */
export function CandidateTags({ route }: { route: Pick<RouteCandidate, "is_lightest" | "is_fastest"> }) {
  const t = useTranslations("route.outcome.tag");
  return (
    <>
      {route.is_lightest && <Badge variant="recommended">{t("recommended")}</Badge>}{" "}
      {route.is_fastest && <Badge className="rounded-full px-1.5">{t("fastest")}</Badge>}
    </>
  );
}

/** 直前の「＋ 追加」で起きたことの札（新しく足された・軽いルートに替わった）。何も起きていなければ出さない。 */
export function CandidateNewsTag({ news }: { news: CandidateNews | undefined }) {
  const t = useTranslations("route.outcome.news");
  if (news === undefined) return null;
  return <Badge variant={news}>{t(news)}</Badge>;
}

const SUB_ROW = "text-caption font-normal text-muted";

/** カードの見比べる値。1行目に所要時間、2行目に距離を置く。 */
export function CandidateCardFigures({ route }: { route: RouteCandidate }) {
  return (
    <>
      <span>{formatDurationShort(route.estimated_duration_seconds)}</span>{" "}
      <span className={SUB_ROW}>{formatMetric(DISTANCE_SHOWN, route.distance_km)}</span>
    </>
  );
}

/**
 * 今のルートと見比べる候補の値。1行目に所要時間、2行目に距離と負荷を置く。見比べる元`from`があれば差だけを、無ければ値`figures`を
 * 書く（値と差を並べるとカードが横に伸び、見比べる枚数が減る）。
 */
export function CandidateChangeFigures({ figures, from }: { figures: RouteFigures; from: RouteFigures | null }) {
  const t = useTranslations("route.figures");
  const { distance, duration, burden } = metricDifferences(from ?? figures, figures);
  const written = (metric: MetricDifference) =>
    from === null ? formatMetric(metric, metric.base) : <MetricDelta metric={metric} />;
  return (
    <>
      <span>{written(duration)}</span>{" "}
      <span className={SUB_ROW}>
        {written(distance)}{" "}
        <span className="ml-0.5">
          {t("burden")}
          {written(burden)}
        </span>
      </span>
    </>
  );
}

/** 1kmあたりの負荷の段の色。負荷を1つも数えない候補・区間は、軽いのではなく値が無いので、色を持たない。 */
export function burdenColor(
  { axis_seconds }: Pick<RouteCandidate["penalty"], "axis_seconds">,
  secondsPerKm: number,
): string | undefined {
  if (Object.keys(axis_seconds).length === 0) return undefined;
  return routeGenerateConfig.route_burden_bands.reduce((found, band) => (secondsPerKm >= band.from ? band : found))
    .color;
}

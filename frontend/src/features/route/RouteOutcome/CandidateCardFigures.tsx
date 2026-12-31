"use client";

import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/Badge/Badge";
import {
  DistanceRouteIcon,
  FastestRouteIcon,
  LeastBurdenRouteIcon,
  LightestRouteIcon,
  WarningTriangleIcon,
} from "@/components/ui/icons/lucideIcons";
import type { CandidateSort } from "@/features/route/routeTabLabel";
import type { CandidateNews } from "@/features/route/useRouteResults";
import { MetricDelta } from "@/features/route/MetricDelta/MetricDelta";
import { metricDifferences, type MetricDifference, type RouteFigures } from "@/features/route/routeEditDiff";
import { DISTANCE_SHOWN, formatMetric } from "@/lib/numberFormat";
import { cn } from "@/lib/cn";
import { formatDurationShort } from "@/lib/duration";
import { formatPenalty } from "@/lib/routePenalty";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import type { RouteCandidate } from "@/types/route";

/** カードの上の縁の印と、その印を付けるbackendの欄。並びは印を載せる順。 */
const MARK_FIELDS = {
  lightest: "is_lightest",
  fastest: "is_fastest",
  burden: "is_least_burden",
  nearest: "is_closest",
  shortest: "is_shortest",
} as const satisfies Record<string, keyof RouteCandidate>;
type CandidateMark = keyof typeof MARK_FIELDS;
const CANDIDATE_MARKS = Object.keys(MARK_FIELDS) as CandidateMark[];

/** 距離の並べ方の名前を、周回（頼んだ距離に近い）か、それ以外（短い）かで引き分ける。 */
export function distanceWord(distanceGoalKm: number | null): "nearest" | "shortest" {
  return distanceGoalKm === null ? "shortest" : "nearest";
}

/** 候補に付いた印。どれが一番かはbackendが決める（重すぎるルートを比べる相手に入れるかが、印ごとに違う）。 */
function marksOf(route: RouteCandidate): CandidateMark[] {
  return CANDIDATE_MARKS.filter((mark) => route[MARK_FIELDS[mark]]);
}

const MARK_ICONS = {
  lightest: LightestRouteIcon,
  fastest: FastestRouteIcon,
  burden: LeastBurdenRouteIcon,
  nearest: DistanceRouteIcon,
  shortest: DistanceRouteIcon,
} as const;

/** 印の丸。一番軽いルートは塗った丸、ほかは白地の丸に色の付いた図標。 */
function MarkDisc({ mark }: { mark: CandidateMark }) {
  const Icon = MARK_ICONS[mark];
  return (
    <span
      className={cn(
        "inline-flex size-4 flex-none items-center justify-center rounded-full border",
        mark === "lightest" ? "border-mark-lightest bg-mark-lightest text-white" : "border-neutral bg-surface",
        mark === "fastest" && "text-mark-fastest",
        mark === "burden" && "text-mark-burden",
        (mark === "nearest" || mark === "shortest") && "text-mark-distance",
      )}
    >
      <Icon size={10} />
    </span>
  );
}

/** カードの上の縁に載せる印の並び。意味は読み上げの名前と指を置いたときの吹き出しに持つ（形と色だけで伝えない）。 */
export function CandidateMarks({ route }: { route: RouteCandidate }) {
  const t = useTranslations("route.outcome.mark");
  return marksOf(route).map((mark) => {
    const meaning = t(`meaning.${mark}`);
    return (
      <span key={mark} role="img" aria-label={meaning} title={meaning} className="inline-flex">
        <MarkDisc mark={mark} />
      </span>
    );
  });
}

/** 直前の「＋ 追加」で起きたことの札（新しく足された・軽いルートに替わった）。何も起きていなければ出さない。 */
export function CandidateNewsTag({ news }: { news: CandidateNews | undefined }) {
  const t = useTranslations("route.outcome.news");
  if (news === undefined) return null;
  return <Badge variant={news}>{t(news)}</Badge>;
}

/** `routes`に付いた印の凡例（並べ方のボタンの行の右）。印ごとに短い語を添え、2つずつ2段に並べる（スマホの幅でも並べ方のボタンと同じ行に収める）。 */
export function CandidateMarkLegend({ routes }: { routes: readonly RouteCandidate[] }) {
  const t = useTranslations("route.outcome.mark");
  return (
    <span className="text-caption grid grid-cols-[auto_auto] gap-x-1.5 whitespace-nowrap text-muted">
      {CANDIDATE_MARKS.filter((mark) => routes.some((route) => route[MARK_FIELDS[mark]])).map((mark) => (
        <span key={mark} className="inline-flex items-center gap-0.5">
          <MarkDisc mark={mark} />
          {t(`legend.${mark}`)}
        </span>
      ))}
    </span>
  );
}

/** カードの1つの値。今の並べ方の値は青の太字で強める（`data-state="sorted"`）。 */
function CardValue({ text, sorted }: { text: string; sorted: boolean }) {
  return (
    <span data-state={sorted ? "sorted" : undefined} className={cn(sorted && "font-bold text-accent-text")}>
      {text}
    </span>
  );
}

/**
 * カードの見比べる値。2列の格子の項目として、1行目に所要時間と距離（どの並べ方でも出す）、2行目に、おすすめ順の間はおすすめの順を
 * 決めた値（1kmあたりか合計。`perKm`は生成した候補を1kmあたりで並べたか）、ほかは負荷を置く。今の並べ方の値を強める。
 * `sort`が null（比べる相手が無い）なら、負荷を強めずに置く。
 */
export function CandidateCardFigures({
  route,
  sort,
  perKm,
}: {
  route: RouteCandidate;
  sort: CandidateSort | null;
  perKm: boolean;
}) {
  const t = useTranslations("route");
  const duration = route.estimated_duration_seconds;
  const orderFigure = () => {
    const { per_km, seconds: ordered } = route.order;
    // 編集で作ったルートの`order`は合計なので、生成した候補が1kmあたりなら単位をそろえる。
    const seconds = perKm && !per_km ? route.cost_seconds / route.distance_km : ordered;
    if (!perKm) return t("outcome.sort.figure.total", { value: formatDurationShort(seconds) });
    return formatMetric({ digits: 1, unit: t("outcome.sort.figure.unit") }, seconds / 60);
  };
  // 避ける側の段で通した道は、倍率が秒を足した行（好む段の行は0以下）。
  const avoidedKm = route.segments
    .flatMap((segment) => segment.avoidance_stretches)
    .filter((stretch) => stretch.seconds > 0)
    .reduce((sum, stretch) => sum + stretch.distance_km, 0);
  const avoided = formatMetric(DISTANCE_SHOWN, avoidedKm);
  const avoidedName = t("outcome.avoidedRoad", { km: avoided });
  return (
    <>
      <CardValue text={formatDurationShort(duration)} sorted={sort === "duration"} />{" "}
      <span className="text-caption font-normal text-muted">
        <CardValue text={formatMetric(DISTANCE_SHOWN, route.distance_km)} sorted={sort === "distance"} />
      </span>{" "}
      <span className="text-caption col-span-2 font-normal text-muted">
        {sort === "recommended" ? (
          <CardValue text={orderFigure()} sorted />
        ) : (
          t.rich("outcome.burden", {
            amount: () => <CardValue text={formatPenalty(route.penalty.burden_seconds)} sorted={sort === "burden"} />,
          })
        )}
        {/* 避けるにした道を通す候補だけに出す（値だけを見て選ぶと、走り出してから避けたい道に入って気づく）。
            表示の桁で0kmに丸まる長さ（交差点で渡るだけ等）は、通すと言わない。 */}
        {avoided !== formatMetric(DISTANCE_SHOWN, 0) && (
          <>
            {" "}
            <span
              role="img"
              aria-label={avoidedName}
              title={avoidedName}
              className="ml-1 inline-flex items-baseline gap-0.5 text-warning-strong"
            >
              <WarningTriangleIcon size={10} aria-hidden />
              {avoided}
            </span>
          </>
        )}
      </span>
    </>
  );
}

/**
 * 今のルートと見比べる候補の値。1行目に所要時間と距離、2行目に負荷を置く。見比べる元`from`があれば差だけを、無ければ値`figures`を
 * 書く（値と差を並べるとカードが横に伸び、見比べる枚数が減る）。
 */
export function CandidateChangeFigures({ figures, from }: { figures: RouteFigures; from: RouteFigures | null }) {
  const t = useTranslations("route.figures");
  const { distance, duration, burden } = metricDifferences(from ?? figures, figures);
  const written = (metric: MetricDifference) =>
    from === null ? formatMetric(metric, metric.base) : <MetricDelta metric={metric} />;
  return (
    <>
      <span>{written(duration)}</span> <span className="text-caption font-normal text-muted">{written(distance)}</span>{" "}
      <span className="text-caption col-span-2 font-normal text-muted">
        {t("burden")}
        {written(burden)}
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

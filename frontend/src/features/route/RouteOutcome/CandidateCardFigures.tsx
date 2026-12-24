"use client";

import { useTranslations } from "next-intl";

import {
  DistanceRouteIcon,
  FastestRouteIcon,
  LightestRouteIcon,
  RecommendedRouteIcon,
} from "@/components/ui/icons/lucideIcons";
import { candidateMeasure, type CandidateSort } from "@/features/route/routeTabLabel";
import { DISTANCE_SHOWN, formatMetric } from "@/features/route/routeFigures";
import { cn } from "@/lib/cn";
import { formatDurationShort } from "@/lib/duration";
import { formatPenalty } from "@/lib/routePenalty";
import type { RouteCandidate } from "@/types/route";

/** カードの上の縁の印。並びは印を載せる順。 */
const CANDIDATE_MARKS = ["recommended", "fastest", "lightest", "distance"] as const;
export type CandidateMark = (typeof CANDIDATE_MARKS)[number];

/** 距離の印と並べ方の名前を、周回（頼んだ距離に近い）か、それ以外（短い）かで引き分ける。 */
export function distanceWord(distanceGoalKm: number | null): "nearest" | "shortest" {
  return distanceGoalKm === null ? "shortest" : "nearest";
}

/**
 * 生成した候補ごとの印。おすすめはbackendが返した並びの先頭、最速はbackendの最速の印。負荷・距離は、カードに出す文字で比べて
 * いちばん良い候補で、丸めて同じに見える候補は全部に付ける（片方だけに付けると、同じ数字の扱いが違って見える）。どの印も、
 * 生成した候補が1本だけなら比べる相手が無いので付けない。
 */
export function candidateMarks(
  generated: readonly RouteCandidate[],
  distanceGoalKm: number | null,
): ReadonlyMap<string, readonly CandidateMark[]> {
  // 比べる値と、丸めて同じに見えるかを見る文字（負荷はカードに出す文字、距離は出した 0.1km 単位で測った差）。
  const shown = (route: RouteCandidate, measure: "burden" | "distance") => {
    if (measure === "burden") {
      const seconds = route.penalty.burden_seconds;
      return { value: seconds, text: formatPenalty(seconds) };
    }
    const km = Number(route.distance_km.toFixed(DISTANCE_SHOWN.digits));
    const value = candidateMeasure("distance", { ...route, distance_km: km }, distanceGoalKm) ?? Infinity;
    return { value, text: value.toFixed(DISTANCE_SHOWN.digits) };
  };
  const bestOf = (measure: "burden" | "distance"): ReadonlySet<string> => {
    if (generated.length < 2) return new Set();
    const values = generated.map((route) => ({ id: route.id, ...shown(route, measure) }));
    const least = values.reduce((a, b) => (b.value < a.value ? b : a));
    return new Set(values.filter((entry) => entry.text === least.text).map((entry) => entry.id));
  };
  const compared = generated.length > 1;
  const lightest = bestOf("burden");
  const distance = bestOf("distance");
  const has: Record<CandidateMark, (route: RouteCandidate, index: number) => boolean> = {
    recommended: (_, index) => compared && index === 0,
    fastest: (route) => compared && route.is_fastest,
    lightest: (route) => lightest.has(route.id),
    distance: (route) => distance.has(route.id),
  };
  return new Map(
    generated.map((route, index) => [route.id, CANDIDATE_MARKS.filter((mark) => has[mark](route, index))]),
  );
}

const MARK_ICONS = {
  recommended: RecommendedRouteIcon,
  fastest: FastestRouteIcon,
  lightest: LightestRouteIcon,
  distance: DistanceRouteIcon,
} as const;

/** 印の丸。おすすめは塗った丸、ほかは白地の丸に色の付いた図標。 */
function MarkDisc({ mark }: { mark: CandidateMark }) {
  const Icon = MARK_ICONS[mark];
  return (
    <span
      className={cn(
        "inline-flex size-4 flex-none items-center justify-center rounded-full border",
        mark === "recommended" ? "border-mark-recommended bg-mark-recommended text-white" : "border-neutral bg-surface",
        mark === "fastest" && "text-mark-fastest",
        mark === "lightest" && "text-mark-lightest",
        mark === "distance" && "text-mark-distance",
      )}
    >
      <Icon size={10} />
    </span>
  );
}

/** カードの上の縁に載せる印の並び。意味は読み上げの名前と指を置いたときの吹き出しに持つ（形と色だけで伝えない）。 */
export function CandidateMarks({
  marks,
  distanceGoalKm,
}: {
  marks: readonly CandidateMark[];
  distanceGoalKm: number | null;
}) {
  const t = useTranslations("route.outcome.mark");
  return marks.map((mark) => {
    const meaning = t(`meaning.${mark === "distance" ? distanceWord(distanceGoalKm) : mark}`);
    return (
      <span key={mark} role="img" aria-label={meaning} title={meaning} className="inline-flex">
        <MarkDisc mark={mark} />
      </span>
    );
  });
}

/** 印の凡例（並べ方のボタンの行の右）。印ごとに短い語を添え、2つずつ2段に並べる（スマホの幅でも並べ方のボタンと同じ行に収める）。 */
export function CandidateMarkLegend({ distanceGoalKm }: { distanceGoalKm: number | null }) {
  const t = useTranslations("route.outcome.mark");
  return (
    <span className="text-caption grid grid-cols-[auto_auto] gap-x-1.5 whitespace-nowrap text-muted">
      {CANDIDATE_MARKS.map((mark) => (
        <span key={mark} className="inline-flex items-center gap-0.5">
          <MarkDisc mark={mark} />
          {t(`legend.${mark === "distance" ? distanceWord(distanceGoalKm) : mark}`)}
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
 * カードの見比べる値。2列の格子の項目として、1行目の右の列に所要時間（どの並べ方でも出す）、2行目に、距離で並べている間は距離、
 * おすすめ順の間はおすすめの順を決めた費用（`perKm`なら1kmあたり、でなければ合計）、ほかは負荷を置く。今の並べ方の値を強める。
 * `sort`が null（並べ替えない組み合わせたルートと、比べる相手の無い1本）なら、負荷を強めずに置く。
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
  // 所要時間の無い候補は、費用に時間が入らず比べられないので値を出さない。
  const orderFigure = () => {
    if (duration === null || route.distance_km <= 0) return "—";
    if (!perKm) return t("outcome.sort.figure.total", { value: formatDurationShort(route.cost_seconds) });
    return formatMetric(
      { digits: 1, unit: t("outcome.sort.figure.unit") },
      route.cost_seconds / route.distance_km / 60,
    );
  };
  return (
    <>
      <span className="justify-self-end">
        <CardValue text={duration === null ? "—" : formatDurationShort(duration)} sorted={sort === "duration"} />
      </span>{" "}
      <span className="text-caption col-span-2 font-normal text-muted">
        {sort === "distance" ? (
          <CardValue text={formatMetric(DISTANCE_SHOWN, route.distance_km)} sorted />
        ) : sort === "recommended" ? (
          <CardValue text={orderFigure()} sorted />
        ) : (
          t.rich("outcome.burden", {
            amount: () => <CardValue text={formatPenalty(route.penalty.burden_seconds)} sorted={sort === "burden"} />,
          })
        )}
      </span>
    </>
  );
}

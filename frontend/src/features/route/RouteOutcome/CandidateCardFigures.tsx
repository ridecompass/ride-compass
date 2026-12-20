"use client";

import { useTranslations } from "next-intl";

import { textVariants } from "@/components/ui/Text/Text";
import {
  avoidedRoadKm,
  DISTANCE_SHOWN,
  formatMetric,
  ROUTE_FIGURES,
  type RouteFigure,
} from "@/features/route/routeFigures";
import { cn } from "@/lib/cn";
import { formatDurationShort } from "@/lib/duration";
import { formatPenalty } from "@/lib/routePenalty";
import type { RouteCandidate } from "@/types/route";

/** カードの列ごとの値の表記。 */
const cardText: Record<RouteFigure, (value: number) => string> = {
  duration: formatDurationShort,
  distance: (km) => formatMetric(DISTANCE_SHOWN, km),
  burden: formatPenalty,
};
type BestCardValues = Record<RouteFigure, ReadonlySet<string>>;

function cardFigure(column: RouteFigure, route: RouteCandidate): { value: number; text: string } | null {
  const value = ROUTE_FIGURES[column](route);
  return value === null ? null : { value, text: cardText[column](value) };
}

/** 列ごとに、いちばん良い（小さい）値を出す候補。比べるのは出した文字で、丸めて同じに見える値は全部を良いとする（片方だけ強めると、
 * 同じ数字の強さが違って見える）。値を出した候補が1件なら比べる相手が無いので、その列は強めない。 */
export function bestCardValues(routes: readonly RouteCandidate[]): BestCardValues {
  const best = (column: RouteFigure): ReadonlySet<string> => {
    const shown = routes.flatMap((route) => {
      const figure = cardFigure(column, route);
      return figure === null ? [] : [{ id: route.id, ...figure }];
    });
    if (shown.length < 2) return new Set();
    const least = shown.reduce((a, b) => (b.value < a.value ? b : a));
    return new Set(shown.filter((entry) => entry.text === least.text).map((entry) => entry.id));
  };
  return { duration: best("duration"), distance: best("distance"), burden: best("burden") };
}

/** カードの1つの値。その列でいちばん良い値は、薄い緑の下地と太字で強め（`data-state="best"`）、読み上げにも添える（色だけで伝えない）。 */
function CardValue({ text, best }: { text: string; best: boolean }) {
  const t = useTranslations("route.outcome");
  return (
    <span
      data-state={best ? "best" : undefined}
      className={cn(best && "-ml-1 rounded-xs bg-best-soft px-1 font-bold text-foreground")}
    >
      {text}
      {best && <span className="sr-only">{t("best")}</span>}
    </span>
  );
}

/** カードの見比べる値。2列の格子の項目として、所要時間を右の列へ寄せ、距離・負荷を2列にまたがせる。`best`は`bestCardValues`が一覧の候補から出したもの。 */
export function CandidateCardFigures({ route, best }: { route: RouteCandidate; best: BestCardValues }) {
  const t = useTranslations("route");
  const tCommon = useTranslations("common");
  const textOf = (column: RouteFigure) => cardFigure(column, route)?.text ?? "—";
  const avoided = formatMetric(DISTANCE_SHOWN, avoidedRoadKm(route));
  const passesAvoided = avoided !== formatMetric(DISTANCE_SHOWN, 0);
  return (
    <>
      <span className="justify-self-end">
        <CardValue text={textOf("duration")} best={best.duration.has(route.id)} />
      </span>{" "}
      <span className="text-caption col-span-2 font-normal text-muted">
        <CardValue text={textOf("distance")} best={best.distance.has(route.id)} />
        {tCommon("listSeparator")}
        {t.rich("outcome.burden", {
          amount: () => <CardValue text={textOf("burden")} best={best.burden.has(route.id)} />,
        })}
      </span>
      {/* 避けるにした道を通す候補だけに出す（値だけを見て選ぶと、走り出してから避けたい道に入って気づく）。 */}
      {passesAvoided && (
        <span className={cn(textVariants({ variant: "warning" }), "text-caption col-span-2 font-normal")}>
          {t("outcome.avoidedRoad", { km: avoided })}
        </span>
      )}
    </>
  );
}

"use client";

import { useTranslations } from "next-intl";

import { cn } from "@/lib/cn";
import { formatDurationShort } from "@/lib/duration";
import { formatPenalty } from "@/lib/routePenalty";
import type { RouteCandidate } from "@/types/route";

interface CardFigure {
  value: number;
  text: string;
}

/** カードで見比べる列ごとの値と、その出し方（所要時間の無い候補は値を持たない）。どの列もいちばん小さい値が良い。 */
const cardValue = {
  duration: (route: RouteCandidate): CardFigure | null =>
    route.estimated_duration_seconds === null
      ? null
      : { value: route.estimated_duration_seconds, text: formatDurationShort(route.estimated_duration_seconds) },
  distance: (route: RouteCandidate): CardFigure => ({
    value: route.distance_km,
    text: `${route.distance_km.toFixed(1)}km`,
  }),
  burden: (route: RouteCandidate): CardFigure => ({
    value: route.penalty.total_seconds,
    text: formatPenalty(route.penalty.total_seconds),
  }),
};
type CardColumn = keyof typeof cardValue;
type BestCardValues = Record<CardColumn, ReadonlySet<string>>;

/** 列ごとに、いちばん良い値を出す候補。比べるのは出した文字で、丸めて同じに見える値は全部を良いとする（片方だけ強めると、
 * 同じ数字の強さが違って見える）。候補が1件なら比べる相手が無いので、どれも強めない。 */
export function bestCardValues(routes: readonly RouteCandidate[]): BestCardValues {
  const best = (column: CardColumn): ReadonlySet<string> => {
    const shown = routes.flatMap((route) => {
      const figure = cardValue[column](route);
      return figure === null ? [] : [{ id: route.id, ...figure }];
    });
    if (routes.length < 2 || shown.length === 0) return new Set();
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

/** カードの名前の下の、見比べる値の列（所要時間・距離・負荷）。`best`は`bestCardValues`が一覧の候補から出したもの。 */
export function CandidateCardFigures({ route, best }: { route: RouteCandidate; best: BestCardValues }) {
  const t = useTranslations("route");
  const tCommon = useTranslations("common");
  return (
    <>
      <CardValue text={cardValue.duration(route)?.text ?? "—"} best={best.duration.has(route.id)} />{" "}
      <span className="text-caption font-normal text-muted">
        <CardValue text={cardValue.distance(route).text} best={best.distance.has(route.id)} />
        {tCommon("listSeparator")}
        {t.rich("outcome.burden", {
          amount: () => <CardValue text={cardValue.burden(route).text} best={best.burden.has(route.id)} />,
        })}
      </span>
    </>
  );
}

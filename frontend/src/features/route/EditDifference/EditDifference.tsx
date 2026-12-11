"use client";

import { useTranslations } from "next-intl";
import { Fragment, useMemo } from "react";

import { List } from "@/components/ui/List/List";
import { Button } from "@/components/ui/Button/Button";
import { cardVariants } from "@/components/ui/Card/Card";
import { ShowOriginIcon } from "@/components/ui/icons/lucideIcons";
import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import { textVariants } from "@/components/ui/Text/Text";
import { DISTANCE_SHOWN, formatMetric } from "@/features/route/routeFigures";
import { deltaTone, deltaToneClass, editDifference, formatDelta } from "@/features/route/routeEditDiff";
import { cn } from "@/lib/cn";
import type { RouteCandidate } from "@/types/route";

interface EditDifferenceProps {
  /** 元にしたルートの一覧での名前（例: `2`・`組み合わせ1`・`最速`）。 */
  originName: string;
  origin: RouteCandidate;
  edited: RouteCandidate;
  /** 元のルートへ切り替える。 */
  onShowOrigin: () => void;
}

/**
 * 編集で作ったルートの中身の先頭に出す「元のルートとの違い」: 元の名前と距離・変えた区間の数（対応づけられなければそう言う）、
 * ルートの候補と同じ指標の差、変えた区間（元の何km〜何km）ごとの長さの差。差の色は、減ったら楽になった側の色。
 */
export default function EditDifference({ originName, origin, edited, onShowOrigin }: EditDifferenceProps) {
  const t = useTranslations("route.editDiff");
  const tFigures = useTranslations("route.figures");
  // 2本の累積距離（数千点）とEdge id列の差を求めるので、ルートが変わったときだけ作り直す（グラフをなぞる間も描き直される）。
  const difference = useMemo(() => editDifference(origin, edited), [origin, edited]);

  return (
    <section
      className={cn(cardVariants({ variant: "muted" }), "text-body flex flex-col gap-1")}
      aria-label={t("title")}
    >
      <SplitRow
        start={<h3 className={cn(textVariants({ variant: "heading" }), "whitespace-nowrap")}>{t("title")}</h3>}
        end={
          <Button onClick={onShowOrigin} usage={t("showOriginUsage")}>
            <ShowOriginIcon />
            {t("showOrigin")}
          </Button>
        }
      />
      <p className={cn(textVariants({ variant: "hint" }), "m-0")}>
        {/* 狭い幅では「から」の前で折り返す（数と単位の間で切れると読めない）。 */}
        <span className="whitespace-nowrap">
          {t("origin", { name: originName, distance: formatMetric(DISTANCE_SHOWN, origin.distance_km) })}
        </span>{" "}
        <span className="whitespace-nowrap" data-state={difference.stretches === null ? "unmatched" : "matched"}>
          {/* 対応づけられないときに数を出すと、変えたのに「0区間」と読める。 */}
          {difference.stretches === null
            ? t("unknownStretches")
            : t("changedStretches", { count: String(difference.stretches.length) })}
        </span>
      </p>
      <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-0.5">
        {difference.metrics.map((metric) => {
          const deltaAttrs = deltaTone(metric);
          return (
            <Fragment key={metric.figure}>
              <dt className={textVariants({ variant: "note" })}>{tFigures(metric.figure)}</dt>
              <dd className={cn("m-0 text-right tabular-nums font-bold", deltaToneClass(deltaAttrs))} {...deltaAttrs}>
                {metric.delta === null ? "—" : `${formatDelta(metric.delta, metric.digits)}${metric.unit}`}
              </dd>
            </Fragment>
          );
        })}
      </dl>
      {difference.stretches !== null && difference.stretches.length > 0 && (
        <List textRows className={textVariants({ variant: "hint" })}>
          {difference.stretches.map((stretch) => (
            <li className="flex justify-between gap-2 whitespace-nowrap tabular-nums" key={stretch.startKm}>
              <span>{t("stretchRange", { start: stretch.startKm.toFixed(1), end: stretch.endKm.toFixed(1) })}</span>
              <span>{formatDelta(stretch.lengthDiffKm, 1)}km</span>
            </li>
          ))}
        </List>
      )}
    </section>
  );
}

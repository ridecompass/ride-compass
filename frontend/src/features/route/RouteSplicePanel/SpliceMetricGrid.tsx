"use client";

import { useTranslations } from "next-intl";
import { Fragment } from "react";

import {
  deltaTone,
  deltaToneClass,
  formatDelta,
  formatMetric,
  metricDifferences,
} from "@/features/route/routeEditDiff";
import { textVariants, tone, typeRole, weight } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";
import type { RouteCandidate } from "@/types/route";

/** 区間の乗り換えの編集面の指標（ルート結果と同じ項目）。2列×2行で、1セルに「元→編集後 差」を収め、元→編集後の位置を縦に揃える。 */
export default function SpliceMetricGrid({
  displayed,
  preview,
}: {
  /** 編集の元。 */
  displayed: RouteCandidate;
  /** 評価した、いまの組み合わせ。まだ見ていなければnull。 */
  preview: RouteCandidate | null;
}) {
  const t = useTranslations("route.figures");
  const metrics = metricDifferences(displayed, preview);
  const halves = [metrics.slice(0, 2), metrics.slice(2)];
  return (
    <div className={cn(typeRole.body, "grid grid-cols-2 gap-x-3 gap-y-0.5")}>
      {halves.map((half, index) => (
        // 5つの要素をこのgridの直接の子にする（行のラッパを挟むと列が行ごとに独立し、
        // 「所要」と「28分」のように縦位置が揃わない）。
        <dl
          className="m-0 grid grid-cols-[max-content_minmax(0,max-content)_max-content_minmax(0,max-content)_max-content] items-baseline gap-x-1 gap-y-0.5"
          key={index}
        >
          {half.map((metric) => {
            const deltaAttrs = deltaTone(metric);
            return (
              <Fragment key={metric.figure}>
                <dt className={textVariants({ variant: "note" })}>{t(metric.figure)}</dt>
                <dd className={cn("m-0 text-right", tone.muted)}>
                  {metric.base === null ? "—" : formatMetric(metric, metric.base)}
                </dd>
                {/* 評価前は矢印も出さない（行き先が無いのに→だけ残ると読み手が待たされる）。 */}
                <dd className={cn(textVariants({ variant: "note" }), "m-0")} aria-hidden="true">
                  {metric.after !== null ? "→" : ""}
                </dd>
                <dd className={cn("m-0", weight.bold, deltaToneClass(deltaAttrs))} {...deltaAttrs}>
                  {metric.after !== null ? formatMetric(metric, metric.after) : ""}
                </dd>
                <dd className={cn(typeRole.caption, "m-0", deltaToneClass(deltaAttrs))} {...deltaAttrs}>
                  {metric.delta !== null ? formatDelta(metric.delta, metric.digits) : ""}
                </dd>
              </Fragment>
            );
          })}
        </dl>
      ))}
    </div>
  );
}

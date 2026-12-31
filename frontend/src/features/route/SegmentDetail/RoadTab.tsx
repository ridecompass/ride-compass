"use client";

import { useTranslations } from "next-intl";
import { Dot } from "@/components/ui/Dot/Dot";
import { roadLayerIcon } from "@/components/ui/icons/mapLayerIcons";
import { ShortLabel } from "@/components/ui/ShortLabel/ShortLabel";
import { useClientConfig } from "@/hooks/useClientConfig";
import { cn } from "@/lib/cn";
import type { SegmentRoadRow } from "./segmentSummary";

/** 道の事実の行（「路面 アスファルト」の項目と値）。 */
export interface RoadFactLine {
  readonly label: string;
  readonly value: string;
}

export function RoadTab({
  rows,
  rest,
  facts,
}: {
  rows: readonly SegmentRoadRow[];
  /** 上限で切って並べなかった道の数。 */
  rest: number;
  facts: readonly RoadFactLine[];
}) {
  const t = useTranslations("route.segment");
  const { map_layers: roadLayers, avoidance } = useClientConfig().roadClasses;
  return (
    <div className="flex flex-col gap-1">
      {rows.length === 0 ? (
        <p className="text-muted">{t("roadUnknown")}</p>
      ) : (
        <div className="flex flex-col gap-0.5">
          <ul className="flex flex-col gap-0.5">
            {rows.map((row, index) => {
              const level = avoidance.levels.find((candidate) => candidate.key === row.level);
              const layer = roadLayers.find((candidate) => candidate.id === row.layer);
              // 層のまとまりの頭にだけ層の絵を置き、まとまりの間を少し空ける（道路の種類と路面のような違う話を、同じ並びに見せない）。
              const head = index === 0 || rows[index - 1].layer !== row.layer;
              const Icon = layer && head ? roadLayerIcon(layer.icon) : null;
              return (
                <li
                  key={row.key}
                  className={cn(
                    "grid grid-cols-[1rem_minmax(0,1fr)_3rem] items-center gap-1.5",
                    head && index > 0 && "mt-1",
                  )}
                >
                  <span aria-hidden="true" className="inline-flex text-muted">
                    {Icon && <Icon size={14} />}
                  </span>
                  <span className="flex min-w-0 items-center gap-1">
                    {level?.color && <Dot tone="none" style={{ backgroundColor: level.color }} />}
                    <ShortLabel className="truncate" label={row.label} short={row.shortLabel} />
                    {level && <span className="sr-only">{t("roadLevel", { level: level.name })}</span>}
                  </span>
                  {row.share !== null && (
                    <span
                      role="img"
                      aria-label={t("roadShare", { percent: Math.round(row.share * 100) })}
                      className="h-1.5 overflow-hidden rounded-sm bg-surface-hover"
                    >
                      <span
                        className="block h-full"
                        style={{ width: `${row.share * 100}%`, backgroundColor: row.color }}
                      />
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          {rest > 0 && <p className="text-muted">{t("rowsRest", { count: rest })}</p>}
        </div>
      )}
      {facts.length > 0 && (
        <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5">
          {facts.map((fact) => (
            <div key={fact.label} className="contents">
              <dt className="text-muted">{fact.label}</dt>
              <dd className="m-0 truncate">{fact.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

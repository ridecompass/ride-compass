"use client";

import { useTranslations } from "next-intl";
import { Dot } from "@/components/ui/Dot/Dot";
import { AxisMark } from "@/components/ui/icons/axisIconPalette";
import { textVariants } from "@/components/ui/Text/Text";
import { lensLevel } from "@/features/route/RouteProfile/burdenProfile";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { cn } from "@/lib/cn";
import { costLensColorOf, LENS_SECONDS_UNIT } from "@/lib/mapDisplay/costLensPaint";
import type { MapTheme } from "@/lib/mapTheme";
import { pendingCatalogLabel } from "@/lib/routePenalty";
import { vocabulary } from "@/types/generated/vocabulary";
import type { RouteSegmentDetail } from "@/types/route";

/** 区間の負荷を、地図のルートの線と同じ1kmあたりの値と段の色で、大きい順に並べる。一番下の段の種類は、道を選ぶ判断を変えないので省く。 */
export function BurdenTab({ segment, mapTheme }: { segment: RouteSegmentDetail; mapTheme: MapTheme }) {
  const t = useTranslations("route.segment");
  const catalog = useCostAxisCatalog();
  const { axes, axisColors } = catalog;
  // 軸の段が届くまでは、負荷が目立つかを言えない。
  if (!catalog.loaded) return <p className="text-muted">{pendingCatalogLabel(catalog)}</p>;
  const rows = axes
    .map((axis) => ({ axis, value: segment.lens_seconds_per_km?.[axis.axisId] ?? 0 }))
    .filter(({ axis, value }) => lensLevel(axis.lens.thresholds, value) > 0)
    .sort((a, b) => b.value - a.value);
  if (rows.length === 0) return <p className="text-muted">{t("burdenNone")}</p>;
  return (
    <ul className="flex flex-col gap-1">
      {rows.map(({ axis, value }) => (
        <li key={axis.axisId}>
          <div className="flex items-center gap-1">
            <span className="inline-flex w-4 justify-center">
              <AxisMark iconId={axis.iconId} color={axisColors[axis.axisId]} />
            </span>
            <span className="truncate">{axis.label}</span>
            <span className="ml-auto inline-flex items-center gap-1 pl-3 font-bold whitespace-nowrap">
              <Dot tone="none" style={{ backgroundColor: costLensColorOf(axis, mapTheme)(value) }} />
              {`${Math.round(value)}${LENS_SECONDS_UNIT}`}
            </span>
          </div>
          {axis.axisId === vocabulary.stoppingAxisId && segment.stops.length > 0 && (
            <ul className={cn(textVariants({ variant: "hint" }), "flex flex-wrap gap-x-2 pl-5")}>
              {segment.stops.map(({ label, count }) => (
                <li key={label} className="whitespace-nowrap">
                  {t("stopCount", { label, count })}
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

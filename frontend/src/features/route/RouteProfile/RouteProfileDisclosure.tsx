"use client";

import { useTranslations } from "next-intl";
import { useMemo, type ComponentProps } from "react";

import Disclosure, { DisclosureChevron } from "@/components/Disclosure/Disclosure";
import { SectionOnMapButton, type SectionOnMap } from "@/features/route/SectionOnMapButton/SectionOnMapButton";
import { cn } from "@/lib/cn";
import { MINUTE_UNIT } from "@/lib/duration";
import { formatBurden } from "@/lib/routePenalty";
import type { RouteCandidate } from "@/types/route";

import RouteProfile from "./RouteProfile";
import { routeTotals } from "./routeTotals";

type RouteProfileDisclosureProps = Omit<ComponentProps<typeof RouteProfile>, "route"> &
  Pick<ComponentProps<typeof Disclosure>, "heading"> & {
    route: RouteCandidate;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    segmentOnMap: SectionOnMap;
  };

/** 標高と負荷のグラフと、それを開け閉めする行。行には、走る時間・待ち時間・信号の数・獲得標高・負荷の合計を5つの枠で並べ、
 * 走行中は今いる所から先の残りを出す。候補を選んでいる画面では、選んだカードの値だと分かるよう、行に選んだカードの地の色を薄く敷く。 */
export default function RouteProfileDisclosure({
  route,
  open,
  onOpenChange,
  heading,
  segmentOnMap,
  ...profile
}: RouteProfileDisclosureProps) {
  const t = useTranslations("route.profile");
  const fromKm = profile.riding ? (profile.progressKm ?? null) : null;
  const totals = useMemo(() => routeTotals(route, fromKm), [route, fromKm]);
  const figures = [
    { label: t("figure.riding"), value: String(totals.ridingMinutes), unit: MINUTE_UNIT },
    { label: t("figure.waiting"), value: String(totals.waitingMinutes), unit: MINUTE_UNIT },
    { label: t("figure.signals"), value: String(totals.signals), unit: t("figure.signalUnit") },
    {
      label: t("figure.ascent"),
      value: totals.elevationGainM === null ? "—" : String(Math.round(totals.elevationGainM)),
      unit: totals.elevationGainM === null ? "" : "m",
    },
    { label: t("figure.burden"), value: formatBurden(totals.burdenSeconds), unit: "" },
  ];
  return (
    <Disclosure
      open={open}
      onOpenChange={onOpenChange}
      keepBody
      // 「区間へ移動」が並んで枠の幅が足りない間は、ボタンを下の行へ折り返す。
      headerClassName="flex flex-wrap items-center justify-end gap-2 *:first:grow *:first:basis-72"
      triggerClassName={cn(
        "group flex min-w-0 items-center gap-1",
        !profile.riding && "rounded-sm bg-accent-soft/50 pl-1",
      )}
      usage={t("toggleUsage")}
      heading={heading}
      summary={
        <>
          <DisclosureChevron />
          <span className="sr-only">{t("chart")} </span>
          {fromKm !== null && <span className="shrink-0 pr-1 text-caption text-accent-text">{t("remaining")} </span>}
          <span className="grid min-w-0 flex-1 grid-cols-5 text-center">
            {figures.map(({ label, value, unit }, index) => (
              <span key={label} className={cn("flex min-w-0 flex-col", index > 0 && "border-l border-border-strong")}>
                <span className="text-caption leading-tight font-normal whitespace-nowrap text-muted">{label} </span>
                <span className="text-body leading-tight font-bold whitespace-nowrap tabular-nums">
                  {value}
                  <span className="ml-px text-caption font-normal text-muted">{unit}</span>{" "}
                </span>
              </span>
            ))}
          </span>
        </>
      }
      // 畳んでいても地図で選んだ区間へ寄せられるよう、開け閉めの行に置く。
      trailing={profile.selected !== null && <SectionOnMapButton onMap={segmentOnMap} />}
    >
      <RouteProfile route={route} {...profile} />
    </Disclosure>
  );
}

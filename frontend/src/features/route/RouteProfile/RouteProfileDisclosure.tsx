"use client";

import { useTranslations } from "next-intl";
import type { ComponentProps } from "react";

import Disclosure, { DisclosureChevron } from "@/components/Disclosure/Disclosure";
import { SectionOnMapButton, type SectionOnMap } from "@/features/route/SectionOnMapButton/SectionOnMapButton";
import { formatPenalty } from "@/lib/routePenalty";

import RouteProfile from "./RouteProfile";

type RouteProfileDisclosureProps = ComponentProps<typeof RouteProfile> &
  Pick<ComponentProps<typeof Disclosure>, "heading"> & {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** ルートの登りの合計（m）。無ければnull。 */
    elevationGainM: number | null;
    segmentOnMap: SectionOnMap;
  };

/** 標高と負荷のグラフと、それを開け閉めする行（題・獲得標高・負荷の合計）。 */
export default function RouteProfileDisclosure({
  open,
  onOpenChange,
  heading,
  elevationGainM,
  segmentOnMap,
  ...profile
}: RouteProfileDisclosureProps) {
  const t = useTranslations("route.profile");
  return (
    <Disclosure
      open={open}
      onOpenChange={onOpenChange}
      keepBody
      headerClassName="flex items-center gap-2"
      triggerClassName="text-body group flex min-w-0 flex-1 items-center gap-2 font-bold"
      usage={t("toggleUsage")}
      heading={heading}
      summary={
        <>
          <DisclosureChevron />
          {/* 「区間へ移動」が並んで幅が足りない間は、値を題の下の行へ折り返す。 */}
          <span className="flex min-w-0 flex-wrap gap-x-2 whitespace-nowrap">
            {t("chart")}
            {elevationGainM !== null && (
              <span className="font-normal text-muted-strong tabular-nums">
                {t("ascent", { value: String(Math.round(elevationGainM)) })}
              </span>
            )}
            <span className="font-normal text-muted-strong tabular-nums">
              {t("burdenTotal", { value: formatPenalty(profile.penalty.burden_seconds) })}
            </span>
          </span>
        </>
      }
      // 畳んでいても地図で選んだ区間へ寄せられるよう、開け閉めの行に置く。
      trailing={profile.selected !== null && <SectionOnMapButton onMap={segmentOnMap} />}
    >
      <RouteProfile {...profile} />
    </Disclosure>
  );
}

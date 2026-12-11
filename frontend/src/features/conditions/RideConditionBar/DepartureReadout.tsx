"use client";

import { useTranslations } from "next-intl";

import { cardVariants } from "@/components/ui/Card/Card";
import { ClockIcon } from "@/components/ui/icons/lucideIcons";
import { textVariants } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";
import { useDepartureLabel } from "./RideConditionBar";

/** 地図に出す時刻で変わる情報の時刻（出発時刻）を、地図の上で読むだけの表示。押せる札に見せないよう、ボタンの縁と影を付けない。 */
export function DepartureReadout({ departureTime }: { departureTime: Date }) {
  const t = useTranslations("conditions");
  const parts = useDepartureLabel(departureTime);
  return (
    <div
      role="group"
      aria-label={t("mapTime.name")}
      data-usage={t("mapTime.usage", { departure: t("departure.name") })}
      className={cn(cardVariants({ variant: "glass" }), "pointer-events-auto flex flex-col items-end px-1.5 py-0.5")}
    >
      <span className={textVariants({ variant: "note" })}>{t("mapTime.name")}</span>
      <span className="flex items-center gap-1 text-hint font-semibold tabular-nums">
        <ClockIcon />
        {parts === null ? t("departure.name") : t("departure.at", { time: parts.join(" ") })}
      </span>
    </div>
  );
}

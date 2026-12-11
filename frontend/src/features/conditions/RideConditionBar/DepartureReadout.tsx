"use client";

import { useTranslations } from "next-intl";

import { cardVariants } from "@/components/ui/Card/Card";
import { textVariants } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";
import { useDepartureLabel } from "./RideConditionBar";

/** 地図に出す時刻で変わる情報の時刻（出発時刻）を、地図の上で読むだけの表示。押せる札に見せないよう、ボタンの縁と影を付けない。
 * 地図を覆わないよう右の列のボタンの幅に収め、短い見出しと時刻（別の日は日付も）を1行ずつ縦に積む。 */
export function DepartureReadout({ departureTime }: { departureTime: Date }) {
  const t = useTranslations("conditions");
  const parts = useDepartureLabel(departureTime);
  const lines = parts === null ? [] : [...parts.slice(0, -1), t("departure.at", { time: parts[parts.length - 1] })];
  return (
    <div
      role="group"
      aria-label={t("mapTime.name")}
      data-usage={t("mapTime.usage", { departure: t("departure.name") })}
      className={cn(
        cardVariants({ variant: "glass" }),
        "pointer-events-auto flex w-(--map-ctrl-column-width) flex-col items-center gap-0.5 py-1 text-center leading-none",
      )}
    >
      <span className={textVariants({ variant: "note" })}>{t("mapTime.short")}</span>
      {lines.map((line) => (
        <span key={line} className="text-caption font-semibold tabular-nums">
          {line}
        </span>
      ))}
    </div>
  );
}

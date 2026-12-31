"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { textVariants } from "@/components/ui/Text/Text";
import { useRowDescription } from "@/features/map/LegendCheckboxList/LegendRow";
import { cn } from "@/lib/cn";
import type { MapTheme } from "@/lib/mapTheme";
import { MAP_OVERLAY_GROUP_LABELS } from "@/lib/mapDisplay/overlayGroups";

export interface MapLookSettingsProps {
  /** 道に付く層（負荷で塗った道・スポット）をルート沿いだけに出すか。ルートの区間がまだ無い（`selectable`が偽の）間は地図全体に出す。 */
  range: { routeOnly: boolean; selectable: boolean; onChange: (routeOnly: boolean) => void };
  /** 地図の地の明るさ。 */
  mapTheme: { value: MapTheme; onChange: (theme: MapTheme) => void };
}

/** 見出しと、見出しの（i）で行のすぐ下に開く説明と、選ぶ口。 */
function Setting({ label, description, children }: { label: string; description: string; children: ReactNode }) {
  const t = useTranslations("map.look");
  const hint = useRowDescription(label, description, t("infoUsage"), false);
  return (
    <div className="flex flex-col gap-1">
      <span className={cn(textVariants({ variant: "label" }), "flex items-center gap-1")}>
        {label}
        {hint.toggle}
      </span>
      {hint.text}
      {children}
    </div>
  );
}

/** 「地図に表示する情報」の「見た目」のタブ: 重ねた情報を出す範囲と、地図の色。 */
export default function MapLookSettings({ range, mapTheme }: MapLookSettingsProps) {
  const t = useTranslations("map.look");
  const tCommon = useTranslations("common");
  // 範囲を切り替える層（「負荷の色分け」の道の塗りと、スポットのまとまりの層）。
  const targets = t("rangeTargets", { burdenPaint: tCommon("burdenPaint"), spot: MAP_OVERLAY_GROUP_LABELS.spot });
  return (
    <div className="flex flex-col gap-3 py-1">
      <Setting label={t("range")} description={t("rangeDescription", { targets })}>
        <ToggleGroup
          value={range.routeOnly ? "route" : "all"}
          onValueChange={(next) => range.onChange(next === "route")}
          aria-label={t("range")}
          usage={t("rangeUsage", { targets })}
          className="self-start"
        >
          <ToggleGroupItem value="route" disabled={!range.selectable}>
            {t("routeOnly")}
          </ToggleGroupItem>
          <ToggleGroupItem value="all">{t("wholeMap")}</ToggleGroupItem>
        </ToggleGroup>
      </Setting>
      <Setting label={t("theme")} description={t("themeDescription")}>
        <ToggleGroup
          value={mapTheme.value}
          onValueChange={(next) => mapTheme.onChange(next === "dark" ? "dark" : "light")}
          aria-label={t("theme")}
          usage={t("themeUsage")}
          className="self-start"
        >
          <ToggleGroupItem value="light">{t("light")}</ToggleGroupItem>
          <ToggleGroupItem value="dark">{t("dark")}</ToggleGroupItem>
        </ToggleGroup>
      </Setting>
    </div>
  );
}

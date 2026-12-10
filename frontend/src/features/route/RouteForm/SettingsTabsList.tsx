"use client";

import { useTranslations } from "next-intl";

import { translate } from "@/i18n/config";
import { TabsList, TabsTrigger } from "@/components/ui/Tabs/Tabs";
import { costAxisNamesNote, useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { MAP_OVERLAY_GROUP_LABELS } from "@/lib/mapDisplay/overlayGroups";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import type { SettingsTab } from "./RouteForm";

/** 「詳しい条件」のタブ（中身は `RouteDetailsForm.tsx` が描く）。`axisNames` は費用の軸の名前の並び（`costAxisNamesNote`）。 */
const settingsTabs = (
  axisNames: string,
): readonly { value: Exclude<SettingsTab, "generate">; label: string; usage: string }[] => [
  {
    value: "weights",
    label: translate("route.settingsTabs.weights"),
    usage: translate("route.settingsTabs.weightsUsage", { axisNames }),
  },
  {
    value: "exclusions",
    label: MAP_OVERLAY_GROUP_LABELS.road,
    usage: translate("route.settingsTabs.exclusionsUsage", {
      wording: routeGenerateConfig.avoidance_multiplier_wording,
    }),
  },
  { value: "saved", label: translate("route.settingsTabs.saved"), usage: translate("route.settingsTabs.savedUsage") },
];

/** 「詳しい条件」のタブ列。条件の顔へはタブでなく戻る口で戻る。 */
export default function SettingsTabsList() {
  const t = useTranslations();
  const tabs = settingsTabs(costAxisNamesNote(useCostAxisCatalog()));
  return (
    <TabsList variant="segmented" aria-label={t("route.routeForm.details")}>
      {tabs.map(({ value, label, usage }) => (
        <TabsTrigger key={value} value={value} usage={usage}>
          {label}
        </TabsTrigger>
      ))}
    </TabsList>
  );
}

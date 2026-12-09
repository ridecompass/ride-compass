"use client";

import { useTranslations } from "next-intl";

import { translate } from "@/i18n/config";
import { TabsList, TabsTrigger } from "@/components/ui/Tabs/Tabs";
import { costAxisNamesNote, useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { MAP_OVERLAY_GROUP_LABELS } from "@/lib/mapDisplay/overlayGroups";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import type { SettingsTab } from "./RouteForm";

/** 「ルート設定」のタブ（中身は `RouteForm` が描く）。`axisNames` は費用の軸の名前の並び（`costAxisNamesNote`）。 */
const settingsTabs = (axisNames: string): readonly { value: SettingsTab; label: string; usage: string }[] => [
  {
    value: "generate",
    label: translate("route.settingsTabs.generate"),
    usage: translate("route.settingsTabs.generateUsage"),
  },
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

/**
 * 「ルート設定」のタブ列。候補数・生成と同じ1行に置く（本文の縦を空ける）。`detailsOnly` は「基本」を除く（スマホの詳しい条件の顔は、
 * 「基本」へはタブでなく戻る口で戻る）。
 */
export default function SettingsTabsList({ detailsOnly = false }: { detailsOnly?: boolean }) {
  const t = useTranslations();
  const tabs = settingsTabs(costAxisNamesNote(useCostAxisCatalog())).filter(
    ({ value }) => !detailsOnly || value !== "generate",
  );
  return (
    <TabsList variant="segmented" aria-label={t("route.settingsTabs.label")}>
      {tabs.map(({ value, label, usage }) => (
        <TabsTrigger key={value} value={value} usage={usage}>
          {label}
        </TabsTrigger>
      ))}
    </TabsList>
  );
}

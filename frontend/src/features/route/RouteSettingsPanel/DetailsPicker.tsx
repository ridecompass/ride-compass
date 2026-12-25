"use client";

import { useTranslations } from "next-intl";
import type { Ref } from "react";

import { Dot } from "@/components/ui/Dot/Dot";
import { TabsContent, TabsList, TabsTrigger } from "@/components/ui/Tabs/Tabs";
import { profileDifferenceCount, type ProfileSettings } from "@/features/route/routeProfiles";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { MAP_OVERLAY_GROUP_LABELS } from "@/lib/mapDisplay/overlayGroups";
import type { MapTheme } from "@/lib/mapTheme";
import { avoidanceLevelOf, type AvoidanceRow } from "@/lib/roadAvoidance";
import type { CostPreference, RoadAvoidanceOverride, RoadAvoidanceView } from "@/types/route";
import BurdenStacks from "./BurdenStacks";
import { CostCatalogNotice, RoadCatalogNotice } from "./CatalogNotice";
import RoadTable from "./RoadTable";

/** スマホの詳細設定のタブ。 */
export type DetailsTab = "burden" | "roads";

interface DetailsValues {
  costPreference: CostPreference;
  avoidance: RoadAvoidanceView;
  roadAvoidance: RoadAvoidanceOverride;
  /** 選んだプリセットの設定。これと違う項目を、変えた項目として見せる。 */
  base: ProfileSettings;
}

/** 行の今の段。配られていない段（端末に残った消えた段）は、地図にも塗らないので既定の段として見せる。 */
function shownLevelOf(row: AvoidanceRow, avoidance: RoadAvoidanceView, roadAvoidance: RoadAvoidanceOverride) {
  const level = avoidanceLevelOf(row, roadAvoidance);
  return avoidance.levels.some(({ key }) => key === level) ? level : row.default;
}

/** スマホの詳細設定のタブの列。選んだプリセットから変えた項目のあるタブに点を付ける。 */
export function DetailsTabs({
  tab,
  activeTabRef,
  costPreference,
  avoidance,
  roadAvoidance,
  base,
}: DetailsValues & {
  tab: DetailsTab;
  /** 開いているタブの要素（呼ぶ側がフォーカスを移す）。 */
  activeTabRef: Ref<HTMLButtonElement>;
}) {
  const t = useTranslations("route");
  const axisIds = useCostAxisCatalog().axes.map(({ axisId }) => axisId);
  const tabs: { key: DetailsTab; label: string; changed: number }[] = [
    {
      key: "burden",
      label: t("settingsTabs.weights"),
      changed: profileDifferenceCount({ ...base, cost_preference: costPreference }, base, axisIds, []),
    },
    {
      key: "roads",
      label: MAP_OVERLAY_GROUP_LABELS.road,
      changed: avoidance.rows.filter(
        (row) => shownLevelOf(row, avoidance, roadAvoidance) !== shownLevelOf(row, avoidance, base.road_avoidance),
      ).length,
    },
  ];
  return (
    <TabsList variant="segmented">
      {tabs.map(({ key, label, changed }) => (
        <TabsTrigger
          key={key}
          ref={key === tab ? activeTabRef : undefined}
          value={key}
          usage={t("detailsPicker.tabUsage")}
          className="relative min-h-8 px-4"
        >
          {label}
          {changed > 0 && (
            <>
              <Dot tone="changed" className="absolute top-0.5 right-0.5 size-1.5" aria-hidden="true" />
              <span className="sr-only">{t("hardFilter.changed", { count: String(changed) })}</span>
            </>
          )}
        </TabsTrigger>
      ))}
    </TabsList>
  );
}

interface DetailsPickerProps extends DetailsValues {
  onCostPreferenceChange: (next: CostPreference) => void;
  onRoadAvoidanceChange: (next: RoadAvoidanceOverride) => void;
  /** 地図の地の明るさ（道の色を、地図に塗る色に合わせる）。 */
  mapTheme: MapTheme;
}

/**
 * スマホの詳細設定の中身。1つのタブで全部の項目と今の段を見渡して、その場で変える: 負荷は積んだ分銅の高さ、道路は避け方の色を付けた
 * 道の名前。選べない道は出さない。
 */
export default function DetailsPicker({
  costPreference,
  onCostPreferenceChange,
  avoidance,
  roadAvoidance,
  onRoadAvoidanceChange,
  base,
  mapTheme,
}: DetailsPickerProps) {
  return (
    // 2つのタブの中身を同じ升目に重ね、板の高さを高いほうにそろえる（切り替えてもタブの位置が動かない）。
    <div className="grid *:col-start-1 *:row-start-1 *:min-w-0 *:data-[state=inactive]:invisible">
      <TabsContent forceMount value={"burden" satisfies DetailsTab} className="flex flex-col gap-2">
        <CostCatalogNotice />
        <BurdenStacks costPreference={costPreference} base={base.cost_preference} onChange={onCostPreferenceChange} />
      </TabsContent>
      <TabsContent forceMount value={"roads" satisfies DetailsTab} className="pt-0.5">
        <RoadCatalogNotice />
        <RoadTable
          avoidance={avoidance}
          mapTheme={mapTheme}
          levelOf={(row) => shownLevelOf(row, avoidance, roadAvoidance)}
          baseLevelOf={(row) => shownLevelOf(row, avoidance, base.road_avoidance)}
          onLevelChange={(row, level) => onRoadAvoidanceChange({ ...roadAvoidance, [row.key]: level })}
        />
      </TabsContent>
    </div>
  );
}

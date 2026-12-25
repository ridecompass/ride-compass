"use client";

import type { ComponentProps, Ref } from "react";

import RouteSettingsPanel from "@/features/route/RouteSettingsPanel/RouteSettingsPanel";
import HardFilterPanel, { type OnMapToggle } from "@/features/route/RouteSettingsPanel/HardFilterPanel";
import { RoadCatalogNotice } from "@/features/route/RouteSettingsPanel/CatalogNotice";
import DetailsPicker, { DetailsTabs } from "@/features/route/RouteSettingsPanel/DetailsPicker";
import type { ProfileSettings } from "@/features/route/routeProfiles";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import { useProfileChoice } from "@/features/route/useProfileChoice";
import { useClientConfig } from "@/hooks/useClientConfig";
import type { CostPreference, RoadAvoidanceOverride } from "@/types/route";

interface DetailsGroupsProps {
  costPreference: CostPreference;
  onCostPreferenceChange: (next: CostPreference) => void;
  roadAvoidance: RoadAvoidanceOverride;
  onRoadAvoidanceChange: (next: RoadAvoidanceOverride) => void;
  /** 選んだプリセットの設定。これと違う項目を、変えた項目として見せる。 */
  base: ProfileSettings;
  /** 「道路」の避け方を地図の道の色で表示するか。地図の無い所（管理画面）では渡さない。 */
  roadsOnMap?: OnMapToggle;
  roadsHeadingRef?: Ref<HTMLHeadingElement>;
}

/** 詳細設定の中身。「負荷」と「道路」のまとまりを1枚に縦に並べる（利用者の画面と、管理画面のプリセットの設定で同じ並び）。 */
export function DetailsGroups({
  costPreference,
  onCostPreferenceChange,
  roadAvoidance,
  onRoadAvoidanceChange,
  base,
  roadsOnMap,
  roadsHeadingRef,
}: DetailsGroupsProps) {
  const avoidance = useClientConfig().roadClasses.avoidance;
  return (
    <div className="flex flex-col gap-4">
      <RouteSettingsPanel costPreference={costPreference} onCostPreferenceChange={onCostPreferenceChange} />
      <HardFilterPanel
        headingRef={roadsHeadingRef}
        avoidance={avoidance}
        roadAvoidance={roadAvoidance}
        onRoadAvoidanceChange={onRoadAvoidanceChange}
        base={base.road_avoidance}
        onMap={roadsOnMap}
      />
      <RoadCatalogNotice />
    </div>
  );
}

interface RouteDetailsFormProps {
  conditions: GenerationConditionsState;
  roadsOnMap: OnMapToggle;
  /** 道路の見出し（呼ぶ側が、「道路」を見せる手続きでフォーカスを移す）。 */
  roadsHeadingRef: Ref<HTMLHeadingElement>;
}

/** スマホの詳細設定の中身を、生成の条件につないで描く。 */
export function MobileDetailsForm({
  conditions,
  mapTheme,
}: Pick<RouteDetailsFormProps, "conditions"> & Pick<ComponentProps<typeof DetailsPicker>, "mapTheme">) {
  return (
    <DetailsPicker
      mapTheme={mapTheme}
      costPreference={conditions.costPreference}
      onCostPreferenceChange={conditions.setCostPreference}
      avoidance={useClientConfig().roadClasses.avoidance}
      roadAvoidance={conditions.roadAvoidance}
      onRoadAvoidanceChange={conditions.setRoadAvoidance}
      base={useProfileChoice(conditions).profile}
    />
  );
}

/** スマホの詳細設定のタブの列を、生成の条件につないで描く。 */
export function MobileDetailsTabs({
  conditions,
  ...tabs
}: Pick<RouteDetailsFormProps, "conditions"> & Pick<ComponentProps<typeof DetailsTabs>, "tab" | "activeTabRef">) {
  return (
    <DetailsTabs
      {...tabs}
      costPreference={conditions.costPreference}
      avoidance={useClientConfig().roadClasses.avoidance}
      roadAvoidance={conditions.roadAvoidance}
      base={useProfileChoice(conditions).profile}
    />
  );
}

/** PC の詳細設定の中身を、生成の条件につないで描く。 */
export default function RouteDetailsForm({ conditions, roadsOnMap, roadsHeadingRef }: RouteDetailsFormProps) {
  return (
    <DetailsGroups
      costPreference={conditions.costPreference}
      onCostPreferenceChange={conditions.setCostPreference}
      roadAvoidance={conditions.roadAvoidance}
      onRoadAvoidanceChange={conditions.setRoadAvoidance}
      base={useProfileChoice(conditions).profile}
      roadsOnMap={roadsOnMap}
      roadsHeadingRef={roadsHeadingRef}
    />
  );
}

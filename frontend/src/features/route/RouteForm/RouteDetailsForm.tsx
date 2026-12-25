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

/** 詳細設定の項目を、生成の条件（と、選んだプリセットとの差）につなぐ。 */
function useDetailsValues(conditions: GenerationConditionsState) {
  const { chosen, setCostPreference, setRoadAvoidance } = useProfileChoice(conditions);
  return {
    costPreference: conditions.costPreference,
    onCostPreferenceChange: setCostPreference,
    roadAvoidance: conditions.roadAvoidance,
    onRoadAvoidanceChange: setRoadAvoidance,
    base: chosen,
  };
}

/** スマホの詳細設定の中身を、生成の条件につないで描く。 */
export function MobileDetailsForm({
  conditions,
  mapTheme,
}: Pick<RouteDetailsFormProps, "conditions"> & Pick<ComponentProps<typeof DetailsPicker>, "mapTheme">) {
  return (
    <DetailsPicker
      {...useDetailsValues(conditions)}
      mapTheme={mapTheme}
      avoidance={useClientConfig().roadClasses.avoidance}
    />
  );
}

/** スマホの詳細設定のタブの列を、生成の条件につないで描く。 */
export function MobileDetailsTabs({
  conditions,
  ...tabs
}: Pick<RouteDetailsFormProps, "conditions"> & Pick<ComponentProps<typeof DetailsTabs>, "tab" | "activeTabRef">) {
  const { costPreference, roadAvoidance, base } = useDetailsValues(conditions);
  return (
    <DetailsTabs
      {...tabs}
      costPreference={costPreference}
      avoidance={useClientConfig().roadClasses.avoidance}
      roadAvoidance={roadAvoidance}
      base={base}
    />
  );
}

/** PC の詳細設定の中身を、生成の条件につないで描く。 */
export default function RouteDetailsForm({ conditions, roadsOnMap, roadsHeadingRef }: RouteDetailsFormProps) {
  return <DetailsGroups {...useDetailsValues(conditions)} roadsOnMap={roadsOnMap} roadsHeadingRef={roadsHeadingRef} />;
}

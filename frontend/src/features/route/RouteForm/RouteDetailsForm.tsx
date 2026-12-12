"use client";

import type { RoadTabMap } from "@/lib/roadAvoidance";

import RouteProfilePicker from "@/features/route/RouteProfilePicker/RouteProfilePicker";
import RouteSettingsPanel from "@/features/route/RouteSettingsPanel/RouteSettingsPanel";
import HardFilterPanel from "@/features/route/RouteSettingsPanel/HardFilterPanel";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import { useClientConfig } from "@/hooks/useClientConfig";
import type { ReactNode } from "react";

import { useSheetLevel } from "@/components/BottomSheet/BottomSheet";
import { cn } from "@/lib/cn";
import { TabsContent } from "@/components/ui/Tabs/Tabs";

interface RouteDetailsFormProps {
  conditions: GenerationConditionsState;
  /** 「道路」タブの「地図に表示」と、塗れない理由。 */
  roadTabMap: RoadTabMap;
}

/** 「詳しい条件」のタブの中身（負荷・道路）を、生成の条件につないで描く。 */
export default function RouteDetailsForm({ conditions, roadTabMap }: RouteDetailsFormProps) {
  const avoidance = useClientConfig().roadClasses.avoidance;
  // ひな形は負担と道の段の両方を入れ替えるので、どちらのタブの頭にも同じ札を出す。
  const profilePicker = (
    <RouteProfilePicker
      current={{ cost_preference: conditions.costPreference, road_avoidance: conditions.roadAvoidance }}
      onPick={(settings) => {
        conditions.setCostPreference(settings.cost_preference);
        conditions.setRoadAvoidance(settings.road_avoidance);
      }}
    />
  );
  return (
    <>
      {/* スマホの板を閉じた段では隠す（板の見出しの行だけを残す）。 */}
      <DetailsTabContent value="weights">
        {profilePicker}
        <RouteSettingsPanel
          costPreference={conditions.costPreference}
          onCostPreferenceChange={conditions.setCostPreference}
        />
      </DetailsTabContent>
      <DetailsTabContent value="exclusions">
        {profilePicker}
        <HardFilterPanel
          avoidance={avoidance}
          roadAvoidance={conditions.roadAvoidance}
          onRoadAvoidanceChange={conditions.setRoadAvoidance}
          roadTabMap={roadTabMap}
        />
      </DetailsTabContent>
    </>
  );
}

function DetailsTabContent({ value, children }: { value: string; children: ReactNode }) {
  const closedSheet = useSheetLevel() === "closed";
  return (
    <TabsContent value={value} className={cn("pt-2", closedSheet && "hidden")}>
      {children}
    </TabsContent>
  );
}

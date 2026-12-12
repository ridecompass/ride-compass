"use client";

import type { RoadTabMap } from "@/lib/roadAvoidance";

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

/** 「詳細設定」のタブの中身（負荷・道路）を、生成の条件につないで描く。 */
export default function RouteDetailsForm({ conditions, roadTabMap }: RouteDetailsFormProps) {
  const avoidance = useClientConfig().roadClasses.avoidance;
  return (
    <>
      {/* スマホの板を閉じた段では隠す（板の見出しの行だけを残す）。 */}
      <DetailsTabContent value="weights">
        <RouteSettingsPanel
          costPreference={conditions.costPreference}
          onCostPreferenceChange={conditions.setCostPreference}
        />
      </DetailsTabContent>
      <DetailsTabContent value="exclusions">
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

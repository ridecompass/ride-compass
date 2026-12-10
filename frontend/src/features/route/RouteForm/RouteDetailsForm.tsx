"use client";

import type { RoadTabMap } from "@/lib/roadAvoidance";

import RouteProfilePicker from "@/features/route/RouteProfilePicker/RouteProfilePicker";
import RouteSettingsPanel from "@/features/route/RouteSettingsPanel/RouteSettingsPanel";
import HardFilterPanel from "@/features/route/RouteSettingsPanel/HardFilterPanel";
import SavedConditionsPanel, { SaveConditionsButton } from "@/features/route/SavedConditionsPanel/SavedConditionsPanel";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import type { useSavedConditions } from "@/features/route/useSavedConditions";
import { useClientConfig } from "@/hooks/useClientConfig";
import type { ReactNode } from "react";

import { SHEET_CLOSED_HIDDEN } from "@/components/BottomSheet/BottomSheet";
import { TabsContent } from "@/components/ui/Tabs/Tabs";
import { cn } from "@/lib/cn";

interface RouteDetailsFormProps {
  conditions: GenerationConditionsState;
  /** 名前を付けて保存したコース（保存も呼び出しも「保存済み」タブ）。 */
  savedConditions: ReturnType<typeof useSavedConditions>;
  /** 「道路」タブの「地図に表示」と、塗れない理由。 */
  roadTabMap: RoadTabMap;
  /** 出発地を地図で置き直してあるか（falseなら現在地のまま）。 */
  originManual: boolean;
  /** 出発地が実際の位置か（現在地を取れたか、地図で置いたか）。 */
  originLocated: boolean;
}

/** 「詳しい条件」のタブの中身（負荷・道路・保存済み）を、生成の条件と保存したコースにつないで描く。 */
export default function RouteDetailsForm({
  conditions,
  savedConditions,
  roadTabMap,
  originManual,
  originLocated,
}: RouteDetailsFormProps) {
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
      {/* スマホの板を閉じた段では隠す（板の見出しと、下の「ルート生成」だけを残す）。 */}
      <KeptTabContent value="weights" className={cn(SHEET_CLOSED_HIDDEN, "pt-2")}>
        {profilePicker}
        <RouteSettingsPanel
          costPreference={conditions.costPreference}
          onCostPreferenceChange={conditions.setCostPreference}
        />
      </KeptTabContent>
      <KeptTabContent value="exclusions" className={cn(SHEET_CLOSED_HIDDEN, "pt-2")}>
        {profilePicker}
        <HardFilterPanel
          avoidance={avoidance}
          roadAvoidance={conditions.roadAvoidance}
          onRoadAvoidanceChange={conditions.setRoadAvoidance}
          roadTabMap={roadTabMap}
        />
      </KeptTabContent>
      <KeptTabContent value="saved" className={cn(SHEET_CLOSED_HIDDEN, "pt-2")}>
        <div className="flex flex-col gap-2">
          <SaveConditionsButton
            saved={savedConditions.saved}
            current={savedConditions.current}
            suggestedName={savedConditions.suggestedName}
            originManual={originManual}
            originLocated={originLocated}
            onSave={savedConditions.save}
          />
          <SavedConditionsPanel
            saved={savedConditions.saved}
            onRecall={savedConditions.recall}
            onRemove={savedConditions.remove}
          />
        </div>
      </KeptTabContent>
    </>
  );
}

// forceMount+data-stateでの表示切替。「保存済み」タブの名前の下書きはローカルstateで持つため、タブ切替のたびにアンマウントすると失われる。
function KeptTabContent({ value, className, children }: { value: string; className?: string; children: ReactNode }) {
  return (
    <TabsContent value={value} forceMount className={cn("data-[state=inactive]:hidden", className)}>
      {children}
    </TabsContent>
  );
}

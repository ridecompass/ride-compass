"use client";

import { useEffect, useRef, type Ref } from "react";

import RouteSettingsPanel from "@/features/route/RouteSettingsPanel/RouteSettingsPanel";
import HardFilterPanel, { type OnMapToggle } from "@/features/route/RouteSettingsPanel/HardFilterPanel";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import { useClientConfig } from "@/hooks/useClientConfig";
import type { CostPreference, RoadAvoidanceOverride } from "@/types/route";

interface DetailsGroupsProps {
  costPreference: CostPreference;
  onCostPreferenceChange: (next: CostPreference) => void;
  roadAvoidance: RoadAvoidanceOverride;
  onRoadAvoidanceChange: (next: RoadAvoidanceOverride) => void;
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
        onMap={roadsOnMap}
      />
    </div>
  );
}

interface RouteDetailsFormProps {
  conditions: GenerationConditionsState;
  roadsOnMap: OnMapToggle;
  /** 「道路」を見せるよう求めた回数（0なら求めていない）。描いたときと増えたときに、道路の見出しへフォーカスを移して見せる。 */
  roadsAsks: number;
}

/** 詳細設定の中身を、生成の条件につないで描く。 */
export default function RouteDetailsForm({ conditions, roadsOnMap, roadsAsks }: RouteDetailsFormProps) {
  const roadsHeadingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (roadsAsks > 0) roadsHeadingRef.current?.focus();
  }, [roadsAsks]);
  return (
    <DetailsGroups
      costPreference={conditions.costPreference}
      onCostPreferenceChange={conditions.setCostPreference}
      roadAvoidance={conditions.roadAvoidance}
      onRoadAvoidanceChange={conditions.setRoadAvoidance}
      roadsOnMap={roadsOnMap}
      roadsHeadingRef={roadsHeadingRef}
    />
  );
}

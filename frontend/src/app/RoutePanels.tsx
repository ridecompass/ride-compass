"use client";

import type { ComponentProps, ReactNode } from "react";
import { useTranslations } from "next-intl";
import { BackButton } from "@/components/ui/Button/Button";
import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import type { LensId } from "@/lib/mapDisplay/routeStyleModes";
import type { MapTheme } from "@/lib/mapTheme";
import type RouteCountPicker from "@/features/route/GenerateRouteActions/RouteCountPicker";
import type { GenerateSplitButton, SettingsTab } from "@/features/route/RouteForm/RouteForm";
import SettingsTabsList from "@/features/route/RouteForm/SettingsTabsList";
import RouteOutcome from "@/features/route/RouteOutcome/RouteOutcome";
import RouteOutcomeHeaderActions, { ClearRoutesButton } from "@/features/route/RouteOutcome/RouteOutcomeHeaderActions";
import { RideRouteButton } from "@/features/route/RouteCandidateActions/RouteCandidateActions";
import type { ProfileLayerSelection } from "@/features/route/RouteProfile/useProfileLayers";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import type { useRoutePlanner } from "@/features/route/useRoutePlanner";
import type { usePagePanels } from "./usePagePanels";

export interface RoutePanelsProps {
  panels: ReturnType<typeof usePagePanels>;
  isMobile: boolean;
  navigating: boolean;
  route: ReturnType<typeof useRoutePlanner>;
  /** 生成の条件（スマホの板の見出しの形の選び手と、詳細設定の見出しの候補数と、「クリア」で消す地点）。 */
  conditions: ComponentProps<typeof GenerateSplitButton>["conditions"] &
    ComponentProps<typeof RouteCountPicker>["routeCount"] &
    Pick<GenerationConditionsState, "clearPoints">;
  profileLayers: ProfileLayerSelection;
  /** 地図の地の明るさ（候補のカードの帯と道のりのグラフの負荷の帯の色の組）。 */
  mapTheme: MapTheme;
  /** 地図で選んでいる負荷の色分け（道のりのグラフの負荷の帯）。 */
  lens: LensId;
  /** 「ルート設定」の顔（`generate` は条件、ほかは詳細設定のタブ）。タブ列は見出し、中身は本文に描くため、両方を囲むここで持つ。 */
  settingsTab: SettingsTab;
  onSettingsTabChange: (tab: SettingsTab) => void;
  /** 条件（`features/route/RouteForm/RouteForm.tsx: RouteForm`）。 */
  conditionsBody: ReactNode;
  /** 詳細設定のタブの中身（`features/route/RouteForm/RouteDetailsForm.tsx: RouteDetailsForm`）。 */
  detailsBody: ReactNode;
  /** 「走行開始」を押した。無ければボタンを出さない（もう走っている間）。 */
  onRide?: (routeId: string) => void;
  /** スマホの候補の板の旅程の帯（`features/route/RouteForm/Itinerary.tsx: ClosedItinerary`）。 */
  outcomeItinerary: ReactNode;
}

/**
 * 「ルートの候補」の中身と見出しの操作（デスクトップの区分・モバイルの板の両方）。見出しの操作は候補がある間だけ出し、「走行開始」の
 * 右の端に「その他」を置く（生成の板・区間の入れ替えの板と同じく、決める操作を上に置く）。スマホは旅程の帯を中身に出す。
 * 「クリア」は作った候補と置いた経由地・目的地を消し、最初からやり直せるようにする（出発地と条件は残る）。置き場は呼ぶ側が決める。
 */
export function outcomeParts({
  route,
  conditions,
  profileLayers,
  mapTheme,
  lens,
  onRide,
  panels,
  isMobile,
  outcomeItinerary,
}: RoutePanelsProps) {
  const { results, generation, splice } = route;
  const target = results.shownCandidate;
  const headerRide = target && onRide && !splice.panel && <RideRouteButton route={target} onRide={onRide} />;
  const clear = (
    <ClearRoutesButton
      onClear={() => {
        route.clear();
        conditions.clearPoints();
      }}
    />
  );
  return {
    clear,
    body: (
      <RouteOutcome
        results={results}
        generation={generation}
        splice={splice}
        profileLayers={profileLayers}
        mapTheme={mapTheme}
        lens={lens}
        mobile={
          isMobile
            ? {
                itinerary: outcomeItinerary,
                onOpenDetail: () => {
                  panels.setOutcomeDetail(true);
                  panels.setSheetLevel("open");
                },
              }
            : null
        }
      />
    ),
    actions: results.hasRoutes ? (
      <>
        {!isMobile && clear}
        {headerRide}
        <RouteOutcomeHeaderActions planner={route} />
      </>
    ) : null,
  };
}

/**
 * 詳細設定の見出し: 1行目に条件へ戻る口と`generate`（スマホの「▼周回｜ルート生成」）、2行目にタブ列と`end`（候補数）を置く。
 */
export function DetailsHeader({
  onSettingsTabChange,
  generate,
  end,
}: Pick<RoutePanelsProps, "onSettingsTabChange"> & { generate?: ReactNode; end: ReactNode }) {
  const t = useTranslations("route.settingsTabs");
  return (
    <div className="flex flex-col gap-2">
      <SplitRow
        start={
          <BackButton usage={t("backToGenerateUsage")} onClick={() => onSettingsTabChange("generate")}>
            {t("backToGenerate")}
          </BackButton>
        }
        end={generate}
      />
      <SplitRow start={<SettingsTabsList />} end={end} />
    </div>
  );
}

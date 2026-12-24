"use client";

import type { ComponentProps, ReactNode } from "react";
import type { MapTheme } from "@/lib/mapTheme";
import type { GenerateSplitButton } from "@/features/route/RouteForm/RouteForm";
import type { ProfileConditions } from "@/features/route/RouteProfilePicker/RouteProfilePicker";
import RouteOutcome from "@/features/route/RouteOutcome/RouteOutcome";
import RouteOutcomeHeaderActions, { ClearRoutesButton } from "@/features/route/RouteOutcome/RouteOutcomeHeaderActions";
import { RideRouteButton } from "@/features/route/RouteCandidateActions/RouteCandidateActions";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import type { useRoutePlanner } from "@/features/route/useRoutePlanner";
import type { DetailsShown, usePagePanels } from "./usePagePanels";

export interface RoutePanelsProps {
  panels: ReturnType<typeof usePagePanels>;
  isMobile: boolean;
  navigating: boolean;
  route: ReturnType<typeof useRoutePlanner>;
  /** 生成の条件（スマホの板の見出しの形の選び手と、「クリア」で消す地点）。 */
  conditions: ComponentProps<typeof GenerateSplitButton>["conditions"] &
    Pick<GenerationConditionsState, "clearPoints"> &
    ProfileConditions;
  /** 地図の地の明るさ（候補のカードの帯の色の組）。 */
  mapTheme: MapTheme;
  /** 詳細設定の開け閉め（PC は地図の上の板、スマホは画面いっぱいの窓か、地図の下の板の道路の行で出す）。 */
  details: DetailsShown;
  /** 詳細設定を閉じる（PC の「条件へ戻る」・スマホの窓と道路の行の板の ✕）。 */
  onDetailsClose: () => void;
  /** 条件（`features/route/RouteForm/RouteForm.tsx: RouteForm`）。 */
  conditionsBody: ReactNode;
  /** 詳細設定の中身（`features/route/RouteForm/RouteDetailsForm.tsx: RouteDetailsForm`）。 */
  detailsBody: ReactNode;
  /** スマホで、地図の避け方の色を見ながら選ぶ板の頭の行（`app/MobileDetailsWindow.tsx: RoadsOnMapHeader`）と中身。 */
  roadsHeader: ReactNode;
  roadsBody: ReactNode;
  /** 「走行開始」を押した。無ければボタンを出さない（もう走っている間）。 */
  onRide?: (routeId: string) => void;
}

/**
 * 「ルートの候補」の中身と見出しの操作（デスクトップの区分・モバイルの板の両方）。見出しの操作は候補がある間だけ出し、「走行開始」の
 * 右の端に「その他」を置く（生成の板・区間の入れ替えの板と同じく、決める操作を上に置く）。
 * 「クリア」は作った候補と置いた経由地・目的地を消し、最初からやり直せるようにする（出発地と条件は残る）。置き場は呼ぶ側が決める。
 */
export function outcomeParts({ route, conditions, mapTheme, onRide, isMobile }: RoutePanelsProps) {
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
    body: <RouteOutcome results={results} generation={generation} splice={splice} mapTheme={mapTheme} />,
    actions: results.hasRoutes ? (
      <>
        {!isMobile && clear}
        {headerRide}
        <RouteOutcomeHeaderActions planner={route} />
      </>
    ) : null,
  };
}

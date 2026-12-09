"use client";

import type { ComponentProps, ReactNode } from "react";
import BottomSheet from "@/components/BottomSheet/BottomSheet";
import SectionDisclosure from "@/components/SectionDisclosure/SectionDisclosure";
import { Button } from "@/components/ui/Button/Button";
import { Tabs } from "@/components/ui/Tabs/Tabs";
import type GenerateRouteActions from "@/features/route/GenerateRouteActions/GenerateRouteActions";
import { RouteCountPicker } from "@/features/route/GenerateRouteActions/GenerateRouteActions";
import type { SettingsTab } from "@/features/route/RouteForm/RouteForm";
import SettingsHeaderRow from "@/features/route/RouteForm/SettingsHeaderRow";
import SettingsTabsList from "@/features/route/RouteForm/SettingsTabsList";
import RouteOutcome from "@/features/route/RouteOutcome/RouteOutcome";
import RouteOutcomeHeaderActions from "@/features/route/RouteOutcome/RouteOutcomeHeaderActions";
import type { ProfileLayerSelection } from "@/features/route/RouteProfile/useProfileLayers";
import type { useRoutePlanner } from "@/features/route/useRoutePlanner";
import { useCramped } from "@/hooks/useCramped";
import { PANEL_NEUTRAL_ATTRIBUTE, type usePagePanels } from "./usePagePanels";
import type { MapTheme } from "@/lib/mapTheme";

interface RoutePanelsProps {
  panels: ReturnType<typeof usePagePanels>;
  isMobile: boolean;
  navigating: boolean;
  route: ReturnType<typeof useRoutePlanner>;
  /** 一度に作る候補の数（見出しの「生成」の左で選ぶ）。 */
  routeCount: ComponentProps<typeof GenerateRouteActions>["routeCount"];
  profileLayers: ProfileLayerSelection;
  /** 地図の地の明るさ（候補のカードの帯を地図と同じ色で塗る）。 */
  mapTheme: MapTheme;
  /** 「ルート設定」のタブ。タブ列は見出しの下の行、中身は本文に描くため、両方を囲むここで持つ。 */
  settingsTab: SettingsTab;
  onSettingsTabChange: (tab: SettingsTab) => void;
  /** 「ルート設定」の中身。 */
  settingsBody: ReactNode;
  /** 「このルートで走る」を押した。無ければボタンを出さない（もう走っている間）。 */
  onRide?: (routeId: string) => void;
}

/** 「ルート結果」の中身と見出しの操作（デスクトップの区分・モバイルの板の両方）。見出しの操作は候補がある間だけ出す。 */
function outcomeParts({ route, profileLayers, mapTheme, onRide }: RoutePanelsProps) {
  const { results, generation, splice } = route;
  return {
    body: (
      <RouteOutcome
        results={results}
        generation={generation}
        splice={splice}
        profileLayers={profileLayers}
        mapTheme={mapTheme}
      />
    ),
    actions: results.routes.length > 0 ? <RouteOutcomeHeaderActions planner={route} onRide={onRide} /> : null,
  };
}

/** デスクトップの左のパネル。モバイルの板の顔と同じ区分。 */
export function DesktopRoutePanels(props: RoutePanelsProps) {
  const { panels, isMobile, navigating, route, settingsTab, onSettingsTabChange, settingsBody } = props;
  if (isMobile || !panels.panelsShown) return null;
  const outcome = outcomeParts(props);
  // 走行中に出したパネルは、帯の「ルート」で閉じる（畳むボタンを並べない）。開いている間は「ルート設定」の見出しの行の右端に
  // 置き、区分の操作に数えない（押しても「ルート結果」で選んだ区間を外さない）。
  const sidebarToggle = navigating ? undefined : (
    <Button
      variant={panels.sidebarCollapsed ? undefined : "ghost"}
      size={panels.sidebarCollapsed ? "md" : "close"}
      onClick={panels.toggleSidebar}
      aria-label={panels.sidebarCollapsed ? "パネルを開く" : "パネルを閉じる"}
      className="self-start"
      usage="左のパネルを畳んで、地図を広く見せます。もう一度押すと開きます。"
      {...{ [PANEL_NEUTRAL_ATTRIBUTE]: "" }}
    >
      {panels.sidebarCollapsed ? "☰" : "✕"}
    </Button>
  );
  return (
    <aside className={`app-sidebar${!panels.desktopPanels ? " is-collapsed" : ""}`}>
      {!panels.desktopPanels && sidebarToggle}

      {panels.desktopPanels && (
        <>
          {/* タブ列とタブの中身の両方を囲む。 */}
          <div {...panels.touchPanel("routeSettings")}>
            <Tabs value={settingsTab} onValueChange={(value) => onSettingsTabChange(value as SettingsTab)}>
              <SectionDisclosure
                title="ルート設定"
                active={panels.activePanel === "routeSettings"}
                trailing={sidebarToggle}
                subheader={<SettingsHeaderRow generation={route.generation} routeCount={props.routeCount} />}
                open={panels.generateOpen}
                onOpenChange={panels.setGenerateOpen}
                usage="押すと開いたり畳んだりします。ルートを作る条件をここで決め、下の「生成」で作ります。"
              >
                {settingsBody}
              </SectionDisclosure>
            </Tabs>
          </div>

          <div {...panels.touchPanel("routeOutcome")}>
            <SectionDisclosure
              title="ルート結果"
              active={panels.activePanel === "routeOutcome"}
              trailing={
                outcome.actions !== null ? (
                  <div className="flex flex-shrink-0 items-center gap-2">{outcome.actions}</div>
                ) : undefined
              }
              open={panels.outcomeOpen}
              onOpenChange={panels.setOutcomeOpen}
              usage="押すと開いたり畳んだりします。作った候補と、その難所の内訳がここに並びます。"
            >
              {outcome.body}
            </SectionDisclosure>
          </div>
        </>
      )}
    </aside>
  );
}

/**
 * モバイルの地図の下の板。生成の前は「ルート設定」、候補が出たら「ルート結果」の顔で出し、顔の間は見出しの行の
 * 「条件を変える」「‹ 候補へ戻る」で移る。走行中は、帯の「ルート」で出している間だけ出す。
 */
export function MobileRoutePanels(props: RoutePanelsProps) {
  const { panels, isMobile, route, settingsTab, onSettingsTabChange, settingsBody } = props;
  // 候補の顔の見出しの行が収まりきらない間は、中の文字を添えたボタンを詰める。
  const crampedRef = useCramped<HTMLDivElement>();
  if (!isMobile || !panels.panelsShown) return null;
  const sheetProps = { level: panels.sheetLevel, onLevelChange: panels.setSheetLevel };
  if (panels.mobileFace === "routeSettings") {
    const backToOutcome = route.results.routes.length > 0 && (
      <Button
        usage="作った候補の一覧へ戻ります。"
        variant="ghost"
        className="self-start"
        onClick={() => panels.setMobileFace("routeOutcome")}
      >
        ‹ 候補へ戻る
      </Button>
    );
    // 条件の顔（基本のタブ）は「ルートを作る」を本文の下に貼り付けるので、見出しには戻る口だけを置く。ほかのタブは「詳しい条件」から開く。
    const header =
      settingsTab === "generate" ? (
        backToOutcome || null
      ) : (
        <>
          {backToOutcome}
          <div className="flex min-w-0 items-center justify-between gap-1">
            <SettingsTabsList />
            <RouteCountPicker routeCount={props.routeCount} />
          </div>
        </>
      );
    return (
      <Tabs value={settingsTab} onValueChange={(value) => onSettingsTabChange(value as SettingsTab)}>
        <BottomSheet {...sheetProps} title="ルート設定" header={header}>
          {settingsBody}
        </BottomSheet>
      </Tabs>
    );
  }
  const outcome = outcomeParts(props);
  return (
    <BottomSheet
      {...sheetProps}
      title="ルート結果"
      header={
        // 操作の組が「条件を変える」の横に入らない間は、組ごと次の段の右へ下げる（ボタンは押せる大きさのまま）。
        <div ref={crampedRef} className="group/fit flex min-w-0 flex-wrap items-center justify-between gap-2">
          <Button
            usage="ルートを作る条件へ移ります。いまの候補は残り、あとで戻れます。"
            className="flex-shrink-0 whitespace-nowrap"
            onClick={() => panels.setMobileFace("routeSettings")}
          >
            条件を変える
          </Button>
          {outcome.actions !== null && (
            <div className="ml-auto flex flex-shrink-0 items-center gap-2">{outcome.actions}</div>
          )}
        </div>
      }
    >
      {outcome.body}
    </BottomSheet>
  );
}

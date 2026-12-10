"use client";

import { useState, type ComponentProps, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import BottomSheet, { SHEET_CLOSED_HIDDEN, type SheetLevel } from "@/components/BottomSheet/BottomSheet";
import SectionDisclosure from "@/components/SectionDisclosure/SectionDisclosure";
import { BackButton, Button, EDGE_START } from "@/components/ui/Button/Button";
import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import { Tabs } from "@/components/ui/Tabs/Tabs";
import type { MapTheme } from "@/lib/mapTheme";
import GenerateRouteActions, { RouteCountPicker } from "@/features/route/GenerateRouteActions/GenerateRouteActions";
import type { SettingsTab } from "@/features/route/RouteForm/RouteForm";
import SettingsTabsList from "@/features/route/RouteForm/SettingsTabsList";
import RouteOutcome, { RouteOutcomeDetail } from "@/features/route/RouteOutcome/RouteOutcome";
import RouteOutcomeHeaderActions from "@/features/route/RouteOutcome/RouteOutcomeHeaderActions";
import type { ProfileLayerSelection } from "@/features/route/RouteProfile/useProfileLayers";
import type { useRoutePlanner } from "@/features/route/useRoutePlanner";
import { SpliceActions, SpliceResults, SpliceScreenBar } from "@/features/route/RouteSplicePanel/RouteSplicePanel";
import type { SpliceSessionView } from "@/features/route/useSpliceSession";
import { useCostAxisCatalog } from "@/hooks/useCostAxisCatalog";
import { PANEL_NEUTRAL_ATTRIBUTE, type usePagePanels } from "./usePagePanels";
import { CloseMark, MenuMark } from "@/components/ui/icons/marks";
import { textVariants } from "@/components/ui/Text/Text";

interface RoutePanelsProps {
  panels: ReturnType<typeof usePagePanels>;
  isMobile: boolean;
  navigating: boolean;
  route: ReturnType<typeof useRoutePlanner>;
  /** 一度に作る候補の数（見出しの「生成」の左で選ぶ）。 */
  routeCount: ComponentProps<typeof GenerateRouteActions>["routeCount"];
  profileLayers: ProfileLayerSelection;
  /** 地図の地の明るさ（候補のカードの帯の色の組）。 */
  mapTheme: MapTheme;
  /** 「ルート設定」のタブ。タブ列は見出しの下の行、中身は本文に描くため、両方を囲むここで持つ。 */
  settingsTab: SettingsTab;
  onSettingsTabChange: (tab: SettingsTab) => void;
  /** 「ルート設定」の中身。 */
  settingsBody: ReactNode;
  /** 「走行開始」を押した。無ければボタンを出さない（もう走っている間）。 */
  onRide?: (routeId: string) => void;
}

/** 「ルートの候補」の中身と見出しの操作（デスクトップの区分・モバイルの板の両方）。見出しの操作は候補がある間だけ出す。 */
function outcomeParts({ route, profileLayers, mapTheme, onRide, panels, isMobile }: RoutePanelsProps) {
  const { results, generation, splice } = route;
  return {
    body: (
      <RouteOutcome
        results={results}
        generation={generation}
        splice={splice}
        profileLayers={profileLayers}
        onRide={onRide}
        closed={isMobile && panels.sheetLevel === "closed"}
        mapTheme={mapTheme}
        onOpenDetail={
          isMobile
            ? () => {
                panels.setOutcomeDetail(true);
                panels.setSheetLevel("medium");
              }
            : undefined
        }
      />
    ),
    actions: results.routes.length > 0 ? <RouteOutcomeHeaderActions planner={route} /> : null,
  };
}

/** デスクトップの左のパネル。モバイルの板の顔と同じ区分。 */
export function DesktopRoutePanels(props: RoutePanelsProps) {
  const { panels, isMobile, navigating, route, settingsTab, onSettingsTabChange, settingsBody } = props;
  const t = useTranslations();
  if (isMobile || !panels.panelsShown) return null;
  const outcome = outcomeParts(props);
  // 走行中に出したパネルは、帯の「ルート」で閉じる（畳むボタンを並べない）。開いている間は「ルート設定」の見出しの行の右端に
  // 置き、区分の操作に数えない（押しても「ルートの候補」で選んだ区間を外さない）。
  const sidebarToggle = navigating ? undefined : (
    <Button
      variant={panels.sidebarCollapsed ? undefined : "ghost"}
      size={panels.sidebarCollapsed ? "md" : "close"}
      onClick={panels.toggleSidebar}
      aria-label={panels.sidebarCollapsed ? t("route.panels.open") : t("route.panels.close")}
      className="self-start"
      usage={t("route.panels.toggleUsage")}
      {...{ [PANEL_NEUTRAL_ATTRIBUTE]: "" }}
    >
      {panels.sidebarCollapsed ? <MenuMark /> : <CloseMark />}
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
                title={t("route.settingsTabs.label")}
                active={panels.activePanel === "routeSettings"}
                trailing={sidebarToggle}
                subheader={
                  <SplitRow
                    className="flex-1"
                    start={<SettingsTabsList />}
                    end={<GenerateRouteActions generation={route.generation} routeCount={props.routeCount} />}
                  />
                }
                open={panels.generateOpen}
                onOpenChange={panels.setGenerateOpen}
                usage={t("route.panels.settingsUsage")}
              >
                {settingsBody}
              </SectionDisclosure>
            </Tabs>
          </div>

          <div {...panels.touchPanel("routeOutcome")}>
            <SectionDisclosure
              title={t("route.outcome.list")}
              active={panels.activePanel === "routeOutcome"}
              trailing={
                outcome.actions !== null ? (
                  <div className="flex flex-shrink-0 items-center gap-2">{outcome.actions}</div>
                ) : undefined
              }
              open={panels.outcomeOpen}
              onOpenChange={panels.setOutcomeOpen}
              usage={t("route.panels.outcomeUsage")}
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
 * モバイルの地図の下の板。生成の前は「ルート設定」、候補が出たら「ルートの候補」の顔で出し、顔の間は見出しの行の
 * 「条件を変える」「候補へ戻る」で移る。
 * 走行中は、帯の「ルート」で出している間だけ出す。
 */
export function MobileRoutePanels(props: RoutePanelsProps) {
  const { panels, isMobile, route, settingsTab, onSettingsTabChange, settingsBody } = props;
  const t = useTranslations();
  if (!isMobile || !panels.panelsShown) return null;
  const sheetProps = { level: panels.sheetLevel, onLevelChange: panels.setSheetLevel };
  if (panels.mobileFace === "routeSettings") {
    const backToOutcome = route.results.routes.length > 0 && (
      <SplitRow
        start={
          <BackButton usage={t("route.panels.backToOutcomeUsage")} onClick={() => panels.setMobileFace("routeOutcome")}>
            {t("route.panels.backToOutcomeCount", { count: String(route.results.routes.length) })}
          </BackButton>
        }
      />
    );
    // 条件の顔（基本のタブ）は、候補へ戻る口を見出しに置く（無ければ見出しを持たない）。ほかのタブ（詳しい条件の顔）は「詳しい条件」から
    // 開き、見出しの左の戻る口で条件の顔へ戻る。戻る口が2つ並ばないよう、この顔では候補へ戻る口を出さない。
    const details = settingsTab !== "generate";
    const header = details ? (
      <SplitRow
        start={
          <span className="flex items-center gap-2">
            <BackButton
              usage={t("route.settingsTabs.backToGenerateUsage")}
              onClick={() => onSettingsTabChange("generate")}
            >
              {t("route.settingsTabs.backToGenerate")}
            </BackButton>
            <SettingsTabsList detailsOnly />
          </span>
        }
        end={<RouteCountPicker routeCount={props.routeCount} />}
      />
    ) : (
      backToOutcome || null
    );
    return (
      <Tabs value={settingsTab} onValueChange={(value) => onSettingsTabChange(value as SettingsTab)}>
        <BottomSheet {...sheetProps} title={t("route.settingsTabs.label")} header={header}>
          {settingsBody}
        </BottomSheet>
      </Tabs>
    );
  }
  const { results } = route;
  if (route.splice.panel) return <MobileSpliceSheet panel={route.splice.panel} sameRouteName={results.nameOf} />;
  // 選んだ候補の詳細の顔。地図で区間を押したときも開く（その区間を、区間ごとの負荷で選んだ形で見せる）。地図は見えたままで、
  // 区間ごとの負荷と地図は連動する。
  if (panels.outcomeDetail || results.selectedRouteSegment !== null) {
    return (
      <BottomSheet
        {...sheetProps}
        title={t("route.outcome.list")}
        header={
          <SplitRow
            start={
              <BackButton
                usage={t("route.panels.backToOutcomeUsage")}
                onClick={() => {
                  panels.setOutcomeDetail(false);
                  results.selectSegment(null);
                }}
              >
                {t("route.panels.backToOutcome")}
              </BackButton>
            }
            end={
              results.shownCandidate && (
                <span className={textVariants({ variant: "heading" })}>
                  {results.nameOf(results.shownCandidate.id)}
                </span>
              )
            }
          />
        }
      >
        <div className={`contents ${SHEET_CLOSED_HIDDEN}`}>
          <RouteOutcomeDetail results={results} profileLayers={props.profileLayers} />
        </div>
      </BottomSheet>
    );
  }
  const outcome = outcomeParts(props);
  return (
    <BottomSheet
      {...sheetProps}
      title={t("route.outcome.list")}
      header={
        <SplitRow
          start={
            <Button
              variant="text"
              size="sm"
              className={EDGE_START}
              usage={t("route.panels.changeConditionsUsage")}
              onClick={() => panels.setMobileFace("routeSettings")}
            >
              {t("route.panels.changeConditions")}
            </Button>
          }
          end={outcome.actions}
        />
      }
    >
      {outcome.body}
    </BottomSheet>
  );
}

type SplicePanel = NonNullable<SpliceSessionView["panel"]>;

/**
 * スマホの区間の入れ替えの画面の上の帯。ページの上の帯に替えて出し、下の板（`MobileSpliceSheet`）と対で専用の画面にする。
 */
export function MobileSpliceBar({ panel }: { panel: SplicePanel }) {
  return (
    <header className="flex-shrink-0 border-b border-border bg-surface px-3 py-1">
      <SpliceScreenBar {...panel} headingLevel="h2" />
    </header>
  );
}

/**
 * スマホの区間の入れ替えの画面の下の板。地図を広く残すため小の段で開き、操作の行はどの段でも出し、距離・時間・負荷の表と
 * 要因ごとの差の棒は引き上げた中の段にだけ出す。段は候補の板と分けて持ち、開くたびに小から始める。
 */
function MobileSpliceSheet({
  panel: { sameRouteId, ...panel },
  sameRouteName,
}: {
  panel: SplicePanel;
  sameRouteName: (routeId: string) => string;
}) {
  const t = useTranslations("route.splice");
  const catalog = useCostAxisCatalog();
  const [level, setLevel] = useState<SheetLevel>("small");
  const props = { ...panel, catalog, sameRouteName: sameRouteId === null ? null : sameRouteName(sameRouteId) };
  return (
    <BottomSheet
      level={level}
      onLevelChange={setLevel}
      title={t("heading")}
      header={<SpliceActions {...props} decide="primary" />}
    >
      <div className={`flex flex-col gap-1.5 ${SHEET_CLOSED_HIDDEN}`}>
        <SpliceResults {...props} tableClassName="group-data-[level=small]/sheet:hidden" />
      </div>
    </BottomSheet>
  );
}

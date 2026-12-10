"use client";

import type { ComponentProps, ReactNode } from "react";
import { useTranslations } from "next-intl";
import BottomSheet from "@/components/BottomSheet/BottomSheet";
import SectionDisclosure from "@/components/SectionDisclosure/SectionDisclosure";
import { Button } from "@/components/ui/Button/Button";
import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import { Tabs } from "@/components/ui/Tabs/Tabs";
import type { MapTheme } from "@/lib/mapTheme";
import GenerateRouteActions, { RouteCountPicker } from "@/features/route/GenerateRouteActions/GenerateRouteActions";
import type { SettingsTab } from "@/features/route/RouteForm/RouteForm";
import SettingsTabsList from "@/features/route/RouteForm/SettingsTabsList";
import RouteOutcome, { RouteOutcomeDetail } from "@/features/route/RouteOutcome/RouteOutcome";
import RouteOutcomeHeaderActions from "@/features/route/RouteOutcome/RouteOutcomeHeaderActions";
import PreviousCandidatesBar from "@/features/route/RouteOutcome/PreviousCandidatesBar";
import type { ProfileLayerSelection } from "@/features/route/RouteProfile/useProfileLayers";
import type { useRoutePlanner } from "@/features/route/useRoutePlanner";
import { PANEL_NEUTRAL_ATTRIBUTE, type usePagePanels } from "./usePagePanels";
import { BackMark, CloseMark, MenuMark } from "@/components/ui/icons/marks";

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
              <div className="flex flex-col gap-2">
                <PreviousCandidatesBar previous={route.previous} />
                {outcome.body}
              </div>
            </SectionDisclosure>
          </div>
        </>
      )}
    </aside>
  );
}

/** 板の閉じた段で中身を隠す包み（開いた段では並びに関わらない）。 */
const CLOSED_HIDDEN = "contents group-data-[level=closed]/sheet:hidden";

/**
 * モバイルの地図の下の板。生成の前は「ルート設定」、候補が出たら「ルートの候補」の顔で出し、顔の間は見出しの行の
 * 「条件を変える」「候補へ戻る」で移る。作り直したあとは、どちらの顔でも見出しの上に前の候補へ戻す1行を出す。
 * 走行中は、帯の「ルート」で出している間だけ出す。
 */
export function MobileRoutePanels(props: RoutePanelsProps) {
  const { panels, isMobile, route, settingsTab, onSettingsTabChange, settingsBody } = props;
  const t = useTranslations();
  if (!isMobile || !panels.panelsShown) return null;
  const sheetProps = { level: panels.sheetLevel, onLevelChange: panels.setSheetLevel };
  const previousBar = <PreviousCandidatesBar previous={route.previous} />;
  if (panels.mobileFace === "routeSettings") {
    const backToOutcome = route.results.routes.length > 0 && (
      <SplitRow
        start={
          <Button
            usage={t("route.panels.backToOutcomeUsage")}
            variant="text"
            size="sm"
            edge="start"
            onClick={() => panels.setMobileFace("routeOutcome")}
          >
            <BackMark />
            {t("route.panels.backToOutcomeCount", { count: String(route.results.routes.length) })}
          </Button>
        }
      />
    );
    // 条件の顔（基本のタブ）は、候補へ戻る口を見出しに置く（無ければ見出しを持たない）。ほかのタブ（詳しい条件の顔）は「詳しい条件」から
    // 開き、見出しの左の戻る口で条件の顔へ戻る。戻る口が2つ並ばないよう、この顔では候補へ戻る口を出さない。
    const details = settingsTab !== "generate";
    const header =
      route.previous === null && !backToOutcome && !details ? null : (
        <>
          {previousBar}
          {details ? (
            <SplitRow
              start={
                <span className="flex items-center gap-2">
                  <Button
                    variant="text"
                    size="sm"
                    edge="start"
                    usage={t("route.settingsTabs.backToGenerateUsage")}
                    onClick={() => onSettingsTabChange("generate")}
                  >
                    <BackMark />
                    {t("route.settingsTabs.backToGenerate")}
                  </Button>
                  <SettingsTabsList detailsOnly />
                </span>
              }
              end={<RouteCountPicker routeCount={props.routeCount} />}
            />
          ) : (
            backToOutcome
          )}
        </>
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
  // 選んだ候補の詳細の顔。地図で区間を押したときも開く（その区間を、区間ごとの負荷で選んだ形で見せる）。地図は見えたままで、
  // 区間ごとの負荷と地図は連動する。編集の間は出さない（候補の顔が編集面になる）。
  if ((panels.outcomeDetail || results.selectedRouteSegment !== null) && !route.splice.panel) {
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
                edge="start"
                usage={t("route.panels.backToOutcomeUsage")}
                onClick={() => {
                  panels.setOutcomeDetail(false);
                  results.selectSegment(null);
                }}
              >
                <BackMark />
                {t("route.panels.backToOutcome")}
              </Button>
            }
            end={
              results.shownCandidate && (
                <span className="text-body font-bold">{results.nameOf(results.shownCandidate.id)}</span>
              )
            }
          />
        }
      >
        <div className={CLOSED_HIDDEN}>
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
        <>
          {previousBar}
          <SplitRow
            start={
              <Button
                variant="text"
                size="sm"
                edge="start"
                usage={t("route.panels.changeConditionsUsage")}
                onClick={() => panels.setMobileFace("routeSettings")}
              >
                {t("route.panels.changeConditions")}
              </Button>
            }
            end={outcome.actions}
          />
        </>
      }
    >
      {outcome.body}
    </BottomSheet>
  );
}

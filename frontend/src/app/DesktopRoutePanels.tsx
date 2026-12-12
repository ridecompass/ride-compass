"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/Button/Button";
import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import { Tabs } from "@/components/ui/Tabs/Tabs";
import RouteCountPicker from "@/features/route/GenerateRouteActions/RouteCountPicker";
import type { SettingsTab } from "@/features/route/RouteForm/RouteForm";
import { PANEL_NEUTRAL_ATTRIBUTE, type Panel } from "./usePagePanels";
import { CloseMark, MenuMark } from "@/components/ui/icons/marks";
import { textVariants } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";
import { DetailsHeader, outcomeParts, type RoutePanelsProps } from "./RoutePanels";

/**
 * デスクトップの左の列と、詳細設定の板。列は上から条件（「ルート生成」まで）・候補を流れの順に並べ、詳細設定は「詳細設定 ›」から
 * 地図の上に2枚目の板として開く（列の条件を見たまま決める）。
 */
export function DesktopRoutePanels(props: RoutePanelsProps) {
  const { panels, isMobile, navigating, settingsTab, onSettingsTabChange, conditionsBody, detailsBody } = props;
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
    <>
      <aside className={`app-sidebar${!panels.desktopPanels ? " is-collapsed" : ""}`}>
        {!panels.desktopPanels && sidebarToggle}
        {panels.desktopPanels && (
          <>
            <DesktopSection
              panels={panels}
              panel="routeSettings"
              title={t("route.settingsTabs.label")}
              trailing={sidebarToggle}
            >
              {conditionsBody}
            </DesktopSection>
            <DesktopSection
              panels={panels}
              panel="routeOutcome"
              title={t("route.outcome.list")}
              trailing={outcome.actions}
            >
              {outcome.body}
            </DesktopSection>
          </>
        )}
      </aside>
      {/* 地図の左上の「情報」のボタンを覆わないよう、その下から始める。 */}
      {panels.desktopPanels && (
        <Tabs value={settingsTab} onValueChange={(value) => onSettingsTabChange(value as SettingsTab)} asChild>
          <section
            hidden={settingsTab === "generate"}
            aria-label={t("route.routeForm.details")}
            {...panels.touchPanel("routeSettings")}
            className="group/panel absolute top-(--map-top-left-second) left-[calc(var(--app-sidebar-width)+var(--map-top-left-inset))] z-(--z-map-control) flex max-h-[calc(100%-var(--map-top-left-second)-var(--map-top-left-inset))] w-(--app-sidebar-width) flex-col gap-2 overflow-y-auto rounded-md border border-border bg-surface p-4 shadow-float"
          >
            <DetailsHeader
              onSettingsTabChange={onSettingsTabChange}
              end={<RouteCountPicker routeCount={props.conditions} named />}
            />
            {detailsBody}
          </section>
        </Tabs>
      )}
    </>
  );
}

/**
 * 左の列の区分（「ルート設定」「ルートの候補」）。地図で効いている区分は、包む要素の印（`group/panel` と `data-active`）で上の線と題を
 * 強調色にし、題の読み上げに添える（地図を押した意味が見て分かる）。
 */
function DesktopSection({
  panels,
  panel,
  title,
  trailing,
  children,
}: {
  panels: RoutePanelsProps["panels"];
  panel: Panel;
  title: string;
  trailing?: ReactNode;
  children: ReactNode;
}) {
  const t = useTranslations("common");
  return (
    <section
      {...panels.touchPanel(panel)}
      aria-label={title}
      className="group/panel flex flex-col gap-2 border-t border-border pt-2 data-[active=true]:border-t-2 data-[active=true]:border-accent"
    >
      <SplitRow
        start={
          <h2
            className={cn(textVariants({ variant: "heading" }), "m-0 group-data-[active=true]/panel:text-accent-text")}
            aria-description={panels.activePanel === panel ? t("operatingOnMap") : undefined}
          >
            {title}
          </h2>
        }
        end={trailing}
      />
      {children}
    </section>
  );
}

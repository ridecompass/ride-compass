"use client";

import type { ComponentProps, ReactNode } from "react";
import { useTranslations } from "next-intl";
import BottomSheet from "@/components/BottomSheet/BottomSheet";
import { BackButton, Button, EDGE_START } from "@/components/ui/Button/Button";
import { SplitRow } from "@/components/ui/SplitRow/SplitRow";
import { Tabs } from "@/components/ui/Tabs/Tabs";
import type { LensId } from "@/lib/mapDisplay/routeStyleModes";
import type { MapTheme } from "@/lib/mapTheme";
import RouteCountPicker from "@/features/route/GenerateRouteActions/RouteCountPicker";
import { GenerateSplitButton, type SettingsTab } from "@/features/route/RouteForm/RouteForm";
import SettingsTabsList from "@/features/route/RouteForm/SettingsTabsList";
import RouteOutcome, { RouteOutcomeDetail } from "@/features/route/RouteOutcome/RouteOutcome";
import RouteOutcomeHeaderActions, { ClearRoutesButton } from "@/features/route/RouteOutcome/RouteOutcomeHeaderActions";
import { RideRouteButton } from "@/features/route/RouteCandidateActions/RouteCandidateActions";
import type { ProfileLayerSelection } from "@/features/route/RouteProfile/useProfileLayers";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import type { useRoutePlanner } from "@/features/route/useRoutePlanner";
import { MobileSpliceSheet } from "@/features/route/RouteSplicePanel/RouteSplicePanel";
import { PANEL_NEUTRAL_ATTRIBUTE, type Panel, type usePagePanels } from "./usePagePanels";
import { CloseMark, MenuMark } from "@/components/ui/icons/marks";
import { ChangeConditionsIcon } from "@/components/ui/icons/lucideIcons";
import { textVariants } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";

interface RoutePanelsProps {
  panels: ReturnType<typeof usePagePanels>;
  isMobile: boolean;
  navigating: boolean;
  route: ReturnType<typeof useRoutePlanner>;
  /** 生成の条件（スマホの板の見出しの形の選び手と、詳しい条件の見出しの候補数と、「クリア」で消す地点）。 */
  conditions: ComponentProps<typeof GenerateSplitButton>["conditions"] &
    ComponentProps<typeof RouteCountPicker>["routeCount"] &
    Pick<GenerationConditionsState, "clearPoints">;
  profileLayers: ProfileLayerSelection;
  /** 地図の地の明るさ（候補のカードの帯と道のりのグラフの負荷の帯の色の組）。 */
  mapTheme: MapTheme;
  /** 地図で選んでいる負荷の色分け（道のりのグラフの負荷の帯）。 */
  lens: LensId;
  /** 「ルート設定」の顔（`generate` は条件、ほかは詳しい条件のタブ）。タブ列は見出し、中身は本文に描くため、両方を囲むここで持つ。 */
  settingsTab: SettingsTab;
  onSettingsTabChange: (tab: SettingsTab) => void;
  /** 条件（`features/route/RouteForm/RouteForm.tsx: RouteForm`）。 */
  conditionsBody: ReactNode;
  /** 詳しい条件のタブの中身（`features/route/RouteForm/RouteDetailsForm.tsx: RouteDetailsForm`）。 */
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
function outcomeParts({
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
                  panels.setSheetLevel("medium");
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
 * 詳しい条件の見出し: 1行目に条件へ戻る口と`generate`（スマホの「▼周回｜ルート生成」）、2行目にタブ列と`end`（候補数）を置く。
 */
function DetailsHeader({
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

/**
 * デスクトップの左の列と、詳しい条件の板。列は上から条件（「ルート生成」まで）・候補を流れの順に並べ、詳しい条件は「詳しい条件 ›」から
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
      {/* 閉じている間も隠すだけで残す（「保存済み」の名前の下書きを失わない）。地図の左上の「情報」のボタンを覆わないよう、その下から始める。 */}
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

/**
 * モバイルの地図の下の板。生成の前は「ルート設定」、候補が出たら「ルートの候補」の顔で出し、顔の間は見出しの行の
 * 「条件変更」「候補へ戻る」で移る。候補の顔の見出しの左は「条件変更」と「クリア」で、どちらも流れを前へ戻る操作として並べる。
 * 走行中は、帯の「ルート」で出している間だけ出す。
 */
export function MobileRoutePanels(props: RoutePanelsProps) {
  const { panels, isMobile, route, settingsTab, onSettingsTabChange, conditionsBody, detailsBody } = props;
  const t = useTranslations();
  if (!isMobile || !panels.panelsShown) return null;
  const { results } = route;
  if (panels.spliceScreen) return <MobileSpliceSheet {...panels.spliceScreen} nameOf={results.nameOf} />;
  const sheetProps = { level: panels.sheetLevel, onLevelChange: panels.setSheetLevel };
  if (panels.mobileFace === "routeSettings") {
    const backToOutcome = results.hasRoutes && (
      <BackButton usage={t("route.panels.backToOutcomeUsage")} onClick={() => panels.setMobileFace("routeOutcome")}>
        {t("route.panels.backToOutcomeCount", { count: String(results.routes.length) })}
      </BackButton>
    );
    const generate = <GenerateSplitButton conditions={props.conditions} generation={route.generation} />;
    // どの段でも、一番上の行の右に「▼周回｜ルート生成」を置く。条件の顔は左に候補へ戻る口を置く。詳しい条件の顔は「詳しい条件」から
    // 開き、左の戻る口で条件の顔へ戻る。戻る口が2つ並ばないよう、この顔では候補へ戻る口を出さない。条件は詳しい条件の間も隠すだけで
    // 残す（探しかけの地点の下書きを失わない）。詳しい条件の中身も、条件の顔の間はタブが隠す。
    const details = settingsTab !== "generate";
    return (
      <Tabs value={settingsTab} onValueChange={(value) => onSettingsTabChange(value as SettingsTab)}>
        <BottomSheet
          {...sheetProps}
          title={t("route.settingsTabs.label")}
          header={
            details ? (
              <DetailsHeader
                onSettingsTabChange={onSettingsTabChange}
                generate={generate}
                end={<RouteCountPicker routeCount={props.conditions} named />}
              />
            ) : (
              <SplitRow start={backToOutcome || undefined} end={generate} />
            )
          }
        >
          <div hidden={details}>{conditionsBody}</div>
          {detailsBody}
        </BottomSheet>
      </Tabs>
    );
  }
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
        <div className="contents" hidden={panels.sheetLevel === "closed"}>
          <RouteOutcomeDetail
            results={results}
            profileLayers={props.profileLayers}
            lens={props.lens}
            mapTheme={props.mapTheme}
          />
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
            <>
              <Button
                variant="text"
                size="sm"
                className={EDGE_START}
                usage={t("route.panels.changeConditionsUsage")}
                onClick={() => panels.setMobileFace("routeSettings")}
              >
                <ChangeConditionsIcon />
                {t("route.panels.changeConditions")}
              </Button>
              {outcome.clear}
            </>
          }
          end={outcome.actions}
        />
      }
    >
      {outcome.body}
    </BottomSheet>
  );
}

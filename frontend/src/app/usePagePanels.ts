"use client";

import { useTranslations } from "next-intl";
import { useCallback, useState } from "react";
import type { SheetLevel } from "@/components/BottomSheet/BottomSheet";
import { useStoredState } from "@/hooks/useStoredState";
import type { MapTapMode } from "@/features/map/MapView/mapTapHits";
import type { SettingsTab } from "@/features/route/RouteForm/RouteForm";
import type { RouteOutcomeKind } from "@/features/route/useRouteGeneration";

/** 区分の中に置いても、押して区分の操作に数えない部品に付ける印（`touchPanel`が見る）。 */
export const PANEL_NEUTRAL_ATTRIBUTE = "data-panel-neutral";

const GENERATE_OPEN_STORAGE_KEY = "ridecompass:generate-open";
const OUTCOME_OPEN_STORAGE_KEY = "ridecompass:outcome-open";
const SHEET_LEVEL_STORAGE_KEY = "ridecompass:sheet-level";

/** パネルの区分（モバイルは板の顔、デスクトップは左のパネルの区分）。 */
export type Panel = "routeSettings" | "routeOutcome";

/**
 * 地図を押したときの意味を、効いているパネルから決める（地図を触った副作用で、いま見ていない面の状態が変わらない）。
 * 「ルート設定」の条件タブは地点、編集中は乗り換える区間、ほかは押した物を開く（走行中も同じ）。
 */
export function mapTapModeOf(panel: Panel | null, settingsTab: SettingsTab, editing: boolean): MapTapMode {
  if (editing) return "splice";
  return panel === "routeSettings" && settingsTab === "generate" ? "points" : "open";
}

/**
 * 画面の枠: デスクトップの区分の開閉・モバイルの板の顔と段・地図で効いているパネル。
 * `navigating` は走行モードの間（パネルは帯の「ルート」で出す）。`hasRoutes` は候補が1本でもあるか。
 */
export function usePagePanels({
  navigating,
  isMobile,
  hasRoutes,
}: {
  navigating: boolean;
  isMobile: boolean;
  hasRoutes: boolean;
}) {
  const t = useTranslations("route");
  // デスクトップの区分の開閉。
  const [generateOpen, setGenerateOpen] = useStoredState(
    GENERATE_OPEN_STORAGE_KEY,
    t("panels.stored.generateOpen", { settings: t("settingsTabs.label") }),
    true,
  );
  const [outcomeOpen, setOutcomeOpen] = useStoredState(
    OUTCOME_OPEN_STORAGE_KEY,
    t("panels.stored.outcomeOpen", { outcome: t("outcome.list") }),
    true,
  );
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  // デスクトップで2つの区分を開いているとき、地図で効く区分（最後に触った区分。結果が届いたら「ルートの候補」）。
  const [lastTouchedPanel, setLastTouchedPanel] = useState<Panel>("routeSettings");
  // モバイルの板が見せている顔（条件か候補）と段。段は最後に使ったものを覚え、開き直したときもその段で出す。
  const [chosenFace, setMobileFace] = useState<Panel>("routeSettings");
  // 候補が無い間（全部消した・最初の生成が0件だった）は、候補の顔を選んでいても条件の顔で見せる。
  const mobileFace: Panel = hasRoutes ? chosenFace : "routeSettings";
  // 候補の顔で、選んだ候補の詳細（区間ごとの負荷・注意）を出しているか。新しい候補が届いたら、候補のカードへ戻す。
  const [outcomeDetail, setOutcomeDetail] = useState(false);
  const [sheetLevel, setSheetLevel] = useStoredState<SheetLevel>(
    SHEET_LEVEL_STORAGE_KEY,
    t("panels.stored.sheetLevel"),
    "small",
  );
  // 走行中に帯の「ルート」でパネルを出しているか。走り始めと止めたときに閉じる。
  const [ridePanelOpen, setRidePanelOpen] = useState(false);
  const [wasNavigating, setWasNavigating] = useState(navigating);
  if (navigating !== wasNavigating) {
    setWasNavigating(navigating);
    setRidePanelOpen(false);
  }

  // モバイルの板を候補の顔で見せる。閉じていれば小へ開く（閉じた候補の板は走るボタンだけで、候補のカードが見えない）。
  // 閉じた板を、顔を出すときに小の段まで開く（閉じた段は主役の1行しか出さない）。
  const openClosedSheet = useCallback(
    () => setSheetLevel((level) => (level === "closed" ? "small" : level)),
    [setSheetLevel],
  );
  const showMobileOutcome = useCallback(() => {
    setMobileFace("routeOutcome");
    setOutcomeDetail(false);
    openClosedSheet();
  }, [openClosedSheet]);

  // 生成と乗り換えの結果（候補も失敗も）は「ルートの候補」でしか中身が見えないので、デスクトップは区分を開き、モバイルは候補が
  // 出たら板を候補の顔で見せる。候補0件と失敗は窓で知らせるので、板は条件の顔のまま（直す条件をそのまま見せる）。
  const notifyRouteOutcome = useCallback(
    (outcome: RouteOutcomeKind) => {
      setOutcomeOpen(true);
      setLastTouchedPanel("routeOutcome");
      if (outcome === "fresh") showMobileOutcome();
    },
    [setOutcomeOpen, showMobileOutcome],
  );

  // パネルを出しているか。走行モードの間は、帯の「ルート」で開いている間だけ。
  const panelsShown = !navigating || ridePanelOpen;
  // 地図で効いているパネル（いつも1つ）。モバイルは板の顔。デスクトップは出していて畳んでいない左のパネルの、
  // 開いている区分で、2つとも開いていれば最後に触った区分（畳むと区分の開閉は保ったまま中身が見えなくなる）。走行中に
  // 帯の「ルート」で出したパネルは畳めない。
  const desktopPanels = !isMobile && panelsShown && (navigating || !sidebarCollapsed);
  const activePanel: Panel | null = isMobile
    ? panelsShown
      ? mobileFace
      : null
    : !desktopPanels
      ? null
      : generateOpen && outcomeOpen
        ? lastTouchedPanel
        : generateOpen
          ? "routeSettings"
          : outcomeOpen
            ? "routeOutcome"
            : null;
  // 区分の中を押す・中へ移ると、その区分が地図で効く。効いているかは包む要素の印で見せ、区分のクラスは変えない（変えると中の
  // 部品の見た目の見分けが、押すたびに変わる）。
  // 区分の中に置いても区分の操作に数えない部品（`PANEL_NEUTRAL_ATTRIBUTE`。パネル全体を畳む✕等）は、効いている区分を移さない
  // （移すと、前の区分で地図に出した選択を外してしまう）。
  const touch = (panel: Panel) => (event: { target: EventTarget }) => {
    if (event.target instanceof Element && event.target.closest(`[${PANEL_NEUTRAL_ATTRIBUTE}]`)) return;
    setLastTouchedPanel(panel);
  };
  const touchPanel = (panel: Panel) => ({
    className: "group/panel",
    "data-active": activePanel === panel,
    onPointerDownCapture: touch(panel),
    onFocusCapture: touch(panel),
  });

  // 走りの帯の「ルート」。走行モードのまま、パネルを出し入れする。モバイルの板は候補の顔で出す。
  const toggleRidePanel = () => {
    if (!ridePanelOpen) showMobileOutcome();
    setRidePanelOpen((open) => !open);
  };

  // 「ルート設定」を地図で効く区分にして見せる（地点を置いたあと、置いた地点の行を見せる）。走行中は帯の「ルート」で出す
  // パネルを出す。
  const showRouteSettings = () => {
    setMobileFace("routeSettings");
    openClosedSheet();
    setGenerateOpen(true);
    setLastTouchedPanel("routeSettings");
    setSidebarCollapsed(false);
    if (navigating) setRidePanelOpen(true);
  };

  return {
    notifyRouteOutcome,
    generateOpen,
    setGenerateOpen,
    outcomeOpen,
    setOutcomeOpen,
    sidebarCollapsed,
    toggleSidebar: () => setSidebarCollapsed((v) => !v),
    mobileFace,
    setMobileFace,
    outcomeDetail,
    setOutcomeDetail,
    sheetLevel,
    setSheetLevel,
    toggleRidePanel,
    showRouteSettings,
    panelsShown,
    desktopPanels,
    // 「ルート設定」が画面に見えているか（モバイルは板が条件の顔、デスクトップは出していて畳んでいない左のパネルで
    // その区分を開いている）。地図で効いている区分（`activePanel`）と違い、もう一方の区分を触っても変わらない。
    routeSettingsShown: isMobile ? activePanel === "routeSettings" : desktopPanels && generateOpen,
    activePanel,
    touchPanel,
  };
}

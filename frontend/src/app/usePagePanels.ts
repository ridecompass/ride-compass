"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import type { SheetLevel } from "@/components/BottomSheet/BottomSheet";
import { useStoredState } from "@/hooks/useStoredState";
import { removeStoredValue } from "@/lib/safeStorage";
import type { MapTapMode } from "@/features/map/MapView/mapTapHits";
import type { SpliceSessionView } from "@/features/route/useSpliceSession";
import type { SettingsTab } from "@/features/route/RouteForm/RouteForm";
import type { RouteOutcomeKind } from "@/features/route/useRouteGeneration";

/** 区分の中に置いても、押して区分の操作に数えない部品に付ける印（`touchPanel`が見る）。 */
export const PANEL_NEUTRAL_ATTRIBUTE = "data-panel-neutral";

const SHEET_LEVEL_STORAGE_KEY = "ridecompass:sheet-open";
// 閉じる・小・中の3段で板の段を保存していた鍵。読む者がいないので、読み込みのときに消す。
const RETIRED_SHEET_LEVEL_STORAGE_KEY = "ridecompass:sheet-level";

/** パネルの区分（モバイルは板の顔、デスクトップは左のパネルの区分）。 */
export type Panel = "routeSettings" | "routeOutcome";

/**
 * 地図を押したときの意味を、効いているパネルから決める（地図を触った副作用で、いま見ていない面の状態が変わらない）。
 * 「ルート設定」で条件を出している間（詳細設定の板を開いていない）は地点、編集中はパネルを出している間だけ乗り換える区間を選び
 * 出していない間はルートの線を受けず、ほかはルートの線を開く（走行中も同じ）。
 */
export function mapTapModeOf(panel: Panel | null, settingsTab: SettingsTab, editing: boolean): MapTapMode {
  if (editing) return panel === null ? "none" : "splice";
  return panel === "routeSettings" && settingsTab === "generate" ? "points" : "open";
}

/**
 * 画面の枠: デスクトップの左の列の畳み・モバイルの板の顔と段・地図で効いているパネル。
 * `navigating` は走行モードの間（パネルは帯の「ルート」で出す）。`hasRoutes` は候補が1本でもあるか。`splicePanel` は区間の入れ替えの面（入れ替えていなければ null）。
 */
export function usePagePanels({
  navigating,
  isMobile,
  hasRoutes,
  splicePanel,
}: {
  navigating: boolean;
  isMobile: boolean;
  hasRoutes: boolean;
  splicePanel: SpliceSessionView["panel"];
}) {
  const t = useTranslations("route");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  // 走る前に地図で効く区分。幅によらず1つで、モバイルは板の顔に選んだもの、デスクトップは左の列で最後に触った区分。候補が出たら「ルートの候補」。
  const [chosenPanel, setChosenPanel] = useState<Panel>("routeSettings");
  // モバイルの板の段は最後に使ったものを覚え、開き直したときもその段で出す。
  useEffect(() => removeStoredValue(RETIRED_SHEET_LEVEL_STORAGE_KEY), []);
  const [chosenLevel, setChosenLevel] = useStoredState<SheetLevel>(
    SHEET_LEVEL_STORAGE_KEY,
    t("panels.stored.sheetLevel"),
    "open",
  );
  // 走行中に帯の「ルート」で出すパネルの区分と板の段は、走り始める前のものと別に持つ（走り終えたら、走り始めたときの区分と段へ戻る）。
  const [ridePanel, setRidePanel] = useState<Panel>("routeOutcome");
  const [rideLevel, setRideLevel] = useState<SheetLevel>("open");
  // 走行中に帯の「ルート」でパネルを出しているか。走り始めと止めたときに閉じる。
  const [ridePanelOpen, setRidePanelOpen] = useState(false);
  const [wasNavigating, setWasNavigating] = useState(navigating);
  if (navigating !== wasNavigating) {
    setWasNavigating(navigating);
    setRidePanelOpen(false);
  }
  const choosePanel = navigating ? setRidePanel : setChosenPanel;
  const setSheetLevel = navigating ? setRideLevel : setChosenLevel;
  const sheetLevel = navigating ? rideLevel : chosenLevel;
  // 候補が無い間（全部消した・最初の生成が0件だった）は、候補を選んでいても「ルート設定」を効かせる。
  const shownPanel: Panel = hasRoutes ? (navigating ? ridePanel : chosenPanel) : "routeSettings";

  // 「ルートの候補」を地図で効かせ、モバイルの板を候補の顔で開いて見せる。
  const showOutcome = useCallback(() => {
    choosePanel("routeOutcome");
    setSheetLevel("open");
  }, [choosePanel, setSheetLevel]);

  // 生成と乗り換えの結果が出たら、候補が出たときだけ「ルートの候補」を効かせる。候補0件と失敗では効く区分を変えない（「生成」を
  // 押した「ルート設定」が効いたまま、直す条件を見せて地図で地点を置き直せる）。
  const notifyRouteOutcome = useCallback(
    (outcome: RouteOutcomeKind) => {
      if (outcome === "fresh") showOutcome();
    },
    [showOutcome],
  );

  // パネルを出しているか。走行モードの間は、帯の「ルート」で開いている間だけ。
  const panelsShown = !navigating || ridePanelOpen;
  // 地図で効いているパネル（いつも1つ）。モバイルは板を出している間、デスクトップは左の列を出していて畳んでいない間だけ効く。
  // 走行中に帯の「ルート」で出した列は畳めない。
  const desktopPanels = !isMobile && panelsShown && (navigating || !sidebarCollapsed);
  const activePanel: Panel | null = (isMobile ? panelsShown : desktopPanels) ? shownPanel : null;
  // 区分の中を押す・中へ移ると、その区分が地図で効く。効いているかは包む要素の印で見せ、区分のクラスは変えない（変えると中の
  // 部品の見た目の見分けが、押すたびに変わる）。
  // 区分の中に置いても区分の操作に数えない部品（`PANEL_NEUTRAL_ATTRIBUTE`。パネル全体を畳む✕等）は、効いている区分を移さない
  // （移すと、前の区分で地図に出した選択を外してしまう）。
  const touch = (panel: Panel) => (event: { target: EventTarget }) => {
    if (event.target instanceof Element && event.target.closest(`[${PANEL_NEUTRAL_ATTRIBUTE}]`)) return;
    choosePanel(panel);
  };
  const touchPanel = (panel: Panel) => ({
    className: "group/panel",
    "data-active": activePanel === panel,
    onPointerDownCapture: touch(panel),
    onFocusCapture: touch(panel),
  });

  // 走りの帯の「ルート」。走行モードのまま、パネルを出し入れする。出すときは「ルートの候補」を効かせる。
  const toggleRidePanel = () => {
    if (!ridePanelOpen) showOutcome();
    setRidePanelOpen((open) => !open);
  };

  // 「ルート設定」を地図で効く区分にして見せる（地点を置いたあと、置いた地点の行を見せる）。走行中は帯の「ルート」で出す
  // パネルを出す。
  const showRouteSettings = () => {
    choosePanel("routeSettings");
    setSheetLevel("open");
    setSidebarCollapsed(false);
    if (navigating) setRidePanelOpen(true);
  };

  return {
    notifyRouteOutcome,
    sidebarCollapsed,
    toggleSidebar: () => setSidebarCollapsed((v) => !v),
    shownPanel,
    choosePanel,
    sheetLevel,
    setSheetLevel,
    toggleRidePanel,
    showRouteSettings,
    panelsShown,
    desktopPanels,
    spliceScreen: isMobile && panelsShown ? splicePanel : null,
    activePanel,
    touchPanel,
  };
}

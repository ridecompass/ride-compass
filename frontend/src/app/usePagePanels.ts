"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SheetLevel } from "@/components/BottomSheet/BottomSheet";
import { useStoredState } from "@/hooks/useStoredState";
import type { MapTapMode } from "@/features/map/MapView/mapTapHits";
import type { DetailsTab } from "@/features/route/RouteSettingsPanel/DetailsPicker";
import type { OpenedPopup } from "@/features/map/MapView/useMapPopups";
import type { PlacedAim } from "@/features/map/StreetViewAim/streetViewAim";
import type { RouteEditView } from "@/features/route/useRouteEdit";
import type { RouteOutcomeKind } from "@/features/route/useRouteGeneration";

/** 区分の中に置いても、押して区分の操作に数えない部品に付ける印（`touchPanel`が見る）。 */
export const PANEL_NEUTRAL_ATTRIBUTE = "data-panel-neutral";

const SHEET_LEVEL_STORAGE_KEY = "ridecompass:sheet-open";

/** パネルの区分（モバイルは板の顔、デスクトップは左のパネルの区分）。 */
export type Panel = "routeSettings" | "routeOutcome";

/** 詳細設定の出し方。 */
export type DetailsShown = "closed" | "open";

/**
 * 地図を押したときの意味を、効いているパネルから決める（地図を触った副作用で、いま見ていない面の状態が変わらない）。
 * 走りたい所を描く間（`drawing`）は帯を選ぶだけにする。ルート編集中は、パネルを出している間だけルート編集の候補を選び、
 * 出していない間はルートの線を受けない。ほかは開く（走行中も同じ）。
 */
export function mapTapModeOf(panel: Panel | null, editing: boolean, drawing: boolean): MapTapMode {
  if (drawing) return "band";
  if (editing) return panel === null ? "none" : "edit";
  return "open";
}

/**
 * 道指定で描く間と、描いたものを地図に出すか・地図から描く間に入れるかを決める。ルート編集の間は、その道指定の段だけが描く間で、
 * 「ルート設定」の道指定には入れない（2つの描く間に同時に入らない）。描く間は、効く区分が替わっても描いたものを出し続ける（描きかけを失わない）。
 */
export function bandDrawingOf({
  editing,
  editDrawing,
  conditionsDrawing,
  routeMarksShown,
}: {
  editing: boolean;
  editDrawing: boolean;
  conditionsDrawing: boolean;
  routeMarksShown: boolean;
}) {
  const drawing = editing ? editDrawing : conditionsDrawing;
  return { drawing, enterable: !editing && routeMarksShown, shown: editing || routeMarksShown || drawing };
}

/** ページの画面の状態の初めの値（板の段は端末に覚えるので別に持つ）。 */
const INITIAL_SCREEN = {
  sidebarCollapsed: false,
  /** 走る前に地図で効く区分。モバイルは板の顔に選んだもの、デスクトップは左の列で最後に触った区分。 */
  panel: "routeSettings" as Panel,
  /** 地図の選び（選んだ区間・小窓）の持ち主: 最後に選びが属した区分（`viewOf`の`mapOwner`）。別の区分になると、前の区分の選びを外す。 */
  owner: "routeSettings" as Panel,
  /** スマホの「ルートの候補」の板の段。候補を見比べる間は地図を広く残すよう、候補が出るたびに閉じた段から始める。 */
  outcomeLevel: "closed" as SheetLevel,
  details: "closed" as DetailsShown,
  /** スマホの詳細設定の板の段。出すたびに開いた段から始める。 */
  detailsLevel: "open" as SheetLevel,
  /** スマホの詳細設定で開いているタブ。閉じても覚えておき、開き直したら同じタブから始める。 */
  detailsTab: "burden" as DetailsTab,
  /** PC の詳細設定で「避け方の色で表示」を押しているか（詳細設定を出している間だけ）。 */
  roadsOnMap: false,
  /** 押して開いた地図の小窓。 */
  popup: null as OpenedPopup | null,
  /** Street View を開く地点と向きの矢印（走る前だけ）。 */
  aim: null as PlacedAim | null,
  /** 走行中の画面: 帯の「ルート」で出すパネル・音声案内・ほぼ黒の画面・走行のボタンの休む／止めるの選び・画面を点けたままにできない
   * 知らせを閉じたか。走り出す・止めるたびに初めから。 */
  ride: {
    panel: "routeOutcome" as Panel,
    levels: { routeSettings: "open", routeOutcome: "closed" } as Record<Panel, SheetLevel>,
    open: false,
    voice: false,
    dark: false,
    menu: false,
    wakeNoticeClosed: false,
  },
};
type PageScreen = typeof INITIAL_SCREEN;
type Surroundings = { navigating: boolean; isMobile: boolean; hasRoutes: boolean };

// 詳細設定（と避け方の色で表示した道路）は、出している顔（スマホの区分・左の列・走行中のパネル）を離れる操作で閉じる。
const CLOSED = { details: "closed", roadsOnMap: false } as const;

/** 画面の状態から導く、出している区分と地図で効く区分。描くときと、操作の手続きが次の値を確かめるときの両方で使う。 */
function viewOf(screen: PageScreen, { navigating, isMobile, hasRoutes }: Surroundings) {
  // 候補が無い間（全部消した・最初の生成が0件だった）は、候補を選んでいても「ルート設定」を効かせる。
  const shownPanel: Panel = hasRoutes ? (navigating ? screen.ride.panel : screen.panel) : "routeSettings";
  // パネルを出しているか。走行モードの間は、帯の「ルート」で開いている間だけ。
  const panelsShown = !navigating || screen.ride.open;
  // 地図で効いているパネル（いつも1つ）。モバイルは板を出している間、デスクトップは左の列を出していて畳んでいない間だけ効く。
  // 走行中に帯の「ルート」で出した列は畳めない。
  const desktopPanels = !isMobile && panelsShown && (navigating || !screen.sidebarCollapsed);
  const activePanel: Panel | null = (isMobile ? panelsShown : desktopPanels) ? shownPanel : null;
  // 地図の選びが属す区分。走行中は、帯の「ルート」で出すパネルを閉じている間も、その区分（地図で選んだ区間はそのパネルの作業）。
  const mapOwner: Panel | null = navigating ? shownPanel : activePanel;
  // 詳細設定は「ルート設定」の条件を出している顔（スマホの「ルート設定」の顔、PC の出した左の列）でだけ出す（幅が変わったときも）。
  const detailsReachable = isMobile ? panelsShown && shownPanel === "routeSettings" : desktopPanels;
  const details: DetailsShown = detailsReachable ? screen.details : "closed";
  // 地図の道を避け方の色で塗るか。スマホは、色を見ながら選ぶ道路のタブを開いている間いつも塗る。
  const roadsOnMap = details === "open" && (isMobile ? screen.detailsTab === "roads" : screen.roadsOnMap);
  return { shownPanel, panelsShown, desktopPanels, activePanel, mapOwner, details, roadsOnMap };
}

/** 選んだ区分を入れる差分。走行中は帯の「ルート」で出すパネルの区分、走る前は板の顔・左の列の区分に入れる。 */
function panelChosen(screen: PageScreen, panel: Panel, { navigating }: Surroundings): Partial<PageScreen> {
  return navigating ? { ride: { ...screen.ride, panel } } : { panel };
}

/**
 * 画面の枠: デスクトップの左の列の畳み・モバイルの板の顔と段・地図で効いているパネル・詳細設定・地図の小窓・Street View の矢印・
 * 走行中の画面を、1つの値（`PageScreen`）で持ち、操作の手続きが次の値を作る。
 * `navigating` は走行モードの間（パネルは帯の「ルート」で出す）。`hasRoutes` は候補が1本でもあるか。`editPanel` はルート編集の面
 * （編集していなければ null）。`onSwitch` は地図で効く区分が別の区分へ替わったときに呼ぶ（前の区分で選んだ区間を外す）。
 */
export function usePagePanels({
  navigating,
  isMobile,
  hasRoutes,
  editPanel,
  onSwitch,
}: {
  navigating: boolean;
  isMobile: boolean;
  hasRoutes: boolean;
  editPanel: RouteEditView["panel"];
  onSwitch: () => void;
}) {
  const t = useTranslations("route");
  const [screen, setScreen] = useState(INITIAL_SCREEN);
  // スマホの「ルート設定」の板の段は最後に使ったものを覚え、開き直したときもその段で出す（走行中の段は走りの中だけで持つ）。
  const [chosenLevel, setChosenLevel] = useStoredState<SheetLevel>(
    SHEET_LEVEL_STORAGE_KEY,
    t("panels.stored.sheetLevel"),
    "open",
  );
  // 手続きは非同期の結果（生成の終わり）や地図の出来事からも呼ばれるので、作ったときの値でなく、いまの値を読む。
  // 同じ操作の中で続けて変えたときも次の手続きが前の変更を読むよう、値は書いたときにここへも入れる。
  const latest = useRef({ screen, surroundings: { navigating, isMobile, hasRoutes }, onSwitch });
  useEffect(() => {
    latest.current = { screen, surroundings: { navigating, isMobile, hasRoutes }, onSwitch };
  });
  // 操作ごとに、今の値から次の値を作る。地図の選びが属す区分が別の区分へ替われば、同じ手続きで小窓を閉じ、前の区分の選びを外す。
  // `after`は、周り（走行モード・候補の有無）を変える操作（走り出す・止める・候補が出た）が、その操作のあとの周りを渡す。
  const update = useCallback((next: (current: PageScreen) => Partial<PageScreen>, after?: Partial<Surroundings>) => {
    const { screen: current, surroundings } = latest.current;
    // 属す区分が操作でなく周り（候補の有無・幅）で替わっていたら、それを今の持ち主とする（周りの替わりでは選びを外さない）。
    const owner = viewOf(current, surroundings).mapOwner ?? current.owner;
    const changed = { ...current, ...next(current) };
    const mapOwner = viewOf(changed, { ...surroundings, ...after }).mapOwner;
    const switched = mapOwner !== null && mapOwner !== owner;
    const settled = { ...changed, owner: mapOwner ?? owner, ...(switched ? { popup: null } : {}) };
    latest.current = { ...latest.current, screen: settled };
    setScreen(settled);
    if (switched) latest.current.onSwitch();
  }, []);
  const updateRide = useCallback(
    (patch: Partial<PageScreen["ride"]>) => update((current) => ({ ride: { ...current.ride, ...patch } })),
    [update],
  );
  const { shownPanel, panelsShown, desktopPanels, activePanel, details, roadsOnMap } = viewOf(screen, {
    navigating,
    isMobile,
    hasRoutes,
  });
  let sheetLevel = chosenLevel;
  if (details === "open") sheetLevel = screen.detailsLevel;
  else if (navigating) sheetLevel = screen.ride.levels[shownPanel];
  else if (shownPanel === "routeOutcome") sheetLevel = screen.outcomeLevel;

  // 出している顔の板の段を変える。
  const setSheetLevel = useCallback(
    (level: SheetLevel) => {
      const { screen: current, surroundings } = latest.current;
      const { shownPanel, details } = viewOf(current, surroundings);
      if (surroundings.isMobile && details === "open") update(() => ({ detailsLevel: level }));
      else if (surroundings.navigating) updateRide({ levels: { ...current.ride.levels, [shownPanel]: level } });
      else if (shownPanel === "routeOutcome") update(() => ({ outcomeLevel: level }));
      else setChosenLevel(level);
    },
    [update, updateRide, setChosenLevel],
  );
  // 出している区分を選び直す。替わるときだけ、スマホは顔が替わるので詳細設定を閉じる。
  const choosePanel = useCallback(
    (panel: Panel) => {
      const { screen: current, surroundings } = latest.current;
      if (panel === viewOf(current, surroundings).shownPanel) return;
      update((current) => ({ ...panelChosen(current, panel, surroundings), ...(surroundings.isMobile ? CLOSED : {}) }));
    },
    [update],
  );
  const showDetails = (details: DetailsShown) =>
    update(() => (details === "closed" ? CLOSED : { details, detailsLevel: "open" }));

  // 区分の中を押す・中へ移ると、その区分が地図で効く。効いているかは包む要素の印で見せ、区分のクラスは変えない（変えると中の
  // 部品の見た目の見分けが、押すたびに変わる）。
  // 区分の中に置いても区分の操作に数えない部品（`PANEL_NEUTRAL_ATTRIBUTE`。パネル全体を畳む✕等）は、効いている区分を移さない
  // （移すと、前の区分で地図に出した選択を外してしまう）。
  const touch = (panel: Panel) => (event: { target: EventTarget }) => {
    if (event.target instanceof Element && event.target.closest(`[${PANEL_NEUTRAL_ATTRIBUTE}]`)) return;
    choosePanel(panel);
  };

  return {
    screen,
    updateRide,
    // 走り出す・止める（走行中の画面は初めから。走り出すと Street View の矢印もしまう）。
    rideBegan: () =>
      update(() => ({ ...CLOSED, popup: null, aim: null, ride: INITIAL_SCREEN.ride }), { navigating: true }),
    rideEnded: () => update(() => ({ ...CLOSED, popup: null, ride: INITIAL_SCREEN.ride }), { navigating: false }),
    showDetails,
    showDetailsTab: (detailsTab: DetailsTab) => update(() => ({ detailsTab })),
    // 地図の一覧の操作で表示を外すと、スマホは道路のタブを開いた詳細設定を閉じる（色の出ない地図の下に残さない）。
    pressRoadsOnMap: (pressed: boolean) =>
      update((current) => {
        const { surroundings } = latest.current;
        return surroundings.isMobile && viewOf(current, surroundings).roadsOnMap && !pressed
          ? CLOSED
          : { roadsOnMap: pressed };
      }),
    openPopup: (popup: OpenedPopup | null) => update(() => ({ popup })),
    placeAim: (aim: PlacedAim | null) => update(() => ({ aim })),
    // 生成と編集の結果が出たら、候補が出たときだけ「ルートの候補」を効かせる。候補0件と失敗では効く区分を変えない（「生成」を
    // 押した「ルート設定」が効いたまま、直す条件を見せて地図で地点を置き直せる）。モバイルの板は候補の顔の閉じた段で見せる。
    // 区分が替わるかは、出たあとの周り（候補がある）で決める（出た直後は、まだ候補の無い周りしか読めない）。選んだ区分が前から
    // 「ルートの候補」でも（候補を消したあとの条件の顔から作った）、出している顔は替わるので、選んだ区分を見て止めずに、1回の更新で
    // 詳細設定と小窓を閉じる。
    notifyRouteOutcome: (outcome: RouteOutcomeKind) => {
      if (outcome !== "fresh") return;
      const { surroundings } = latest.current;
      update(
        (current) => {
          const chosen = panelChosen(current, "routeOutcome", surroundings);
          const ride = chosen.ride ?? current.ride;
          return {
            ...chosen,
            ...(surroundings.isMobile ? CLOSED : {}),
            outcomeLevel: "closed",
            ride: { ...ride, levels: { ...ride.levels, routeOutcome: "closed" } },
          };
        },
        { hasRoutes: true },
      );
    },
    sidebarCollapsed: screen.sidebarCollapsed,
    toggleSidebar: () => update((current) => ({ ...CLOSED, sidebarCollapsed: !current.sidebarCollapsed })),
    shownPanel,
    choosePanel,
    sheetLevel,
    setSheetLevel,
    // 走りの帯の「ルート」。走行モードのまま、パネルを出し入れする。出すときは「ルートの候補」を効かせる。
    toggleRidePanel: () => {
      if (!latest.current.screen.ride.open) choosePanel("routeOutcome");
      update(({ ride }) => ({
        ...CLOSED,
        ride: { ...ride, levels: INITIAL_SCREEN.ride.levels, open: !ride.open },
      }));
    },
    // 「ルート設定」を地図で効く区分にして見せる（地点を置いたあと、置いた地点の行を見せる）。走行中は帯の「ルート」で出す
    // パネルを出す。`next`を渡せば詳細設定をその出し方にする。
    showRouteSettings: (next?: DetailsShown) => {
      choosePanel("routeSettings");
      // 段は出している顔のものを変えるので、詳細設定の出し方を先に決める。
      if (next) showDetails(next);
      setSheetLevel("open");
      if (latest.current.surroundings.navigating) updateRide({ open: true });
      update(() => ({ sidebarCollapsed: false }));
    },
    panelsShown,
    desktopPanels,
    editScreen: isMobile && panelsShown ? editPanel : null,
    activePanel,
    // 地図にルート設定の印（地点のピン・走りたい所の帯）を出すか。ルート設定を出している間で、畳んでも出す（設定しながら地図を
    // 広げても、置いた所が見える）。候補を見ている間と、走行中にパネルを閉じている間は出さない。
    routeMarksShown: panelsShown && shownPanel === "routeSettings",
    touchPanel: (panel: Panel) => ({
      className: "group/panel",
      "data-active": activePanel === panel,
      onPointerDownCapture: touch(panel),
      onFocusCapture: touch(panel),
    }),
    details,
    detailsTab: screen.detailsTab,
    roadsOnMap,
  };
}

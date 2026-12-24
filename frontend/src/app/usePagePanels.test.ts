/**
 * `app/usePagePanels.ts`——ページの画面の状態のうち、走り出す・止めるときに初めへ戻すもの。
 *
 * 見ること: 走り出すと Street View の矢印をしまい、走り出す・止めるたびに走行中の画面（帯の「ルート」で出したパネル・音声案内・ほぼ黒の画面）を初めに戻すこと。
 *
 * 地図の選びが属す区分が別になると、どの操作（選び直す・走り出す・止める・候補が出た・非同期の結果）でも前の区分の選びを外すこと。
 *
 * 幅や候補の有無が変わっても、スマホの道路の避け方だけの板を地図の色と一緒に出し入れし、板の段の操作が出している板に効くこと。
 *
 * ここで見ないもの: 区分の選び直しで詳細設定と小窓を閉じることと、止めたあとの板は、ページのテスト（`app/page.mobile.test.tsx`・`app/page.map.test.tsx`）が見る。
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { usePagePanels } from "./usePagePanels";

afterEach(() => localStorage.clear());

describe("usePagePanels", () => {
  it("走り出すと矢印をしまい、走り出す・止めるたびに走行中の画面を初めに戻す", () => {
    const aim = { lngLat: [139.7, 35.7] as [number, number], headingDeg: 0, road: null };
    // 矢印は、走り出すとしまい、止めてもしまわない。
    for (const [name, navigating, operate, aimAfter] of [
      ["走り出す", true, (p: ReturnType<typeof usePagePanels>) => p.rideBegan(), null],
      ["止める", false, (p: ReturnType<typeof usePagePanels>) => p.rideEnded(), aim],
    ] as const) {
      const hook = renderHook(
        (riding: boolean) =>
          usePagePanels({ navigating: riding, isMobile: true, hasRoutes: true, splicePanel: null, onSwitch: () => {} }),
        { initialProps: !navigating },
      );
      const panels = () => hook.result.current;
      const initialRide = panels().screen.ride;
      act(() => {
        panels().placeAim(aim);
        panels().updateRide({
          panel: "routeSettings",
          levels: { routeSettings: "closed", routeOutcome: "open" },
          open: true,
          voice: true,
          dark: true,
          menu: true,
          wakeNoticeClosed: true,
        });
      });
      act(() => operate(panels()));
      hook.rerender(navigating);
      expect(panels().screen.ride, name).toEqual(initialRide);
      expect(panels().screen.aim, name).toEqual(aimAfter);
    }
  });

  it("地図の選びが属す区分が前と別になると、どの操作でも前の区分の選びを外し、手続きは作ったときでなく今の区分と比べる", () => {
    const onSwitch = vi.fn();
    const hook = renderHook(
      (riding: boolean) =>
        usePagePanels({ navigating: riding, isMobile: false, hasRoutes: true, splicePanel: null, onSwitch }),
      { initialProps: false },
    );
    const panels = () => hook.result.current;
    // 生成を始めたときの手続き（「ルートの候補」が効いていた）を、区分を選び直したあとに呼ぶ。
    act(() => panels().choosePanel("routeOutcome"));
    const atStart = panels();
    act(() => panels().choosePanel("routeSettings"));
    act(() => atStart.notifyRouteOutcome("fresh"));
    expect([panels().activePanel, onSwitch.mock.calls.length]).toEqual(["routeOutcome", 3]);

    // 走行中に帯の「ルート」で出したパネル（「ルートの候補」）から、止めて「ルート設定」へ戻る。
    // 走り出すと、地図の選びは走行中のパネルの区分に属し、パネルを閉じたまま選んだ区間はパネルを出しても外さない。
    act(() => panels().choosePanel("routeSettings"));
    act(() => panels().rideBegan());
    hook.rerender(true);
    expect(onSwitch.mock.calls.length).toBe(5);
    act(() => panels().toggleRidePanel());
    expect([panels().activePanel, onSwitch.mock.calls.length]).toEqual(["routeOutcome", 5]);
    act(() => panels().rideEnded());
    hook.rerender(false);
    expect([panels().activePanel, onSwitch.mock.calls.length]).toEqual(["routeSettings", 6]);
  });

  it("初めて候補が出ると、「ルート設定」の間に開いた小窓を閉じて選びを外す", () => {
    const onSwitch = vi.fn();
    const hook = renderHook(
      (hasRoutes: boolean) =>
        usePagePanels({ navigating: false, isMobile: false, hasRoutes, splicePanel: null, onSwitch }),
      { initialProps: false },
    );
    const panels = () => hook.result.current;
    act(() => panels().openPopup({ kind: "spot", lngLat: [139.7, 35.7], shape: [[139.7, 35.7]], segment: null }));
    // 生成の終わりは、候補を入れたのと同じ流れで知らせる（まだ候補の無い描画のまま）。
    act(() => panels().notifyRouteOutcome("fresh"));
    hook.rerender(true);
    expect([panels().activePanel, panels().screen.popup, onSwitch.mock.calls.length]).toEqual([
      "routeOutcome",
      null,
      1,
    ]);
  });

  it("スマホの道路の避け方だけの板は、PC の幅で避け方の色を外したあとスマホの幅に戻しても、色の無い地図の下に残らない", () => {
    const hook = renderHook(
      (isMobile: boolean) =>
        usePagePanels({ navigating: false, isMobile, hasRoutes: false, splicePanel: null, onSwitch: () => {} }),
      { initialProps: true },
    );
    const panels = () => hook.result.current;
    act(() => panels().showDetails("map"));
    hook.rerender(false);
    expect(panels().roadsOnMap).toBe(true);
    act(() => panels().pressRoadsOnMap(false));
    expect([panels().details, panels().roadsOnMap]).toEqual(["open", false]);
    hook.rerender(true);
    expect([panels().details, panels().roadsOnMap]).toEqual(["open", false]);
  });

  it("道路の避け方だけの板を出している間に候補が出ても、候補の板をつまみで開ける", () => {
    const hook = renderHook(
      (hasRoutes: boolean) =>
        usePagePanels({ navigating: false, isMobile: true, hasRoutes, splicePanel: null, onSwitch: () => {} }),
      { initialProps: true },
    );
    const panels = () => hook.result.current;
    // 候補を見ていて全部消すと、選んだ区分は「ルートの候補」のまま条件の顔が出る。
    act(() => panels().choosePanel("routeOutcome"));
    hook.rerender(false);
    act(() => panels().showDetails("map"));
    act(() => panels().notifyRouteOutcome("fresh"));
    hook.rerender(true);
    expect([panels().shownPanel, panels().sheetLevel, panels().roadsOnMap]).toEqual(["routeOutcome", "closed", false]);
    act(() => panels().setSheetLevel("open"));
    expect(panels().sheetLevel).toBe("open");
  });
});

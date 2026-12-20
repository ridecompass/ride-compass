/**
 * `app/usePagePanels.ts`——ページの画面の状態のうち、走り出す・止めるときに初めへ戻すもの。
 *
 * 見ること: 走り出すと Street View の矢印をしまい、走り出す・止めるたびに走行中の画面（帯の「ルート」で出したパネル・音声案内・ほぼ黒の画面）を初めに戻すこと。
 *
 * 地図で効く区分が別になると、どの操作（選び直す・走行中のパネルを出す・止める・非同期の結果）でも前の区分の選びを外すこと。
 *
 * ここで見ないもの: 区分の選び直しで詳細設定と小窓を閉じることと、止めたあとの板は、ページのテスト（`app/page.mobile.test.tsx`・`app/page.map.test.tsx`）が見る。
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { usePagePanels } from "./usePagePanels";

afterEach(() => localStorage.clear());

describe("usePagePanels", () => {
  it("走り出すと矢印をしまい、走り出す・止めるたびに走行中の画面を初めに戻す", () => {
    for (const [name, navigating, operate] of [
      ["走り出す", true, (p: ReturnType<typeof usePagePanels>) => p.rideBegan()],
      ["止める", false, (p: ReturnType<typeof usePagePanels>) => p.rideEnded()],
    ] as const) {
      const hook = renderHook(
        (riding: boolean) =>
          usePagePanels({ navigating: riding, isMobile: true, hasRoutes: true, splicePanel: null, onSwitch: () => {} }),
        { initialProps: !navigating },
      );
      const panels = () => hook.result.current;
      const initialRide = panels().screen.ride;
      act(() => {
        panels().placeAim({ lngLat: [139.7, 35.7], headingDeg: 0, road: null });
        panels().updateRide({ panel: "routeSettings", level: "closed", open: true, voice: true, dark: true });
      });
      act(() => operate(panels()));
      hook.rerender(navigating);
      expect(panels().screen.ride, name).toEqual(initialRide);
      if (navigating) expect(panels().screen.aim, name).toBeNull();
    }
  });

  it("地図で効く区分が前に効いた区分と別になると、どの操作でも前の区分の選びを外し、手続きは作ったときでなく今の区分と比べる", () => {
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
    act(() => panels().choosePanel("routeSettings"));
    act(() => panels().rideBegan());
    hook.rerender(true);
    act(() => panels().toggleRidePanel());
    expect([panels().activePanel, onSwitch.mock.calls.length]).toEqual(["routeOutcome", 5]);
    act(() => panels().rideEnded());
    hook.rerender(false);
    expect([panels().activePanel, onSwitch.mock.calls.length]).toEqual(["routeSettings", 6]);
  });
});

/**
 * `app/usePagePanels.ts`——ページの画面の状態のうち、走り出す・止めるときに初めへ戻すもの。
 *
 * 見ること: 走り出すと Street View の矢印をしまい、走り出す・止めるたびに走行中の画面（帯の「ルート」で出したパネル・音声案内・ほぼ黒の画面）を初めに戻すこと。
 *
 * ここで見ないもの: 区分の選び直しで詳細設定・小窓・地図の選びを閉じることと、止めたあとの板は、ページのテスト（`app/page.mobile.test.tsx`・`app/page.map.test.tsx`）が見る。
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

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
});

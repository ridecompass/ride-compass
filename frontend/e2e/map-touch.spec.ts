import type { Page } from "@playwright/test";
import { expect, test } from "./test";
import { MAIN_MAP_CANVAS, MOBILE_VIEWPORT, featurePoint, generateRoutes, openMobileApp } from "./fixtures";
import { pinchOpen } from "./componentScans";
import { TAP_CONFIRM_MS } from "@/features/map/MapView/tapConfirm";

// 地図の上で始めたピンチは、ページではなく地図を拡大する（パターン4 観点2）。地図のcanvas以外の部品から
// 始めたピンチがページを拡大しないことは、全状態の走査（all-states.spec.ts）がモバイル幅の全部品で見る。
// touch-actionはタッチの始点の要素と祖先で決まり、計算後のCSSの値を読むだけでは効いているかが分からないので、
// 実際に2本指のタッチを送って見る。
test.describe("タッチ端末", () => {
  test.use({ viewport: MOBILE_VIEWPORT, isMobile: true, hasTouch: true });

  test("地図の上で始めたピンチは、ページではなく地図を拡大する", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "2本指のタッチはCDP（Chromiumだけの口）でしか送れない");
    await openMobileApp(page);
    const zoom = () => page.evaluate(() => window.__liveMap().getZoom());

    // 指を置く所は地図が止まってから選ぶ（動いている間は地点の印が指の下へ来うる）。指が触れる要素は置いた点で
    // 決まるので、置く2点（pinchOpenの中心から左右2px）と、開いた先の幅がcanvasの上に収まる点で始める。
    await expect
      .poll(() => page.evaluate(() => !window.__liveMap().isMoving() && window.__liveMap().loaded()), {
        timeout: 15_000,
      })
      .toBe(true);
    const zoomBefore = await zoom();
    const point = await freeCanvasPoint(page, [
      [-80, 0],
      [-2, 0],
      [2, 0],
      [80, 0],
    ]);
    const client = await page.context().newCDPSession(page);
    await pinchOpen(client, point.x, point.y);
    await expect.poll(zoom, { timeout: 5000 }).toBeGreaterThan(zoomBefore);
    expect(await page.evaluate(() => window.visualViewport?.scale ?? 1)).toBe(1);
  });

  // 押せる物の上のダブルタップは、1回目で小窓を開いたり地図を寄せたりすると、MapLibre がタップの数えを捨てて拡大にならない
  // （パターン4 観点2）。拡大を MapLibre のタップの数えだけで見るため、ブラウザが指のタップから互換で出す dblclick は止める
  // （止めないと、数えを捨てても dblclick の拡大が通ってしまう）。
  test("選んだルートの区間の上でダブルタップすると、小窓を開かずに地図を拡大する", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "指のタッチはCDP（Chromiumだけの口）でしか送れない");
    await openMobileApp(page);
    await generateRoutes(page);
    await expect
      .poll(() => page.evaluate(() => !window.__liveMap().isMoving() && window.__liveMap().loaded()), {
        timeout: 15_000,
      })
      .toBe(true);
    await page.evaluate(() =>
      window.addEventListener("dblclick", (event) => event.stopImmediatePropagation(), { capture: true }),
    );
    const point = await featurePoint(page, "routeSegment");
    const zoomBefore = await page.evaluate(() => window.__liveMap().getZoom());
    const client = await page.context().newCDPSession(page);
    // 間に待ちを置かない。待つ命令は混んだ機械で延び、2回のタップがダブルタップと数えられる間を超える。
    for (let tap = 0; tap < 2; tap++) {
      await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
      await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }
    await expect
      .poll(() => page.evaluate(() => window.__liveMap().getZoom()), { timeout: 5000 })
      .toBeGreaterThan(zoomBefore + 0.5);
    // 1回目のタップを受ける時が過ぎてから、小窓が無いことを見る。
    await page.waitForTimeout(TAP_CONFIRM_MS);
    await expect(page.locator(".maplibregl-popup")).toHaveCount(0);
  });
});

/** 地図のcanvasの上で、指を置く位置（点からのずれ`reach`の全部）がほかの部品に覆われない点を、中央から縦に探す。 */
async function freeCanvasPoint(
  page: Page,
  reach: readonly (readonly [number, number])[],
): Promise<{ x: number; y: number }> {
  const point = await page.evaluate(
    ({ reach, selector }) => {
      const canvas = document.querySelector(selector);
      const box = canvas?.getBoundingClientRect();
      if (!canvas || !box) return null;
      for (let dy = 0; dy < box.height / 2; dy += 8) {
        for (const y of [box.top + box.height / 2 + dy, box.top + box.height / 2 - dy]) {
          const x = box.left + box.width / 2;
          if (reach.every(([rx, ry]) => document.elementFromPoint(x + rx, y + ry) === canvas)) return { x, y };
        }
      }
      return null;
    },
    { reach, selector: MAIN_MAP_CANVAS },
  );
  expect(point, "指を置ける地図の点が無い").not.toBeNull();
  return point!;
}

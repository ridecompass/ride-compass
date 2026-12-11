import { expect, test } from "@playwright/test";
import { translate } from "@/i18n/config";
import {
  MOBILE_VIEWPORT,
  doneJobFixture,
  expandMobileSheet,
  generateRoutes,
  openMobileApp,
  routeGenerateResponseFixture,
} from "./fixtures";

/** 区間ごとの負荷の図の名前。開くボタン（後ろに「›」）と図の目盛り（後ろに今の地点）は、名前がこれで始まる。 */
const DIFFICULTY_CHART = translate("route.difficulty.chart");
const STARTS_WITH_DIFFICULTY_CHART = new RegExp(`^${DIFFICULTY_CHART}`);
const SHOW_SEGMENT = translate("route.segment.showOnMap");

// 生成した「ルートの候補」の、地図とグラフの置き方（パターン4 観点1〜3）。地図で押した区間の小窓は`e2e/segment-popup.spec.ts`が見る。

// 観点1（収まる）: 生成したルートを地図へ収めると、地図の下の「ルートの候補」の板に隠れず、その上の見えている所に描かれる。
// 地図がどこまで覆われているかは実寸でしか決まらない（板の高さは画面の高さの割合で決まる）。
// ルートは南北に長くする。東西に長いと幅で倍率が決まり、覆う物を避けなくても地図の中ほどの細い帯に収まってしまう。
const NORTH_SOUTH_ROUTE: [number, number][] = [
  [139.7387, 35.74],
  [139.74, 35.78],
  [139.7387, 35.74],
];

test("モバイル: 生成したルートを地図へ収めると、「ルートの候補」の板にも画面の外にも出ずに描かれる", async ({
  page,
}) => {
  const generated = routeGenerateResponseFixture();
  const routes = generated.routes.map((route) => ({
    ...route,
    geometry: { type: "LineString" as const, coordinates: NORTH_SOUTH_ROUTE },
  }));
  await openMobileApp(page, {
    routes: (page) =>
      page.route("**/api/routes/generate/*", (route) =>
        route.fulfill({ json: doneJobFixture({ ...generated, routes }) }),
      ),
  });
  const sheet = await generateRoutes(page);

  // 収める動きが終わって地図が止まってから読む。
  await expect
    .poll(() => page.evaluate(() => !window.__liveMap().isMoving() && window.__liveMap().loaded()), { timeout: 15_000 })
    .toBe(true);
  const sheetBox = await sheet.boundingBox();
  expect(sheetBox).not.toBeNull();
  const onScreen = await page.evaluate((points) => {
    const map = window.__liveMap();
    const box = map.getCanvas().getBoundingClientRect();
    return points.map(([lng, lat]) => {
      const { x, y } = map.project([lng, lat]);
      return { x: Math.round(box.left + x), y: Math.round(box.top + y) };
    });
  }, NORTH_SOUTH_ROUTE);
  const sheetTop = sheetBox?.y ?? 0;
  expect(onScreen.filter(({ x, y }) => x < 0 || x > MOBILE_VIEWPORT.width || y < 0 || y > sheetTop)).toEqual([]);
});

// 観点1（収まる）: 標高グラフの中身（棒）は、結果の板では図の名前と切り替えに隠れず、走行中の図は画面に収まる。
// 「走行開始」は板からはみ出さない。重なりと収まりは実寸でしか決まらない。
test("モバイル: 標高グラフの中身は名前と切り替えに隠れず、走るボタンは板に収まり、走行中の図は画面に収まる", async ({
  page,
}) => {
  await openMobileApp(page);
  const sheet = await generateRoutes(page);
  await expandMobileSheet(sheet);
  const sheetBox = (await sheet.boundingBox())!;
  const ride = sheet.getByRole("button", { name: translate("route.candidate.ride") });
  const rideBox = (await ride.boundingBox())!;
  expect(rideBox.x + rideBox.width).toBeLessThanOrEqual(sheetBox.x + sheetBox.width);

  // スマホのグラフは、候補の顔の「区間ごとの負荷 ›」で開く詳細の顔にある。
  await sheet.getByRole("button", { name: STARTS_WITH_DIFFICULTY_CHART }).click();
  const resultGraph = (await sheet.getByRole("slider", { name: STARTS_WITH_DIFFICULTY_CHART }).boundingBox())!;
  const resultTabs = (await sheet.getByRole("tablist", { name: translate("route.profile.tabs") }).boundingBox())!;
  const band = sheet.getByText(DIFFICULTY_CHART, { exact: true });
  const bandBox = (await band.boundingBox())!;
  const name = (await band.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const { x, width } = range.getBoundingClientRect();
    return { x, width };
  }))!;
  // 名前と切り替えは図の下の段で重ならず、中身（棒）はどちらにも隠れない。
  expect(name.x + name.width).toBeLessThan(resultTabs.x);
  expect(bandBox.y).toBeGreaterThanOrEqual(resultGraph.y + resultGraph.height);
  expect(resultTabs.y).toBeGreaterThanOrEqual(resultGraph.y + resultGraph.height);

  await sheet.getByRole("button", { name: translate("route.panels.backToOutcome") }).click();
  await ride.click();
  const rideGraph = (await page
    .getByRole("region", { name: translate("ride.bottom.profile") })
    .getByRole("slider", { name: STARTS_WITH_DIFFICULTY_CHART })
    .boundingBox())!;
  expect(rideGraph.y + rideGraph.height).toBeLessThanOrEqual(MOBILE_VIEWPORT.height);
});

// グラフの上から縦になぞると板の本文が動き、横になぞると地点を選ぶ（観点2）。板は中身の高さで画面の6割まで伸び、試しの中身は
// それより低いので、上限が中身より低くなる低さの画面で開き、本文に送る分を作る。
// touch-actionはタッチの始点の要素と祖先で決まり、計算後のCSSの値を読むだけでは効いているかが分からないので、
// 実際に1本指のタッチを送って見る。
test.describe("タッチ端末", () => {
  test.use({ viewport: MOBILE_VIEWPORT, isMobile: true, hasTouch: true });

  test("モバイル: 「ルートの候補」のグラフの上の縦のなぞりで本文が動き、横のなぞりで地点を選ぶ", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "1本指のタッチの列はCDP（Chromiumだけの口）でしか送れない");
    await openMobileApp(page);
    await page.setViewportSize({ ...MOBILE_VIEWPORT, height: 320 });
    const sheet = await generateRoutes(page);
    await expandMobileSheet(sheet);
    await sheet.getByRole("button", { name: STARTS_WITH_DIFFICULTY_CHART }).click();
    const graph = sheet.getByRole("slider", { name: STARTS_WITH_DIFFICULTY_CHART });

    const scrollBody = (to?: number) =>
      sheet.evaluate((root, to) => {
        const body = Array.from(root.querySelectorAll<HTMLElement>("*")).find(
          (el) => getComputedStyle(el).overflowY === "auto",
        );
        if (body && to !== undefined) body.scrollTop = to;
        return body?.scrollTop ?? -1;
      }, to);
    const scrollTopOfBody = () => scrollBody();
    // 本文を下端まで送る（グラフは見えたまま）。
    const scrolled = await scrollBody(Number.MAX_SAFE_INTEGER);
    await expect(graph).toBeInViewport();
    expect(scrolled).toBeGreaterThan(0);

    const client = await page.context().newCDPSession(page);
    const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...from, id: 1 }] });
      for (let step = 1; step <= 10; step += 1) {
        const point = { x: from.x + ((to.x - from.x) * step) / 10, y: from.y + ((to.y - from.y) * step) / 10 };
        await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ ...point, id: 1 }] });
      }
      await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    const graphBox = (await graph.boundingBox())!;
    const center = { x: graphBox.x + graphBox.width / 2, y: graphBox.y + graphBox.height / 2 };

    await drag(center, { x: center.x, y: center.y + 120 });
    await expect.poll(scrollTopOfBody).toBeLessThan(scrolled);
    await expect(sheet.getByRole("button", { name: SHOW_SEGMENT })).toHaveCount(0);

    await graph.scrollIntoViewIfNeeded();
    const moved = (await graph.boundingBox())!;
    const row = moved.y + moved.height / 2;
    await drag({ x: moved.x + moved.width * 0.2, y: row }, { x: moved.x + moved.width * 0.6, y: row });
    await expect(sheet.getByRole("button", { name: SHOW_SEGMENT })).toBeVisible();
  });
});

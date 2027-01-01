import { expect, test } from "./test";
import { translate } from "@/i18n/config";
import { TWO_COST_AXES } from "@/testing/costAxes";
import { moved } from "@/testing/movedPoint";
import type { components } from "@/types/generated/api";
import {
  MOBILE_VIEWPORT,
  doneJobFixture,
  expandMobileSheet,
  generateRoutes,
  openMobileApp,
  routeGenerateResponseFixture,
} from "./fixtures";
import { START } from "./rideMap";

/** 道のりのグラフの、なぞって地点を選ぶ図の名前（後ろに今の地点が付く）。 */
const STARTS_WITH_PROFILE_CHART = new RegExp(`^${translate("route.profile.chart")}`);
const SHOW_SEGMENT = translate("route.segment.showOnMap");
/** 負荷の札のうち登坂のもの（名前の先頭が、試しの費用の軸の一覧の登坂の名前）。 */
const CLIMB_CHIP = new RegExp(`^${TWO_COST_AXES.axes.find((axis) => axis.axis_id === "ascent")!.label}`);

// 生成した「ルートの候補」の、地図とグラフの置き方（パターン4 観点1〜3）。地図で押した区間の小窓は`e2e/segment-popup.spec.ts`が見る。

// 観点1（収まる）: 生成したルートを地図へ収めると、地図の下の「ルートの候補」の板にも、地図の上の段（「地図に表示する情報」と
// 色分けの段）にも隠れず、その間の見えている所に描かれる。右のボタンの列のように辺の一部しか覆わない部品は避けない（画面いっぱいに
// 収めるため）。地図がどこまで覆われているかは実寸でしか決まらない（板の高さは画面の高さの割合で決まる）。
// ルートは南北に長くする。東西に長いと幅で倍率が決まり、覆う物を避けなくても地図の中ほどの細い帯に収まってしまう。
const NORTH_SOUTH_ROUTE: [number, number][] = [
  [139.7387, 35.74],
  [139.74, 35.78],
  [139.7387, 35.74],
];

test("モバイル: 生成したルートを地図へ収めると、「ルートの候補」の板にも地図の上の段にも隠れず、画面の外にも出ずに描かれる", async ({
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
  // 負荷の色分けのボタンは、名前の後ろに今の色分けが続く。
  const covers = await Promise.all(
    (
      await page
        .getByRole("button", {
          name: new RegExp(`^(${translate("common.burdenPaint")}|${translate("map.overlay.listName")}$)`),
        })
        .all()
    ).map((button) => button.boundingBox()),
  );
  const coverBottoms = covers.filter((box) => box !== null).map((box) => box.y + box.height);
  expect(coverBottoms.length, "上の段の部品が見つからない").toBeGreaterThan(0);
  const coverBottom = Math.max(...coverBottoms);
  const sheetTop = sheetBox?.y ?? 0;
  expect(onScreen.filter(({ x, y }) => x < 0 || x > MOBILE_VIEWPORT.width || y < coverBottom || y > sheetTop)).toEqual(
    [],
  );
  // ルートが上の段の近くまで届いていること（届かなければ、上の段を避けなくても通る）。
  const routeTop = Math.min(...onScreen.map(({ y }) => y));
  expect(routeTop - coverBottom, "ルートの上端が上の段から離れすぎている").toBeLessThan((sheetTop - coverBottom) / 4);
});

// 観点1（収まる）: 標高と負荷のグラフの図は、結果の板では負荷の札の行に隠れず、走行中の図は画面に収まる。札は板の右からはみ出さない
// （札の行は外を切るので、全状態の走査は切られた札を見ない）。重なりと収まりは実寸でしか決まらない。
test("モバイル: 標高と負荷のグラフの図は札の行に隠れず、札は板に収まり、走行中の図は画面に収まる", async ({ page }) => {
  await openMobileApp(page);
  const sheet = await generateRoutes(page);
  await expandMobileSheet(sheet);
  const sheetBox = (await sheet.boundingBox())!;

  // スマホのグラフは、候補の顔の開いた段のカードの下にある。
  const resultGraph = (await sheet.getByRole("slider", { name: STARTS_WITH_PROFILE_CHART }).boundingBox())!;
  // 候補の登坂（1分以上）の札。図の上の段にあり、板の右端からはみ出さない。
  const chip = (await sheet.getByRole("button", { name: CLIMB_CHIP, pressed: true }).boundingBox())!;
  expect(chip.y + chip.height).toBeLessThanOrEqual(resultGraph.y);
  expect(chip.x + chip.width).toBeLessThanOrEqual(sheetBox.x + sheetBox.width);

  await sheet.getByRole("button", { name: translate("route.candidate.ride") }).click();
  const rideGraph = (await page
    .getByRole("region", { name: translate("ride.bottom.profile") })
    .getByRole("slider", { name: STARTS_WITH_PROFILE_CHART })
    .boundingBox())!;
  expect(rideGraph.y + rideGraph.height).toBeLessThanOrEqual(MOBILE_VIEWPORT.height);
});

// グラフの上から縦になぞると板の本文が動き、横になぞると地点を選ぶ（観点2）。板は中身の高さで画面の6割まで伸びるので、
// 画面の高さを本文の中身の高さ以下にして、本文に送る分を作る（中身の高さは測って使い、決め打ちしない）。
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
    const sheet = await generateRoutes(page);
    await expandMobileSheet(sheet);
    const graph = sheet.getByRole("slider", { name: STARTS_WITH_PROFILE_CHART });

    const scrollBody = (to?: number) =>
      sheet.evaluate((root, to) => {
        const body = Array.from(root.querySelectorAll<HTMLElement>("*")).find(
          (el) => getComputedStyle(el).overflowY === "auto",
        );
        if (body && to !== undefined) body.scrollTop = to;
        return { top: body?.scrollTop ?? -1, content: body?.scrollHeight ?? 0 };
      }, to);
    const { content } = await scrollBody();
    await page.setViewportSize({ ...MOBILE_VIEWPORT, height: Math.min(MOBILE_VIEWPORT.height, Math.floor(content)) });
    const scrollTopOfBody = async () => (await scrollBody()).top;
    // 本文を下端まで送る（グラフは見えたまま）。
    const scrolled = (await scrollBody(Number.MAX_SAFE_INTEGER)).top;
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

// 観点1（重ならない）: 走行中の上の帯は、警報・注意報が何件も出て、取れない情報もあり、ルートを外れているときも、走りの数字・警報の印・
// 「未取得」の印が重ならずに画面の幅に収まる。文字の幅は実寸でしか決まらない。
test("モバイル: 走行中の上の帯は、注意報が何件も出て取れない情報もあり、ルートを外れていても、数字と印が重ならない", async ({
  page,
  context,
}) => {
  const advisory = (code: string) => ({ code, name: `注意報${code}`, level: "advisory" as const, additions: [] });
  const warnings: components["schemas"]["WeatherWarnings"] = {
    warnings: ["1", "2", "3"].map(advisory),
    valid_area: null,
  };
  await openMobileApp(page, {
    routes: async (page) => {
      await page.route("**/api/weather/warnings*", (route) => route.fulfill({ json: warnings }));
      await page.route("**/api/weather/wbgt*", (route) => route.fulfill({ status: 500, json: {} }));
      await context.setGeolocation(START);
    },
  });
  const sheet = await generateRoutes(page);
  await sheet.getByRole("button", { name: translate("route.candidate.ride") }).click();
  await context.setGeolocation(moved(START, 0, 3000));
  await expect(page.getByRole("status", { name: translate("ride.offRoute") })).toBeVisible();
  const warning = page.getByRole("button", {
    name: new RegExp(`^${translate("conditions.warning.summaryLabel", { summary: "" }).split(":")[0]}`),
  });
  await expect(warning).toBeVisible();
  await expect(
    page.getByRole("button", { name: new RegExp(`^${translate("conditions.warning.notFetchedMark")}`) }),
  ).toBeVisible();

  const boxes = await page.locator("header").evaluate((header) =>
    [...header.children]
      .flatMap((group) => [...group.children])
      .map((item) => {
        const { left, right } = item.getBoundingClientRect();
        return { text: item.textContent, left, right };
      }),
  );
  expect(boxes.length).toBeGreaterThan(5);
  expect(boxes.filter(({ left }, index) => index > 0 && left < boxes[index - 1].right)).toEqual([]);
  expect(boxes.at(-1)!.right).toBeLessThanOrEqual(MOBILE_VIEWPORT.width);
});

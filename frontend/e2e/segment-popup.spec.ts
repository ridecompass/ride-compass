import { expect, test } from "@playwright/test";
import { translate } from "@/i18n/config";
import { AVOIDANCE_LEVELS, avoidanceRow, roadClassCatalog } from "@/testing/clientConfig";
import { TWO_COST_AXES } from "@/testing/costAxes";
import {
  clickFeature,
  clientConfigFixture,
  doneJobFixture,
  E2E_ROAD_LAYERS,
  generateRoutes,
  openMobileApp,
  routeGenerateResponseFixture,
} from "./fixtures";

const SEGMENT_HEADER = translate("route.segment.header");

// 地図で押した区間の小窓の、×の大きさと置き方（パターン4 観点1・3）。

// 観点3（カスケードの勝ち負け）: 地図で押した区間の小窓の×は、MapLibreの既定の大きさに負けず、押せる範囲の下限（24px四方、WCAG 2.2 SC 2.5.8）を持つ。
// ×の寸法はMapLibreのCSSとアプリのCSSの勝ち負けで決まり、実ブラウザでしか決まらない。
test("モバイル: 地図で押した区間の小窓の×は、24px四方以上の押す所を持つ", async ({ page }) => {
  await openMobileApp(page);
  await generateRoutes(page);
  // 板が候補の顔の間は、押した区間の中身を小窓に出す。
  await expect
    .poll(() => page.evaluate(() => !window.__liveMap().isMoving() && window.__liveMap().loaded()), { timeout: 15_000 })
    .toBe(true);

  await clickFeature(page, "routeSegment");

  const popup = page.locator(".maplibregl-popup", { has: page.getByRole("group", { name: SEGMENT_HEADER }) });
  const close = (await popup.locator(".maplibregl-popup-close-button").boundingBox())!;
  expect(Math.min(close.width, close.height)).toBeGreaterThanOrEqual(24);
});

// 観点1（収まる）: 地図で押した区間の小窓は、押した区間の線に重ならない。区間の下か上に入れば地図を動かさず、どちらにも入らなければ
// 地図を動かして入る所を作る。小窓の高さと、区間が画面のどこに映るかは、実寸と地図の投影でしか決まらない。
// 区間は南北に走らせ、押す点は区間の真ん中にする。押した所を指して上か下へ出すと、小窓は区間の線に掛かる。
const NORTH_SOUTH_SEGMENT: [number, number][] = [
  [139.7387, 35.74],
  [139.7387, 35.76],
  [139.7387, 35.78],
];

test("モバイル: 地図で押した区間の小窓は、押した区間の線に重ならず、上にも下にも入らないときだけ地図を動かす", async ({
  page,
}) => {
  const generated = routeGenerateResponseFixture();
  const routes = generated.routes.map((route) => {
    const [first] = route.segments;
    const [[startLng, startLat], , [endLng, endLat]] = NORTH_SOUTH_SEGMENT;
    return {
      ...route,
      geometry: { type: "LineString" as const, coordinates: NORTH_SOUTH_SEGMENT },
      segments: [
        {
          ...first,
          geometry: { type: "LineString" as const, coordinates: NORTH_SOUTH_SEGMENT },
          point_distances_m: [0, 2_200, 4_400],
          start_latitude: startLat,
          start_longitude: startLng,
          end_latitude: endLat,
          end_longitude: endLng,
          distance_km: 4.4,
        },
      ],
    };
  });
  await openMobileApp(page, {
    routes: (page) =>
      page.route("**/api/routes/generate/*", (route) =>
        route.fulfill({ json: doneJobFixture({ ...generated, routes }) }),
      ),
  });
  await generateRoutes(page);
  const settled = () => page.evaluate(() => !window.__liveMap().isMoving() && window.__liveMap().loaded());
  const camera = () =>
    page.evaluate(() => {
      const map = window.__liveMap();
      return { center: map.getCenter().toArray(), zoom: map.getZoom() };
    });
  const popup = page.locator(".maplibregl-popup", { has: page.getByRole("group", { name: SEGMENT_HEADER }) });
  /** 区間の線を細かく刻んだ点のうち、小窓の箱の中に映るもの。 */
  const covered = () =>
    page.evaluate(
      ({ line, header }) => {
        const map = window.__liveMap();
        const canvas = map.getCanvas().getBoundingClientRect();
        const box = document.querySelector(`.maplibregl-popup:has([aria-label='${header}'])`)!.getBoundingClientRect();
        const steps = 100;
        const inside: { x: number; y: number }[] = [];
        for (let i = 0; i < line.length - 1; i += 1) {
          for (let step = 0; step <= steps; step += 1) {
            const t = step / steps;
            const { x, y } = map.project([
              line[i][0] + (line[i + 1][0] - line[i][0]) * t,
              line[i][1] + (line[i + 1][1] - line[i][1]) * t,
            ]);
            const at = { x: canvas.left + x, y: canvas.top + y };
            if (at.x >= box.left && at.x <= box.right && at.y >= box.top && at.y <= box.bottom) inside.push(at);
          }
        }
        return inside;
      },
      { line: NORTH_SOUTH_SEGMENT, header: SEGMENT_HEADER },
    );

  // 区間の下か上に小窓が入るなら、地図は動かない。生成で収めた区間は板の上の空きいっぱいに映り小窓の入る所が無いので、2段引いて作る。
  await expect.poll(settled, { timeout: 15_000 }).toBe(true);
  await page.evaluate(() => window.__liveMap().jumpTo({ zoom: window.__liveMap().getZoom() - 2 }));
  await expect.poll(settled, { timeout: 15_000 }).toBe(true);
  const fitted = await camera();
  await clickFeature(page, "routeSegment");
  await expect(popup).toBeVisible();
  await expect.poll(settled, { timeout: 15_000 }).toBe(true);
  expect(await covered()).toEqual([]);
  expect(await camera()).toEqual(fitted);

  // 寄せて区間が画面を縦に貫くと、上にも下にも入らないので、地図を動かして入る所を作る。
  await popup.locator(".maplibregl-popup-close-button").click();
  await expect(popup).toBeHidden();
  await page.evaluate(
    (at) => window.__liveMap().jumpTo({ center: at, zoom: window.__liveMap().getZoom() + 4 }),
    NORTH_SOUTH_SEGMENT[1],
  );
  await expect.poll(settled, { timeout: 15_000 }).toBe(true);
  const zoomedIn = await camera();
  await clickFeature(page, "routeSegment");
  await expect(popup).toBeVisible();
  await expect.poll(async () => (await settled()) && (await covered()).length === 0, { timeout: 15_000 }).toBe(true);
  expect(await camera()).not.toEqual(zoomedIn);
});

// 観点1（収まる）: 名前の長い道を通る区間の小窓でも、小窓は地図の枠に収まり、道路と負荷のタブの行は小窓の中に見える。
// 名前が切れるか・行が枠に収まるかは、文字の実寸でしか決まらない。
test("モバイル: 名前の長い道を通る区間の小窓は、地図の枠に収まり、道路と負荷のタブの行が小窓からはみ出さない", async ({
  page,
}) => {
  const config = clientConfigFixture({
    road_classes: roadClassCatalog({
      map_layers: E2E_ROAD_LAYERS,
      avoidance: {
        levels: AVOIDANCE_LEVELS,
        sections: [{ key: "highway", label: "道路の種類" }],
        rows: [
          avoidanceRow("highway.footway_bicycle", "highway", { label: "歩行者専用道（自転車可）" }),
          avoidanceRow("highway.parking", "highway", { label: "駐車場・私道の出入口" }),
          avoidanceRow("highway.secondary", "highway", { label: "県道・2車線の道" }),
        ],
      },
    }),
  });
  const generated = routeGenerateResponseFixture();
  for (const route of generated.routes)
    for (const segment of route.segments) {
      segment.avoidance_stretches = [
        { row_key: "highway.footway_bicycle", level: "slight_prefer", distance_km: 1.25, seconds: -75 },
        { row_key: "highway.parking", level: "slight_avoid", distance_km: 0.85, seconds: 130 },
        { row_key: "highway.secondary", level: "avoid", distance_km: 12.6, seconds: 610 },
      ];
      segment.penalty.axis_seconds = Object.fromEntries(TWO_COST_AXES.axes.map(({ axis_id }) => [axis_id, 640]));
      segment.penalty.preferred_seconds = -75;
      segment.penalty.avoided_seconds = 740;
    }
  await openMobileApp(page, {
    routes: async (page) => {
      await page.route("**/api/client-config*", (route) => route.fulfill({ json: config }));
      await page.route("**/api/routes/generate/*", (route) => route.fulfill({ json: doneJobFixture(generated) }));
    },
  });
  await generateRoutes(page);
  await expect
    .poll(() => page.evaluate(() => !window.__liveMap().isMoving() && window.__liveMap().loaded()), { timeout: 15_000 })
    .toBe(true);
  await clickFeature(page, "routeSegment");

  const popup = page.locator(".maplibregl-popup", { has: page.getByRole("group", { name: SEGMENT_HEADER }) });
  const rows = popup.getByRole("tabpanel").getByRole("listitem");
  // 小窓は開いたあとに置き直されるので、枠は行を見るたびに測る。
  const rowsInside = async () => {
    await expect.poll(() => page.evaluate(() => !window.__liveMap().isMoving()), { timeout: 15_000 }).toBe(true);
    const content = (await popup.locator(".maplibregl-popup-content").boundingBox())!;
    const canvas = (await page.locator(".maplibregl-canvas").boundingBox())!;
    expect(content.x).toBeGreaterThanOrEqual(canvas.x);
    expect(content.x + content.width).toBeLessThanOrEqual(canvas.x + canvas.width);
    for (const row of await rows.all()) {
      const box = (await row.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(content.x);
      expect(box.x + box.width).toBeLessThanOrEqual(content.x + content.width);
      expect(box.y + box.height).toBeLessThanOrEqual(content.y + content.height);
    }
  };

  // 道路のタブ: 好む・避けるにした道は、道の種類の層から2つまで。
  await popup.getByRole("tab", { name: translate("route.segment.tab.road") }).click();
  await expect(rows).toHaveCount(2);
  await rowsInside();
  // 負荷のタブ: 軸ごとの行と、好む・避ける道の行。
  await popup.getByRole("tab", { name: translate("route.segment.tab.burden") }).click();
  await expect(rows).toHaveCount(TWO_COST_AXES.axes.length + 1);
  await rowsInside();
});

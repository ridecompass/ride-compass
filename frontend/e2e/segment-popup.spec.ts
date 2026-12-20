import { expect, test, type Locator, type Page } from "@playwright/test";
import { translate } from "@/i18n/config";
import type { RouteSegmentDetail } from "@/types/route";
import { AVOIDANCE_LEVELS, avoidanceRow, roadClass, roadClassCatalog, roadMapLayer } from "@/testing/clientConfig";
import { TWO_COST_AXES } from "@/testing/costAxes";
import {
  clickFeature,
  clickMap,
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

/** ルートの区間1つの形と規制。区間は並べた順に続く（前の区間の終わりが次の区間の始まり）。形は南北に走らせる。 */
interface SegmentOf {
  line: [number, number][];
  regulations?: RouteSegmentDetail["regulations"];
}

/** 緯度1度の長さ（m）。南北に走らせた区間の道のりを、緯度の差から出す。 */
const METRES_PER_LATITUDE_DEGREE = 111_000;

/** 区間を`segments`の順に並べたルートを生成の応答に返す形で、地図の画面を開く。 */
async function openRouteOf(page: Page, segments: readonly SegmentOf[]) {
  const generated = routeGenerateResponseFixture();
  const coordinates = segments.flatMap(({ line }, index) => (index === 0 ? line : line.slice(1)));
  const routes = generated.routes.map((route) => {
    const [first] = route.segments;
    return {
      ...route,
      geometry: { type: "LineString" as const, coordinates },
      segments: segments.map(({ line, regulations = [] }) => {
        const [startLng, startLat] = line[0];
        const [endLng, endLat] = line[line.length - 1];
        const metres = line.map(([, latitude]) =>
          Math.round(Math.abs(latitude - startLat) * METRES_PER_LATITUDE_DEGREE),
        );
        return {
          ...first,
          geometry: { type: "LineString" as const, coordinates: line },
          point_distances_m: metres,
          start_latitude: startLat,
          start_longitude: startLng,
          end_latitude: endLat,
          end_longitude: endLng,
          distance_km: metres[metres.length - 1] / 1000,
          regulations,
        };
      }),
    };
  });
  await openMobileApp(page, {
    routes: (page) =>
      page.route("**/api/routes/generate/*", (route) =>
        route.fulfill({ json: doneJobFixture({ ...generated, routes }) }),
      ),
  });
}

test("モバイル: 地図で押した区間の小窓は、押した区間の線に重ならず、上にも下にも入らないときだけ地図を動かす", async ({
  page,
}) => {
  await openRouteOf(page, [{ line: NORTH_SOUTH_SEGMENT }]);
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

  // 区間の下か上に小窓が入るなら、地図は動かない。生成で収めた区間は板の上の空きいっぱいに映り小窓の入る所が無いので、引いて作る（2段では、小窓の下のボタンの段の分だけ入らない）。
  await expect.poll(settled, { timeout: 15_000 }).toBe(true);
  await page.evaluate(() => window.__liveMap().jumpTo({ zoom: window.__liveMap().getZoom() - 3 }));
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

// 観点1（収まる）: 規制のタブの番号の印と地図の寄せ。印と小窓が画面のどこに映るかは、実寸と地図の投影でしか決まらない。印は区間の北の
// 端（区間の終わりの規制）に置き、地図をずらして画面の外へ出してから確かめる。

/** 区間の終わり`at`で効く、地図に番号の印を出す規制（種類の名前`label`）。 */
function endRegulation(at: [number, number], label: string): RouteSegmentDetail["regulations"][number] {
  return {
    label,
    when: "いつも",
    place: "edge_end",
    latitude: at[1],
    longitude: at[0],
    bearing_deg: 0,
    exit_bearing_deg: null,
  };
}

const settledMap = (page: Page) => page.evaluate(() => !window.__liveMap().isMoving() && window.__liveMap().loaded());

/** 地図の中心と倍率。 */
const cameraOf = (page: Page) =>
  page.evaluate(() => {
    const map = window.__liveMap();
    return { center: map.getCenter().toArray(), zoom: map.getZoom() };
  });

/** 地点`at`が画面の上の外（100px上）へ出るまで、地図を南へずらす。 */
async function pushAboveScreen(page: Page, at: [number, number]) {
  await page.evaluate((at) => {
    const map = window.__liveMap();
    const { y } = map.project(at);
    const canvas = map.getCanvas();
    map.jumpTo({ center: map.unproject([canvas.clientWidth / 2, canvas.clientHeight / 2 + y + 100]) });
  }, at);
  await expect.poll(() => settledMap(page), { timeout: 15_000 }).toBe(true);
}

/** 地点`at`（印の地点）が地図の中に映るか、区間の小窓の箱に入るか、その点で一番上にある物が地図か（小窓・板に隠れていないか）。 */
function markAt(page: Page, at: [number, number]) {
  return page.evaluate(
    ({ at, header }) => {
      const map = window.__liveMap();
      const canvas = map.getCanvas().getBoundingClientRect();
      const { x, y } = map.project(at);
      const screenX = canvas.left + x;
      const screenY = canvas.top + y;
      const inCanvas = x >= 0 && x <= canvas.width && y >= 0 && y <= canvas.height;
      const box = document.querySelector(`.maplibregl-popup:has([aria-label='${header}'])`)!.getBoundingClientRect();
      const covered = screenX >= box.left && screenX <= box.right && screenY >= box.top && screenY <= box.bottom;
      const onMap = inCanvas && document.elementFromPoint(screenX, screenY)?.tagName === "CANVAS";
      return { inCanvas, covered, onMap };
    },
    { at, header: SEGMENT_HEADER },
  );
}

const regulationTab = (popup: Locator) => popup.getByRole("tab", { name: translate("route.segment.tab.regulation") });

test("モバイル: 区間の小窓で規制のタブを開くと、画面の外の番号の印が見える所まで地図を寄せ、小窓は印を隠さない", async ({
  page,
}) => {
  const end = NORTH_SOUTH_SEGMENT[NORTH_SOUTH_SEGMENT.length - 1];
  await openRouteOf(page, [{ line: NORTH_SOUTH_SEGMENT, regulations: [endRegulation(end, "一時停止")] }]);
  await generateRoutes(page);
  const popup = page.locator(".maplibregl-popup", { has: page.getByRole("group", { name: SEGMENT_HEADER }) });
  await expect.poll(() => settledMap(page), { timeout: 15_000 }).toBe(true);
  await clickFeature(page, "routeSegment");
  await expect(popup).toBeVisible();
  await expect.poll(() => settledMap(page), { timeout: 15_000 }).toBe(true);
  await pushAboveScreen(page, end);
  expect((await markAt(page, end)).inCanvas).toBe(false);

  await regulationTab(popup).click();
  await expect
    .poll(async () => (await settledMap(page)) && (await markAt(page, end)), { timeout: 15_000 })
    .toEqual({ inCanvas: true, covered: false, onMap: true });
});

test("モバイル: 規制のタブを開いたまま地図で別の区間を押すと、その区間の画面の外の印が見える所まで地図を寄せる", async ({
  page,
}) => {
  const south: [number, number][] = [
    [139.7387, 35.74],
    [139.7387, 35.75],
  ];
  const north: [number, number][] = [
    [139.7387, 35.75],
    [139.7387, 35.77],
    [139.7387, 35.8],
  ];
  const northEnd = north[north.length - 1];
  await openRouteOf(page, [
    { line: south, regulations: [endRegulation(south[1], "一時停止")] },
    { line: north, regulations: [endRegulation(northEnd, "指定方向外進行禁止")] },
  ]);
  await generateRoutes(page);
  const popup = page.locator(".maplibregl-popup", { has: page.getByRole("group", { name: SEGMENT_HEADER }) });
  await expect.poll(() => settledMap(page), { timeout: 15_000 }).toBe(true);
  await clickMap(page, [139.7387, 35.745]);
  await expect(popup).toBeVisible();
  await regulationTab(popup).click();
  await expect(popup.getByText("一時停止")).toBeVisible();
  await expect.poll(() => settledMap(page), { timeout: 15_000 }).toBe(true);
  await pushAboveScreen(page, northEnd);
  expect((await markAt(page, northEnd)).inCanvas).toBe(false);

  await clickMap(page, [139.7387, 35.76]);
  await expect(popup.getByText("指定方向外進行禁止")).toBeVisible();
  await expect
    .poll(async () => (await settledMap(page)) && (await markAt(page, northEnd)), { timeout: 15_000 })
    .toEqual({ inCanvas: true, covered: false, onMap: true });
});

test("モバイル: 印の無い区間で規制のタブを開いたまま、グラフで印のある区間を選び直しても地図は動かない", async ({
  page,
}) => {
  const first: [number, number][] = [
    [139.7387, 35.74],
    [139.7387, 35.75],
  ];
  const second: [number, number][] = [
    [139.7387, 35.75],
    [139.7387, 35.78],
    [139.7387, 35.8],
  ];
  const secondEnd = second[second.length - 1];
  const unplaced = { latitude: null, longitude: null, bearing_deg: null, exit_bearing_deg: null };
  await openRouteOf(page, [
    { line: first, regulations: [{ label: "通行止め", when: "月〜金 7:30〜9:00", place: "edge", ...unplaced }] },
    { line: second, regulations: [endRegulation(secondEnd, "指定方向外進行禁止")] },
  ]);
  const sheet = await generateRoutes(page);
  const popup = page.locator(".maplibregl-popup", { has: page.getByRole("group", { name: SEGMENT_HEADER }) });
  await expect.poll(() => settledMap(page), { timeout: 15_000 }).toBe(true);
  await pushAboveScreen(page, secondEnd);
  await clickMap(page, [139.7387, 35.745]);
  await expect(popup).toBeVisible();
  await regulationTab(popup).click();
  await expect(popup.getByText("通行止め")).toBeVisible();
  await expect.poll(() => settledMap(page), { timeout: 15_000 }).toBe(true);
  const opened = await cameraOf(page);

  // グラフを右の矢印で1歩ずつ進め、小窓に2つ目の区間の規制が出たら止める（1歩の道のりは、断面の全長で決まる）。
  const graph = sheet.getByRole("slider", { name: new RegExp(`^${translate("route.profile.chart")}`) });
  await graph.focus();
  for (let step = 0; step < 100 && !(await popup.getByText("指定方向外進行禁止").isVisible()); step += 1) {
    await graph.press("ArrowRight");
  }
  await expect(popup.getByText("指定方向外進行禁止")).toBeVisible();
  await expect.poll(() => settledMap(page), { timeout: 15_000 }).toBe(true);
  expect((await markAt(page, secondEnd)).inCanvas).toBe(false);
  expect(await cameraOf(page)).toEqual(opened);
});

test("モバイル: ずらした区間の小窓で規制のタブを開いても、画面の外の番号の印が見える所まで地図を寄せる", async ({
  page,
}) => {
  const end = NORTH_SOUTH_SEGMENT[NORTH_SOUTH_SEGMENT.length - 1];
  await openRouteOf(page, [{ line: NORTH_SOUTH_SEGMENT, regulations: [endRegulation(end, "一時停止")] }]);
  await generateRoutes(page);
  const popup = page.locator(".maplibregl-popup", { has: page.getByRole("group", { name: SEGMENT_HEADER }) });
  await expect.poll(() => settledMap(page), { timeout: 15_000 }).toBe(true);
  await clickFeature(page, "routeSegment");
  await expect(popup).toBeVisible();
  await expect.poll(() => settledMap(page), { timeout: 15_000 }).toBe(true);
  // 上の帯（区間の名前の行）をつまんで、小窓を下へずらす。
  const header = (await popup.getByRole("group", { name: SEGMENT_HEADER }).boundingBox())!;
  await page.mouse.move(header.x + 16, header.y + 8);
  await page.mouse.down();
  await page.mouse.move(header.x + 16, header.y + 48, { steps: 5 });
  await page.mouse.up();
  await pushAboveScreen(page, end);
  expect((await markAt(page, end)).inCanvas).toBe(false);

  await regulationTab(popup).click();
  await expect
    .poll(async () => (await settledMap(page)) && (await markAt(page, end)).inCanvas, { timeout: 15_000 })
    .toBe(true);
});

// 観点1（収まる）: 名前の長い道を通る区間の小窓でも、小窓は地図の枠に収まり、道路と負荷のタブの行はタブの中身の枠の中に見える。
// 名前が切れるか・行が枠に収まるかは、文字の実寸でしか決まらない。道路のタブは、行の数が上限で層のまとまりが一番多い形（まとまりの間の空きが一番多い）にする。
test("モバイル: 名前の長い道を通る区間の小窓は、地図の枠に収まり、道路と負荷のタブの行が枠で切れない", async ({
  page,
}) => {
  const config = clientConfigFixture({
    road_classes: roadClassCatalog({
      map_layers: [
        roadMapLayer("highway", {
          icon: "highway",
          classes: [roadClass("footway_bicycle", { label: "歩行者専用道（自転車可）" })],
        }),
        ...E2E_ROAD_LAYERS,
        roadMapLayer("cycleway", {
          icon: "cycleway",
          classes: [roadClass("lane", { label: "自転車レーン（車道の端）" })],
        }),
        roadMapLayer("tunnel", { icon: "tunnel", classes: [roadClass("tunnel", { label: "トンネル" })] }),
      ],
      avoidance: {
        levels: AVOIDANCE_LEVELS,
        sections: [{ key: "highway", label: "道路の種類" }],
        rows: [avoidanceRow("highway.footway_bicycle", "highway", { label: "歩行者専用道（自転車可）" })],
      },
    }),
  });
  const generated = routeGenerateResponseFixture();
  for (const route of generated.routes)
    for (const segment of route.segments) {
      segment.road_classes = {
        highway: [{ value: "footway_bicycle", distance_km: 1 }],
        surface: [{ value: "unpaved", distance_km: 1 }],
        cycleway: [{ value: "lane", distance_km: 1 }],
        tunnel: [{ value: "tunnel", distance_km: 1 }],
      };
      segment.avoidance_stretches = [
        { row_key: "highway.footway_bicycle", level: "slight_prefer", distance_km: 1, seconds: -75 },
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
  const panel = popup.getByRole("tabpanel");
  const rows = panel.getByRole("listitem");
  // 小窓は開いたあとに置き直されるので、枠は行を見るたびに測る。行を切るのはタブの中身を包む枠（タブの中身の親）。
  const rowsInside = async () => {
    await expect.poll(() => page.evaluate(() => !window.__liveMap().isMoving()), { timeout: 15_000 }).toBe(true);
    const content = (await popup.locator(".maplibregl-popup-content").boundingBox())!;
    const canvas = (await page.locator(".maplibregl-canvas").boundingBox())!;
    expect(content.x).toBeGreaterThanOrEqual(canvas.x);
    expect(content.x + content.width).toBeLessThanOrEqual(canvas.x + canvas.width);
    const clip = (await panel.locator("..").boundingBox())!;
    for (const row of await rows.all()) {
      const box = (await row.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(clip.x);
      expect(box.x + box.width).toBeLessThanOrEqual(clip.x + clip.width);
      expect(box.y + box.height).toBeLessThanOrEqual(clip.y + clip.height);
    }
  };

  // 道路のタブ: 道の種類・路面・自転車レーン・トンネルの4つのまとまりに1行ずつ。
  await popup.getByRole("tab", { name: translate("route.segment.tab.road") }).click();
  await expect(rows).toHaveCount(4);
  await rowsInside();
  // 負荷のタブ: 軸ごとの行と、好む・避ける道の行。
  await popup.getByRole("tab", { name: translate("route.segment.tab.burden") }).click();
  await expect(rows).toHaveCount(TWO_COST_AXES.axes.length + 1);
  await rowsInside();
});

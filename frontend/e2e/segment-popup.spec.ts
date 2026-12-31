import type { Page } from "@playwright/test";
import { expect, test } from "./test";
import { translate } from "@/i18n/config";
import type { RouteSegmentDetail } from "@/types/route";
import { AVOIDANCE_LEVELS, avoidanceRow, roadClass, roadClassCatalog, roadMapLayer } from "@/testing/clientConfig";
import { costAxisCatalog, costAxisEntry, TWO_COST_AXES } from "@/testing/costAxes";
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

/** 地図が止まり、読み終えたか。小窓は開いた次のフレームで地図を寄せる（見せる要求）ので、2フレーム待ってから読む——待たずに読むと、
 * 寄せる前を「止まった」と読み、そのあとテストが動かした地図を、残った要求が寄せ直す。 */
const mapSettled = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<boolean>((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => resolve(!window.__liveMap().isMoving() && window.__liveMap().loaded())),
        ),
      ),
  );

// 地図で押した区間の小窓の、×の大きさと置き方（パターン4 観点1・3）。

// 観点3（カスケードの勝ち負け）: 地図で押した区間の小窓の×は、MapLibreの既定の大きさに負けず、押せる範囲の下限（24px四方、WCAG 2.2 SC 2.5.8）を持つ。
// ×の寸法はMapLibreのCSSとアプリのCSSの勝ち負けで決まり、実ブラウザでしか決まらない。
test("モバイル: 地図で押した区間の小窓の×は、24px四方以上の押す所を持つ", async ({ page }) => {
  await openMobileApp(page);
  await generateRoutes(page);
  // 板が候補の顔の間は、押した区間の中身を小窓に出す。
  await expect.poll(() => mapSettled(page), { timeout: 15_000 }).toBe(true);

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

/** 区間が`NORTH_SOUTH_SEGMENT`の1つだけのルートを生成の応答に返す形で、地図の画面を開く。区間の規制を`regulations`で渡す。 */
async function openNorthSouthRoute(page: Page, regulations: RouteSegmentDetail["regulations"] = []) {
  const generated = routeGenerateResponseFixture();
  const [[startLng, startLat], , [endLng, endLat]] = NORTH_SOUTH_SEGMENT;
  const routes = generated.routes.map((route) => {
    const [first] = route.segments;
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
          regulations,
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
}

test("モバイル: 地図で押した区間の小窓は、押した区間の線に重ならず、上にも下にも入らないときだけ地図を動かす", async ({
  page,
}) => {
  await openNorthSouthRoute(page);
  await generateRoutes(page);
  const settled = () => mapSettled(page);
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

  // 区間をどこに映すかは、地図の寄り方を何段と決め打ちせず、地図の枠と、上の辺を覆うと宣言した部品（data-map-overlay-edge）から決める。
  // 決め打ちすると、生成で収めた寄り方・板の高さ・小窓の高さが変わるたびに場面が崩れる。
  // 入る場面: 上の辺を覆う部品のすぐ下の40pxの帯に区間を収め、下に小窓の入る所を残す。
  // 入らない場面: 地図の枠いっぱいに収めてから区間の真ん中を軸に1段寄せ、区間を枠の2倍の長さで縦に貫かせる（覆う部品が何でも、上にも下にも入らない）。
  const fitSegment = (fill: boolean) =>
    page.evaluate(
      ({ line, fill }) => {
        const map = window.__liveMap();
        const canvas = map.getCanvas().getBoundingClientRect();
        const lngs = line.map(([lng]) => lng);
        const lats = line.map(([, lat]) => lat);
        const bounds: [number, number, number, number] = [
          Math.min(...lngs),
          Math.min(...lats),
          Math.max(...lngs),
          Math.max(...lats),
        ];
        if (fill) {
          map.fitBounds(bounds, { padding: 0, animate: false });
          map.zoomTo(map.getZoom() + 1, { around: line[Math.floor(line.length / 2)], animate: false });
          return;
        }
        const covers = Array.from(document.querySelectorAll('[data-map-overlay-edge="top"]'))
          .map((el) => el.getBoundingClientRect())
          .filter((box) => box.width > 0 && box.height > 0);
        const top = Math.max(canvas.top, ...covers.map((box) => box.bottom)) - canvas.top;
        map.fitBounds(bounds, {
          padding: { top: top + 8, bottom: canvas.height - top - 48, left: 0, right: 0 },
          animate: false,
        });
      },
      { line: NORTH_SOUTH_SEGMENT, fill },
    );

  // 区間の下か上に小窓が入るなら、地図は動かない。
  await expect.poll(settled, { timeout: 15_000 }).toBe(true);
  await fitSegment(false);
  await expect.poll(settled, { timeout: 15_000 }).toBe(true);
  const fitted = await camera();
  await clickFeature(page, "routeSegment");
  await expect(popup).toBeVisible();
  await expect.poll(settled, { timeout: 15_000 }).toBe(true);
  expect(await covered()).toEqual([]);
  expect(await camera()).toEqual(fitted);

  // 区間が画面を縦に貫くと、上にも下にも入らないので、地図を動かして入る所を作る。
  await popup.locator(".maplibregl-popup-close-button").click();
  await expect(popup).toBeHidden();
  await fitSegment(true);
  await expect.poll(settled, { timeout: 15_000 }).toBe(true);
  const zoomedIn = await camera();
  await clickFeature(page, "routeSegment");
  await expect(popup).toBeVisible();
  await expect.poll(async () => (await settled()) && (await covered()).length === 0, { timeout: 15_000 }).toBe(true);
  expect(await camera()).not.toEqual(zoomedIn);
});

// 観点1（収まる）: 規制のタブを開いて番号の印が出たとき、印が見えている所の外にあれば地図を寄せ、小窓は印を隠さない。印と小窓が画面の
// どこに映るかは、実寸と地図の投影でしか決まらない。印は区間の北の端（区間の終わりの一時停止）に置き、開く前に地図をずらして画面の外へ出す。
test("モバイル: 区間の小窓で規制のタブを開くと、画面の外の番号の印が見える所まで地図を寄せ、小窓は印を隠さない", async ({
  page,
}) => {
  const [endLng, endLat] = NORTH_SOUTH_SEGMENT[NORTH_SOUTH_SEGMENT.length - 1];
  await openNorthSouthRoute(page, [
    {
      label: "一時停止",
      when: "いつも",
      place: "edge_end",
      latitude: endLat,
      longitude: endLng,
      bearing_deg: 0,
      exit_bearing_deg: null,
      followed: false,
    },
  ]);
  await generateRoutes(page);
  const settled = () => mapSettled(page);
  const popup = page.locator(".maplibregl-popup", { has: page.getByRole("group", { name: SEGMENT_HEADER }) });
  /** 印の地点が画面のどこに映るかと、そこで一番上にある物が地図か（小窓・板に隠れていないか）。 */
  const mark = () =>
    page.evaluate(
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
      { at: [endLng, endLat] as [number, number], header: SEGMENT_HEADER },
    );

  await expect.poll(settled, { timeout: 15_000 }).toBe(true);
  await clickFeature(page, "routeSegment");
  await expect(popup).toBeVisible();
  // 開いた小窓の入る所を作る寄せは、次の描画で始まる。それより前に落ち着いたと読んでずらすと、寄せがずらした後に地図を戻す。
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await expect.poll(settled, { timeout: 15_000 }).toBe(true);
  // 印の地点（区間の北の端）が画面の上の外へ出るまで、地図を南へずらす。
  await page.evaluate(
    (at) => {
      const map = window.__liveMap();
      const { y } = map.project(at);
      const canvas = map.getCanvas();
      map.jumpTo({ center: map.unproject([canvas.clientWidth / 2, canvas.clientHeight / 2 + y + 100]) });
    },
    [endLng, endLat] as [number, number],
  );
  await expect.poll(settled, { timeout: 15_000 }).toBe(true);
  expect((await mark()).inCanvas).toBe(false);

  await popup.getByRole("tab", { name: translate("route.segment.tab.regulation") }).click();
  await expect
    .poll(async () => (await settled()) && (await mark()), { timeout: 15_000 })
    .toEqual({ inCanvas: true, covered: false, onMap: true });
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
        sections: [{ key: "highway", label: "道路の種類", short_label: null }],
        rows: [avoidanceRow("highway", "footway_bicycle", { label: "歩行者専用道（自転車可）" })],
      },
    }),
  });
  // 負荷のタブに並ぶのは、いちばん下の段を超える軸だけ。
  const costAxes = costAxisCatalog(
    ...TWO_COST_AXES.axes.map((axis) => ({ ...axis, label: "路面の抵抗と段差の多さ", lens: { thresholds: [10] } })),
  );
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
      segment.lens_seconds_per_km = Object.fromEntries(costAxes.axes.map(({ axis_id }) => [axis_id, 1306]));
    }
  await openMobileApp(page, {
    routes: async (page) => {
      await page.route("**/api/client-config*", (route) => route.fulfill({ json: config }));
      await page.route("**/api/cost-axes*", (route) => route.fulfill({ json: costAxes }));
      await page.route("**/api/routes/generate/*", (route) => route.fulfill({ json: doneJobFixture(generated) }));
    },
  });
  await generateRoutes(page);
  await expect.poll(() => mapSettled(page), { timeout: 15_000 }).toBe(true);
  await clickFeature(page, "routeSegment");

  const popup = page.locator(".maplibregl-popup", { has: page.getByRole("group", { name: SEGMENT_HEADER }) });
  const panel = popup.getByRole("tabpanel");
  const rows = panel.getByRole("listitem");
  // 小窓は開いたあとに置き直されるので、枠は行を見るたびに測る。行を切るのはタブの中身を包む枠（タブの中身の親）。
  const rowsInside = async () => {
    await expect.poll(() => mapSettled(page), { timeout: 15_000 }).toBe(true);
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
  // 負荷のタブ: 軸ごとの行。
  await popup.getByRole("tab", { name: translate("route.segment.tab.burden") }).click();
  await expect(rows).toHaveCount(costAxes.axes.length);
  await rowsInside();
});

// 観点1（押せる）: 小窓の中身を流しても、上の帯は器の上端に見えたまま残り、×の下に来るのは上の帯だけで、中身の押す所は×に塞がれない。
// ×はMapLibreが器の右上に重ね、中身の流れ方と重なり順は実ブラウザでしか決まらない。どの小窓も同じ上の帯と器を使うので、区間の小窓で見る。
// 中身は、行の数に上限の無い負荷のタブに軸を並べて、小窓の高さの上限より伸ばす（流れなければ、測る前に落とす）。
test("モバイル: 区間の小窓の中身を流しても、上の帯が見えたまま残り、×の下に中身が来ない", async ({ page }) => {
  const costAxes = costAxisCatalog(
    ...Array.from({ length: 20 }, (_, index) => costAxisEntry(`axis${index}`, { lens: { thresholds: [10] } })),
  );
  const generated = routeGenerateResponseFixture();
  for (const route of generated.routes)
    for (const segment of route.segments)
      segment.lens_seconds_per_km = Object.fromEntries(costAxes.axes.map(({ axis_id }) => [axis_id, 100]));
  await openMobileApp(page, {
    routes: async (page) => {
      await page.route("**/api/cost-axes*", (route) => route.fulfill({ json: costAxes }));
      await page.route("**/api/routes/generate/*", (route) => route.fulfill({ json: doneJobFixture(generated) }));
    },
  });
  await generateRoutes(page);
  const settled = () => mapSettled(page);
  await expect.poll(settled, { timeout: 15_000 }).toBe(true);
  await clickFeature(page, "routeSegment");
  const popup = page.locator(".maplibregl-popup", { has: page.getByRole("group", { name: SEGMENT_HEADER }) });
  await popup.getByRole("tab", { name: translate("route.segment.tab.burden") }).click();
  await expect(popup.getByRole("tabpanel").getByRole("listitem")).toHaveCount(costAxes.axes.length);
  await expect.poll(settled, { timeout: 15_000 }).toBe(true);

  /** 流れる器を`ratio`（0〜1）の所まで流し、上の帯が器の上端にあるかと、×の箱の中で×のすぐ下に上の帯の外の中身がある点を返す
   * （器の余白に掛かる所は、すぐ下が器そのもので中身ではない）。 */
  const scrolledTo = (ratio: number) =>
    popup.evaluate(
      (element, { ratio, header }) => {
        const close = element.querySelector(".maplibregl-popup-close-button")!;
        const band = element.querySelector(`[aria-label='${header}']`)!;
        const scroller = [...element.querySelectorAll<HTMLElement>(".maplibregl-popup-content *")].find(
          (candidate) =>
            candidate.scrollHeight > candidate.clientHeight + 1 && getComputedStyle(candidate).overflowY === "auto",
        );
        if (!scroller) return "流れる器が無い（中身が小窓の高さの上限に届かない）";
        scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) * ratio;
        const box = close.getBoundingClientRect();
        const uncovered: string[] = [];
        for (let x = box.left + 1; x < box.right; x += 4)
          for (let y = box.top + 1; y < box.bottom; y += 4) {
            const below = document.elementsFromPoint(x, y).find((hit) => !close.contains(hit));
            if (below && below !== scroller && scroller.contains(below) && !band.contains(below))
              uncovered.push(
                `${Math.round(x)},${Math.round(y)} ${below.tagName} "${below.textContent?.trim().slice(0, 20)}"`,
              );
          }
        // 流す前は器の余白の内側が帯の場所で、流したあとは器の上端（余白の分も中身をのぞかせない）。
        const top = scroller.getBoundingClientRect().top;
        const inset = Math.max(0, parseFloat(getComputedStyle(scroller).paddingTop) - scroller.scrollTop);
        return {
          bandAtTop: Math.abs(band.getBoundingClientRect().top - (top + inset)) < 0.5,
          uncovered,
        };
      },
      { ratio, header: SEGMENT_HEADER },
    );

  for (const ratio of [0, 0.5, 1])
    expect(await scrolledTo(ratio), `流した割合 ${ratio}`).toEqual({ bandAtTop: true, uncovered: [] });
});

import { expect, test, type Page } from "@playwright/test";
import { translate } from "@/i18n/config";
import { ROAD_LINE_SOURCE_ID, ROAD_LINE_TILE_LAYER } from "@/features/map/scene/groups/roadLines";
import type { TimeFrames } from "@/features/map/regionApi";
import { WIDE_TIME_FRAMES } from "@/testing/timeFrames";
import { API_BASE, BASEMAP_ORIGIN, installApiMocks } from "./apiMocks";
import { settledScreenPoint } from "./rideMap";
import {
  MAIN_MAP_CANVAS,
  allLayersOn,
  doneJobFixture,
  openMapApp,
  routeGenerateResponseFixture,
  runGeneration,
  seedStoredState,
  setDeparture,
  tomorrowJst,
  waitForMapLoaded,
} from "./fixtures";

// 地図（MapLibre）が実ブラウザでしか見せない挙動（パターン4 観点2）。単体テストの代役地図は
// Worker・描画・スタイル検証・`idle`・canvasへの実クリックを持たないため、ここでしか確かめられない。

/** 描けたかを見分けるための塗り色。基礎地図・アプリのUIが使わない色にする。 */
const PROBE_FILL = { r: 255, g: 0, b: 255 };

/**
 * 地図のcanvasが見えている範囲のうち、`PROBE_FILL`で塗られた画素の割合。
 * MapLibreは既定で描画バッファを保持しないため`toDataURL`は空を返す。画面の写しを取り、
 * ページの2D canvasで画素へ戻して数える。
 */
async function probeFillRatio(page: Page): Promise<number> {
  const canvas = page.locator(MAIN_MAP_CANVAS);
  const png = (await canvas.screenshot()).toString("base64");
  return page.evaluate(
    async ({ png, fill }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const scratch = document.createElement("canvas");
      scratch.width = image.width;
      scratch.height = image.height;
      const context = scratch.getContext("2d");
      if (!context) return 0;
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, image.width, image.height);
      let hits = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (
          Math.abs(data[i] - fill.r) < 8 &&
          Math.abs(data[i + 1] - fill.g) < 8 &&
          Math.abs(data[i + 2] - fill.b) < 8
        ) {
          hits += 1;
        }
      }
      return hits / (data.length / 4);
    },
    { png, fill: PROBE_FILL },
  );
}

// 「描けた」＝GeoJSONソースの面が画素として出たこと。GeoJSONの取り込みはWorkerが行うため、
// Workerの読み込みに失敗すると（本番ビルドでWorkerのURLが404になる等）canvasは残ったまま
// この色が1画素も出ない。DOMの状態・canvasの有無・サイズは、その状態でも変わらない。
test("地図が描ける（Workerが動き、ソースの面が画素になる）", async ({ page }) => {
  await installApiMocks(page);
  await page.route(`${BASEMAP_ORIGIN}/**`, (route) =>
    route.fulfill({
      json: {
        version: 8,
        sources: {
          probe: {
            type: "geojson",
            data: {
              type: "Feature",
              properties: {},
              geometry: {
                type: "Polygon",
                coordinates: [
                  [
                    [-179, -85],
                    [179, -85],
                    [179, 85],
                    [-179, 85],
                    [-179, -85],
                  ],
                ],
              },
            },
          },
        },
        layers: [
          {
            id: "probe",
            type: "fill",
            source: "probe",
            paint: { "fill-color": `rgb(${PROBE_FILL.r}, ${PROBE_FILL.g}, ${PROBE_FILL.b})` },
          },
        ],
      },
    }),
  );

  await page.goto("/");

  // 地図の上にはチップ・パネル等が重なるため、全面ではなく過半を条件にする。
  await expect.poll(() => probeFillRatio(page), { timeout: 20_000 }).toBeGreaterThan(0.5);
});

// sceneが組むレイヤーの式は、MapLibreが層を作るとき（式の組み立て）と、塗り・絞り込みを変えるときの検証を実ブラウザでしか通らない。
// 誤りは例外にならず、map.on("error")へ出てそのレイヤーだけが黙って描かれない
// （docs/modules/frontend/map-scene.md「MapLibreの式を組むときの前提」）。
// 宣言されたレイヤーを全部ONにして、
// 取得の失敗（sourceIdを持つ）以外の地図のエラーが1件も出ないことを見る。
test("宣言された地図レイヤーを全部ONにしても、スタイル検証のエラーが出ない", async ({ page }) => {
  const styleErrors: string[] = [];
  page.on("console", async (message) => {
    if (!message.text().includes("[map:error]")) return;
    const detail = (await message
      .args()[1]
      ?.jsonValue()
      .catch(() => null)) as { sourceId?: string } | null;
    if (!detail?.sourceId) styleErrors.push(message.text());
  });

  await installApiMocks(page);
  await seedStoredState(page, {
    ...allLayersOn(),
    // installApiMocks の費用の軸の一覧が持つレンズ。
    "ridecompass:route-style-mode": "ascent",
  });
  await page.goto("/");
  await waitForMapLoaded(page);
  // 一部のレイヤーはカタログが届いてから作られる。落ち着くのを待つ。
  await page.waitForTimeout(3000);

  expect(styleErrors).toEqual([]);
});

// ルートを収めるとき、地図の上の段（「地図に表示する情報」と色分けの段）が覆う所へルートを置かない（置くと、ルートの端が上の段の下に隠れる）。
// 右のボタンの列のように辺の一部しか覆わない部品は避けない（画面いっぱいに収めるため）。収めたあとのルートの点を地図で画面へ投影し、
// 一番上の点が、上の辺を覆う部品の下端より下にあることを見る（覆う幅は部品を名前で探して実寸で測る）。ルートは南北に長くし、
// 寄りの上限でなく縦の長さで収まる場面にする（小さなルートは上の段まで届かず、余白を見落としても通る）。
const NORTH_SOUTH_ROUTE: [number, number][] = [
  [139.7387, 35.72],
  [139.7387, 35.8],
];

test("ルートを収めるとき、地図の上の段が覆う所へルートの端を置かない", async ({ page }) => {
  const generated = routeGenerateResponseFixture();
  const routes = generated.routes.map((route) => ({
    ...route,
    geometry: { type: "LineString" as const, coordinates: NORTH_SOUTH_ROUTE },
    segments: route.segments.map((segment) => ({
      ...segment,
      geometry: { type: "LineString" as const, coordinates: NORTH_SOUTH_ROUTE },
    })),
  }));
  await openMapApp(page, {
    routes: (page) =>
      page.route("**/api/routes/generate/*", (route) =>
        route.fulfill({ json: doneJobFixture({ ...generated, routes }) }),
      ),
  });
  await runGeneration(page);
  // 地図は北を上にして収めるので、ルートの一番上の点は北の端。
  const [northLng, northLat] = NORTH_SOUTH_ROUTE[1];
  const routeTop = (await settledScreenPoint(page, { latitude: northLat, longitude: northLng })).y;

  const covers = async (name: string | RegExp) => {
    const boxes = await Promise.all((await page.getByRole("button", { name }).all()).map((b) => b.boundingBox()));
    return boxes.filter((box) => box !== null);
  };
  // 負荷の色分けのボタンは、名前の後ろに今の色分けが続く。
  const top = (
    await covers(new RegExp(`^(${translate("common.burdenPaint")}|${translate("map.overlay.listName")}$)`))
  ).map((box) => box.y + box.height);
  expect(top.length, "上の辺を覆う部品が見つからない").toBeGreaterThan(0);
  const coverBottom = Math.max(...top);
  const canvas = (await page.locator(MAIN_MAP_CANVAS).boundingBox())!;
  // ルートが上の段の近くまで届いていること（届かなければ、余白を見落としても通る）。
  expect(routeTop - coverBottom, "ルートの上端が上の段から離れすぎている").toBeLessThan(canvas.height / 4);
  expect(routeTop, "ルートの上端").toBeGreaterThanOrEqual(coverBottom);
});

// 観点2: MapLibre のタイルの取り直し。取得に失敗したベクタタイルは、ソースの URL を替えても MapLibre だけでは取り直されず、
// 読み込み中のまま残る（単体テストの代役地図はタイルを持たない）。回数の上限（429）で道のタイルを1枚断ってから時刻の枠を替え、
// そのタイルが新しい枠で取り直されて、道のソースが読み終わることを見る。
test("回数の上限で断られた道のタイルは、時刻の枠を替えると取り直されて読み終わる", async ({ page }) => {
  const boundary = `${tomorrowJst(6)}:00+09:00`;
  const frames: TimeFrames = {
    ...WIDE_TIME_FRAMES,
    road_surface: [
      { start: "2000-01-01T00:00:00+09:00", end: boundary, key: "before" },
      { start: boundary, end: "2100-01-01T00:00:00+09:00", key: "after" },
    ],
  };
  const roadTilePath = `/api/region/road-tiles/${ROAD_LINE_TILE_LAYER}/`;
  let refused: string | null = null;
  const requested: string[] = [];
  await openMapApp(page, {
    storedState: allLayersOn(),
    routes: async (page) => {
      await page.route(`${API_BASE}/api/region/time-frames`, (route) => route.fulfill({ json: frames }));
      await page.route(
        (url) => url.pathname.includes(roadTilePath),
        (route) => {
          const url = new URL(route.request().url());
          const tile = url.pathname.slice(url.pathname.indexOf(roadTilePath) + roadTilePath.length);
          requested.push(`${tile}?${url.searchParams.get("frame")}`);
          if (refused === null && url.searchParams.get("frame") === "before") {
            refused = tile;
            return route.fulfill({ status: 429, body: "" });
          }
          return route.fulfill({ status: 204, body: Buffer.alloc(0) });
        },
      );
    },
  });
  await expect.poll(() => refused, { timeout: 15_000 }).not.toBeNull();

  await setDeparture(page, tomorrowJst(10));

  await expect.poll(() => requested, { timeout: 15_000 }).toContain(`${refused}?after`);
  await expect
    .poll(() => page.evaluate((id) => window.__liveMap().isSourceLoaded(id), ROAD_LINE_SOURCE_ID), { timeout: 15_000 })
    .toBe(true);
});

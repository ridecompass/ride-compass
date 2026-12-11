import { expect, test, type Page } from "@playwright/test";
import { translate } from "@/i18n/config";
import { ROAD_LINE_SOURCE_ID, ROAD_LINE_TILE_LAYER } from "@/features/map/scene/groups/roadLines";
import type { TimeFrames } from "@/features/map/regionApi";
import { WIDE_TIME_FRAMES } from "@/testing/timeFrames";
import { API_BASE, BASEMAP_ORIGIN, installApiMocks } from "./apiMocks";
import {
  MAIN_MAP_CANVAS,
  allLayersOn,
  openMapApp,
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

// sceneが組むレイヤーの式は、MapLibreのスタイル検証（addLayer時）を実ブラウザでしか通らない。
// 検証に落ちても例外にはならず、map.on("error")へ出てそのレイヤーだけが黙って描かれない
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

// ルートが見えているかを測り・収める余白は、地図の上に重ねた部品が覆う幅を含む（含まないと、ルートの端が操作列の下に隠れる）。
// 余白はMapLibreへ渡した値をデバッグログで読み、覆う幅は部品を名前で探して実寸で測る——余白を決めた側の印とは
// 別の入力で確かめる。
test("ルートを収めるとき、地図の上の操作部品が覆う所へルートの端を置かない", async ({ page }) => {
  const fit: { padding?: Record<"top" | "bottom" | "left" | "right", number> } = {};
  page.on("console", async (message) => {
    if (!message.text().includes("[map:viewport] 線を見せる余白")) return;
    Object.assign(fit, await message.args()[1]?.jsonValue());
  });
  await installApiMocks(page);
  await seedStoredState(page, { "ridecompass:debug-enabled": "1" });
  await page.goto("/");
  await waitForMapLoaded(page);
  await runGeneration(page);
  await expect.poll(() => fit.padding, { timeout: 10_000 }).toBeDefined();

  const canvas = (await page.locator(MAIN_MAP_CANVAS).boundingBox())!;
  const covers = async (name: string | RegExp) => {
    const boxes = await Promise.all((await page.getByRole("button", { name }).all()).map((b) => b.boundingBox()));
    return boxes.filter((box) => box !== null);
  };
  const rightControls = new RegExp(
    `^(${[
      translate("map.navigation.zoomIn"),
      translate("map.navigation.zoomOut"),
      translate("map.navigation.compass"),
      translate("map.locate.label"),
    ].join("|")})$`,
  );
  const depths = {
    right: (await covers(rightControls)).map((box) => canvas.x + canvas.width - box.x),
    // 負荷の色分けのボタンは、名前の後ろに今の色分けが続く。
    top: (await covers(new RegExp(`^(${translate("common.burdenPaint")}|${translate("map.overlay.listName")}$)`))).map(
      (box) => box.y + box.height - canvas.y,
    ),
  };
  for (const [edge, values] of Object.entries(depths) as [keyof typeof depths, number[]][]) {
    expect(values.length, `${edge}の辺を覆う部品が見つからない`).toBeGreaterThan(0);
    expect(fit.padding![edge], `${edge}の余白`).toBeGreaterThanOrEqual(Math.max(...values));
  }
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

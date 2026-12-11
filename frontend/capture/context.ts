import { expect, type Locator, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { translate } from "@/i18n/config";
import { mapDisplay } from "@/types/generated/mapDisplay";
import * as costAxes from "@/testing/costAxes";
import * as fixtures from "../e2e/fixtures";
import * as states from "../e2e/states";
import { installPageHelpers } from "../e2e/pageHelpers";
import { LIVE_POINT } from "../e2e-live/live";
import { chooseLens, lensPill, SETTLE_MAP_TIMEOUT_MS, settleMap } from "../e2e-live/mapReads";
import { fileName } from "./fileName.mjs";
import { composeKeyboard } from "./keyboard";
import { RATE_LIMITED_PATIENCE_MS, upstream, type WorktreeBackend } from "./worktreeBackend";

// 脚本（scripts/capture.mjs の --script）が受け取る口。脚本はこの口だけを使い、何も読み込まない（型の読み込みは実行時に
// 消えるのでよい）。そのため作業ツリーの外に置いても、読み込みの解決に頼らずに動く。e2e の段取りと応答の雛形はモジュールごと
// 口に載せるので、そこへ足した関数は口を変えずに脚本から呼べる。

interface OpenOptions {
  /** 現在地（出発地）。既定は、モックなら e2e/apiMocks.ts: installApiMocks の地点、本物の backend なら e2e-live/live.ts: LIVE_POINT。 */
  point?: { latitude: number; longitude: number };
  /** 開いたあとに寄せる地図の倍率。 */
  zoom?: number;
  /** ON にするレイヤーの id（mapDisplay.layers と、画面の設定が配る道の線の層）。渡さないレイヤーは既定の表示のまま。 */
  layers?: string[];
  /** 開く前に入れる保存状態（localStorage）。 */
  storedState?: Record<string, string>;
  /** 開く前・モックの後に呼ぶ（後から登録したルートが先に当たるので、応答の上書きはここで足す）。 */
  routes?: (page: Page) => Promise<unknown>;
}

interface OpenAdminOptions {
  /** 選ぶタブの名前。既定は開いたときのタブ。 */
  tab?: string;
  /** 開く前・モックの後に呼ぶ。管理APIの応答（`/admin/api/…`）はここで page.route で足す（足さない管理APIは失敗の表示になる）。 */
  routes?: (page: Page) => Promise<unknown>;
}

export interface CaptureContext {
  page: Page;
  expect: typeof expect;
  /** e2e/fixtures.ts の段取りと応答（openMobileSheet・generateRoutes・doneJobFixture 等）。 */
  fixtures: typeof fixtures;
  /** e2e/states.ts の全状態の走査の段取り（installScanMocks・splice 等）。 */
  states: typeof states;
  /** src/testing/costAxes.ts の費用の軸の一覧の雛形（costAxisCatalog・costAxisEntry 等）。モックの一覧を組むときに使う（画面の設定は
   * fixtures.clientConfigFixture）。 */
  costAxes: typeof costAxes;
  /** 画面の文の辞書（frontend/messages/ja.json）を ID で引く。部品を名前で探すときに使い、画面の文を脚本へ写さない。 */
  translate: typeof translate;
  /** アプリを開き、地図の全ソースの読み終わりまで待つ。初回の案内は閉じた状態で開く。 */
  open(options?: OpenOptions): Promise<void>;
  /**
   * 管理画面（/admin）を撮影用の資格情報で開き、タブを選んで、そのタブの中身を返す。応答はモックだけで開ける（本番と本物の
   * backend は撮影用の資格情報を通さない）。選べなければ、選べるタブを並べて止まる。
   */
  openAdmin(options?: OpenAdminOptions): Promise<Locator>;
  /** 「難所を色で見る」で選べるレンズの名前（一覧の並び順）。一覧は閉じた状態で返す。 */
  lenses(): Promise<string[]>;
  /** 「難所を色で見る」のレンズを名前で選び（null は選んでいない状態へ戻す）、読み終わりまで待つ。選べなければ、選べる名前を並べて止まる。 */
  chooseLens(label: string | null): Promise<void>;
  /**
   * 「地図に表示する情報」の一覧の行の名前で凡例の内訳を開き、その内訳を返す。一覧が閉じていれば開く。`row` を渡せば、その行の説明も開く。
   * 開けなければ、選べる名前を並べて止まる。
   */
  openLegend(layer: string, row?: string): Promise<Locator>;
  /** 地図の上の経度・緯度の点を押す。その点が画面の外か、地図の上に別の部品が重なっていれば止める。 */
  clickMap(lngLat: [number, number]): Promise<void>;
  /** 地図の見えている所（部品に覆われていない所）へ経度・緯度の点を寄せてから押す。点が画面の外や部品の下に来うるときに使う。 */
  clickVisible(lngLat: [number, number]): Promise<void>;
  /**
   * 地図に描かれた、押すと開くもの（点の詳細・ルートの区間・乗り換えの帯等）を、経度・緯度を渡さずに1つ押す。
   * `target` は地図の当たり判定の対象の名前（例: "point"）で、いまの地図に無い名前を渡すと押せる名前を並べて止まる。持つレイヤーが
   * 非表示・画面に描かれていないときも止まるので、open の layers・位置・倍率で描かれる状態にしてから呼ぶ。
   */
  clickFeature(target: string): Promise<void>;
  /** 地図に描かれた道を経度・緯度を渡さずに1本長押しし、道の詳細を開く。open の layers で道の層を出し、地図が押した物を開く意味の間に
   * 呼ぶ。そうでなければ理由を出して止まる（例は examples/road-detail.ts）。 */
  longPressRoad(): Promise<void>;
  /**
   * URL が glob に当たる応答の本文を `transform` の返した JSON に替える。本物の応答を取ってから本文だけを替えるので、CORS 等の
   * ヘッダーは本物のまま残る（ヘッダーの無い応答で返すと、別オリジンの backend への取得としてブラウザが捨てる）。
   * 本物の応答が失敗（本番の backend にまだ無い経路の 404 等）なら、`transform` に undefined を渡し、返した JSON を成功（200）の
   * 応答として CORS のヘッダーを付けて返す。新しい経路の応答も、作業ツリーの版を本番の backend へ向けたまま替えられる（例は examples/place-area.ts）。
   * open より前に呼ぶ（open が開くときに取る応答も替える）。
   * 本物の backend へ向けたときに使い、モックの応答では断る（モックは open が patch より後に登録して先に当たり、patch が元の応答を
   * 取りに行く先の backend も無い）。モックの応答を替えるなら、open の routes で page.route を足し、fixtures の雛形
   * （doneJobFixture 等）を替えて返す（例は examples/cost-axes.ts）。
   * 本文を JSON として読み替えるだけなので、画像等の JSON でない応答は替えられない。作業ツリーの backend が変える、DB を読まない
   * 経路の応答は、scripts/capture.mjs の --backend で作業ツリーの backend に返させる（例は examples/jma-precipitation.ts）。
   */
  patch(glob: string, transform: (json: unknown) => unknown): Promise<void>;
  /** 画面が落ち着くまで待つ。地図があれば、カメラが止まり全ソースが読み終わるまでも待つ。 */
  settle(): Promise<void>;
  /** 今の画面（`target` を渡せばその要素だけ）を撮り、書いたファイルを返す。 */
  shot(name: string, target?: Locator): Promise<string>;
  /**
   * スマホのキーボードが出た画面に見立てて撮り、書いたファイルを返す。`field`（打つ欄）がキーボードの上に隠れず見えるだけ画面を
   * 上へずらし、下からキーボードの高さを板で覆う。ページには何も足さず、撮った画像を組み直す（ページへ板を重ねると、
   * ヘッドレスの地図の描き直しが崩れて白く抜ける）。`height` はキーボードの高さ（CSS の px。既定は e2e/fixtures.ts: KEYBOARD_HEIGHT。
   * 候補の帯や Safari の入力の補助の帯が出る欄で見せたいときは、脚本が足す）。
   */
  shotWithKeyboard(name: string, field: Locator, options?: { height?: number }): Promise<string>;
}

export type CaptureScript = (context: CaptureContext) => Promise<void>;

/**
 * 撮るときの描画の止め方。CSS のアニメーション・遷移は終わりの姿へ進めて撮る（Playwright の `animations: "disabled"`）。
 * 地図の上の部品（MapLibre の Marker）は `will-change: transform` で、Chromium は地図が動いていた間に描いた姿を止まった後も使い回すので、
 * 撮る間だけ外して描き直させる。前後の画像を画素で比べて同じかを決めるので、遷移の途中や動いていた間の姿を撮ると、変えていない画面でも一致しない。
 */
const STILL = { animations: "disabled", style: ".maplibregl-marker { will-change: auto !important; }" } as const;

/** モックの応答で撮るときに止める時刻。出発時刻の札等の今の時刻から作る文が、撮るたびに変わらないようにする。 */
const MOCKED_NOW = new Date("2026-12-11T10:00:00+09:00");

/**
 * 撮るときに止める時刻。本物の backend の応答（天気・時刻のコマ）は今の時刻のものなので、本物へ向けたときは、その時の正時に
 * 止める（同じ1時間のうちに撮った前後は一致し、応答と画面の時刻も1時間より離れない）。
 */
function captureNow(mocked: boolean): Date {
  if (mocked) return MOCKED_NOW;
  const now = new Date();
  now.setMinutes(0, 0, 0);
  return now;
}

/** 「情報」のボタンと、押すと開く一覧の名前（`MapOverlayControls`）。 */
const OVERLAY_LIST_NAME = translate("map.overlay.listName");

/** レンズの一覧の行の名前。選び損ねた直後にも呼ぶので、一覧が開いていても閉じていても読み、閉じて返す。 */
async function lensLabels(page: Page): Promise<string[]> {
  const group = page.getByRole("radiogroup", { name: translate("common.burdenPaint") });
  if (!(await group.isVisible())) await lensPill(page).click();
  // 行の文から、読み上げだけの文（.sr-only）と隠した絵を除き、chooseLens が当てる見えている名前だけにする。
  const labels = await group.getByRole("radio").evaluateAll((radios) =>
    radios.map((radio) => {
      const copy = radio.cloneNode(true) as HTMLElement;
      copy.querySelectorAll(".sr-only, [aria-hidden='true']").forEach((node) => node.remove());
      return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
    }),
  );
  await page.keyboard.press("Escape");
  await expect(group).toBeHidden();
  return labels;
}

async function ariaLabels(scope: Page | Locator, suffix: string): Promise<string[]> {
  const labels = await scope
    .getByRole("button", { name: new RegExp(`${suffix}$`) })
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label") ?? ""));
  return labels.filter((label) => label.endsWith(suffix)).map((label) => label.slice(0, -suffix.length));
}

/** 地図の読み終わりを待つ上限（ms）。回数の上限で断られたタイルを upstream が待って取り直す間のぶん長く待つ。 */
const MAP_SETTLE_TIMEOUT = SETTLE_MAP_TIMEOUT_MS + RATE_LIMITED_PATIENCE_MS;

export async function captureContext(
  page: Page,
  { out, mocked, worktreeBackend }: { out: string; mocked: boolean; worktreeBackend: WorktreeBackend | null },
): Promise<CaptureContext> {
  let count = 0;
  const nextFile = (name: string) => {
    count += 1;
    return path.join(out, `${count}-${fileName(name)}.png`);
  };
  // Date.now と new Date() だけを止め、タイマーと地図の動きは進める（Playwright の clock.setFixedTime）。開く前に止め、脚本が
  // open を使わずに開いたページにも効かせる。時刻の進みに頼る脚本は page.clock.setSystemTime で流し直す。
  await page.clock.setFixedTime(captureNow(mocked));
  // 脚本が open を使わずに開いたページ（管理画面・地図の無いページ）でも settle を使えるように、どのページにも入れる。
  await page.addInitScript(installPageHelpers);
  await page.addInitScript(fixtures.installMapFinder);
  const settle = async () => {
    if ((await page.locator(fixtures.MAIN_MAP).count()) > 0) await settleMap(page, { timeout: MAP_SETTLE_TIMEOUT });
    else await page.evaluate(() => window.__e2e.settle());
  };
  return {
    page,
    expect,
    fixtures,
    states,
    costAxes,
    translate,
    settle,
    async open({ point, zoom, layers = [], storedState, routes } = {}) {
      // 道の線の層は画面の設定が配るので、前もって照らせるのはモックの層だけ（本物の backend の層は開いた画面が決める）。
      const layerIds: string[] = [...mapDisplay.layers, ...fixtures.E2E_ROAD_LAYERS].map(({ id }) => id);
      const unknown = mocked ? layers.filter((id) => !layerIds.includes(id)) : [];
      if (unknown.length > 0) {
        throw new Error(`知らないレイヤー: ${unknown.join(" / ")}。選べるレイヤー: ${layerIds.join(" / ")}`);
      }
      if (mocked) await fixtures.installApiMocks(page);
      else await fixtures.signInAsConsented(page);
      if (point || !mocked) {
        await page.context().grantPermissions(["geolocation"]);
        await page.context().setGeolocation(point ?? LIVE_POINT);
      }
      if (routes) await routes(page);
      await fixtures.seedStoredState(page, {
        ...fixtures.INTRO_CLOSED,
        ...(layers.length > 0
          ? { "ridecompass:layer-visibility": JSON.stringify(Object.fromEntries(layers.map((id) => [id, true]))) }
          : {}),
        ...storedState,
      });
      await page.goto("/");
      await expect(page.locator(fixtures.MAIN_MAP)).toBeVisible({ timeout: 60_000 });
      await expect(page.getByText(translate("map.load.loading"))).toBeHidden({ timeout: 60_000 });
      await settle();
      if (zoom !== undefined) {
        await page.evaluate((z) => window.__liveMap().jumpTo({ zoom: z }), zoom);
        await settle();
      }
    },
    async openAdmin({ tab, routes } = {}) {
      // 資格情報は scripts/capture.mjs が手元で起動する版へ渡したもの。
      const { ADMIN_BASIC_AUTH_USERNAME: username, ADMIN_BASIC_AUTH_PASSWORD: password } = process.env;
      if (!mocked || !username || !password) {
        throw new Error("管理画面はモックの応答でだけ開ける（--app production と --api を外す）");
      }
      await fixtures.installApiMocks(page);
      if (routes) await routes(page);
      await page.setExtraHTTPHeaders({
        Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`,
      });
      await page.goto("/admin");
      // タブの中身にも入れ子のタブがあるので、一番外の並びで選ぶ。
      const tabs = page.getByRole("tablist").first();
      await expect(tabs).toBeVisible();
      if (tab !== undefined) {
        const trigger = tabs.getByRole("tab", { name: tab, exact: true });
        if (!(await trigger.isVisible())) {
          const names = await tabs.getByRole("tab").allInnerTexts();
          throw new Error(`管理画面のタブ「${tab}」を選べない。選べるタブ: ${names.join(" / ")}`);
        }
        await trigger.click();
      }
      const selected = await tabs.getByRole("tab", { selected: true }).innerText();
      return page.getByRole("tabpanel", { name: selected.trim(), exact: true });
    },
    lenses: () => lensLabels(page),
    async chooseLens(label) {
      try {
        await chooseLens(page, label);
      } catch (error) {
        // 一覧も開けなければ、選べなかった元の失敗を出す。
        const labels = await lensLabels(page).catch(() => ["（一覧を開けない）"]);
        throw new Error(`レンズ「${label}」を選べない。選べるレンズ: ${labels.join(" / ")}`, { cause: error });
      }
      await settle();
    },
    async openLegend(layer, row) {
      const details = translate("map.legend.rowDetails", { label: layer });
      const trigger = page.getByRole("button", { name: details, exact: true });
      // 行の ▾ は「地図に表示する情報」の一覧にある。
      const list = page.getByRole("dialog", { name: OVERLAY_LIST_NAME, exact: true });
      if (!(await list.isVisible())) await page.getByRole("button", { name: OVERLAY_LIST_NAME, exact: true }).click();
      await expect(list).toBeVisible();
      if (!(await trigger.isVisible())) {
        throw new Error(
          `凡例「${layer}」を開けない。選べる凡例: ${(await ariaLabels(list, translate("map.legend.rowDetails", { label: "" }))).join(" / ")}`,
        );
      }
      // 内訳は一覧の行のすぐ下に開く。
      const panel = page.getByRole("region", { name: details });
      if (!(await panel.isVisible())) await trigger.click();
      await expect(panel).toBeVisible();
      if (row !== undefined) {
        const info = panel.getByRole("button", {
          name: translate("map.legend.descriptionToggle", { label: row, open: "false" }),
          exact: true,
        });
        if (!(await info.isVisible())) {
          const rows = await ariaLabels(panel, translate("map.legend.descriptionToggle", { label: "", open: "false" }));
          // 行が1つも無ければ、内訳が出している文を添えて、止まった原因を読めるようにする。
          const shown = rows.length > 0 ? rows.join(" / ") : `（無い。内訳の文: ${(await panel.innerText()).trim()}）`;
          throw new Error(`凡例「${layer}」の行「${row}」の説明を開けない。説明のある行: ${shown}`);
        }
        await info.click();
      }
      return panel;
    },
    async clickMap(lngLat) {
      await fixtures.clickMap(page, lngLat);
    },
    async clickVisible(lngLat) {
      await states.clickVisible(page, lngLat);
    },
    async clickFeature(target) {
      // 生成・レイヤーの切り替えの直後は、まだ描かれていない。
      await settle();
      await fixtures.clickFeature(page, target);
    },
    async longPressRoad() {
      await settle();
      await fixtures.longPressRoad(page);
    },
    async patch(glob, transform) {
      if (mocked) {
        throw new Error(
          "patch はモックの応答では使えない（モックが先に当たり、元の応答を取る backend も無い）。open の routes で page.route を足して替える（例は examples/cost-axes.ts）",
        );
      }
      await page.route(glob, async (route) => {
        // 後から登録したこのルートが先に当たるので、作業ツリーの backend へ向けるパスも、ここで向けて取る。
        const response = await upstream(page, route, worktreeBackend);
        if (response.ok()) {
          await route.fulfill({ response, json: await transform(await response.json()) });
          return;
        }
        // 本物の backend にまだ無い経路（404 等）。失敗の状態を引き継ぐと替えた本文も失敗として読まれるので、成功で返す。
        await route.fulfill({ json: await transform(undefined), headers: { "access-control-allow-origin": "*" } });
      });
    },
    async shot(name, target) {
      const file = nextFile(name);
      await (target ?? page).screenshot({ path: file, ...STILL });
      console.log(`[capture] ${file}`);
      return file;
    },
    async shotWithKeyboard(name, field, { height: keyboard = fixtures.KEYBOARD_HEIGHT } = {}) {
      const viewport = page.viewportSize();
      const box = await field.boundingBox();
      if (!viewport || !box) throw new Error(`「${name}」: 打つ欄が画面に無い`);
      if (keyboard <= 0 || keyboard >= viewport.height) {
        throw new Error(`「${name}」: キーボードの高さ ${keyboard} は画面の高さ ${viewport.height} の中に収まらない`);
      }
      // 見える範囲は、レイアウトの下端より下へはずれない。
      const shift = Math.min(keyboard, Math.max(0, box.y + box.height - (viewport.height - keyboard)));
      const image = await composeKeyboard(page, await page.screenshot(STILL), viewport, { shift, keyboard });
      const file = nextFile(name);
      await writeFile(file, image);
      console.log(`[capture] ${file}`);
      return file;
    },
  };
}

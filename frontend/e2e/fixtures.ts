import { expect, type Locator, type Page } from "@playwright/test";
import type { components } from "@/types/generated/api";
import {
  amedasObservationFixture,
  clientConfigFixture,
  doneJobFixture,
  E2E_ROAD_LAYERS,
  gridPointTodayFixture,
} from "./mockResponses";
import { installMapFinder } from "./liveMap";
import { BASEMAP_STYLE_URL } from "@/components/BaseMap/basemapStyle";
import { translate } from "@/i18n/config";
import { accountStatus } from "@/testing/accountStatus";
import { TWO_COST_AXES } from "@/testing/costAxes";
import { WIDE_TIME_FRAMES } from "@/testing/timeFrames";
import { mapDisplay } from "@/types/generated/mapDisplay";
import regionTileConfig from "@/types/generated/region-tile-config.json";
import nextConfig from "../next.config";

// 応答の雛形と地図を押す段取りは別のファイルが持ち、ここから出し直す（撮影の口 `capture/context.ts` の `fixtures` は
// このモジュールごと載せるので、脚本はどれもここから呼べる）。
export * from "./mockResponses";
export * from "./liveMap";

// CIのE2Eスモークテストは「実バックエンド＋実外部API（
// OpenFreeMap・国土地理院）」には依存しない。APIコントラクトの正しさはCIのapi-contractジョブ
// （OpenAPIドリフト検知）が別途担保しており、E2Eはフロントの画面挙動（生成→表示、
// レイヤー切替）だけを決定的に検証する。バックエンドプロセスの起動・DB・APIキーが
// 不要になるぶん、CIが速く安定する。

/** モックを当てるbackendの宛先。試すアプリがビルドに焼き込んだ宛先（`NEXT_PUBLIC_API_URL`）と同じでないと、モックが当たらない。
 * CIは本番の宛先を焼き込んだ像の中身を試すので、その宛先を`E2E_API_BASE`で渡す。 */
export const API_BASE = process.env.E2E_API_BASE ?? "http://localhost:8000";

/** 基礎地図の配信元。画面はここから直にスタイル・タイル・スプライト・書体を読む。 */
export const BASEMAP_ORIGIN = new URL(BASEMAP_STYLE_URL).origin;

/** 色別標高図の配信元（国土地理院）。画面はここから直にタイルを読む。 */
const GSI_RELIEF_ORIGIN = new URL(regionTileConfig.gsi.relief.tile_url).origin;

/**
 * 自分の状態（`GET /api/me`）を、ログインして今の規約の版に同意した人として返す。地図の画面はこの人にだけ開き、ほかの人には
 * 最初の画面を出す（`src/features/account/AccountGate/AccountGate.tsx`）。本物の backend へ向けて開くとき（e2e-live・撮影）も、
 * この応答だけを差し替えて地図の画面まで進める。
 */
export async function signInAsConsented(page: Page): Promise<void> {
  await page.route("**/api/me", (route) => route.fulfill({ json: accountStatus({ google_client_id: null }) }));
}

/**
 * バックエンド・外部APIへの依存を断ち切るネットワークモックを登録する。
 * 各テストの冒頭（page.goto前）で呼ぶ。ここの応答はアプリを起動して画面を進めるための
 * 既定値であり、テストが判定する値を持たせない（.claude/rules/testing-e2e.md パターン4）。
 * テストが自分の値を返すときは、この後に同じURLへ`page.route`を登録する（後から登録した
 * ルートが先に当たる）。
 */
export async function installApiMocks(page: Page): Promise<void> {
  // 現在地を渡す。位置が取れない間は出発地が仮の地点のままで、生成が断られる。地点は候補の線の始点。
  await page.context().grantPermissions(["geolocation"]);
  await page.context().setGeolocation({ latitude: 35.7597, longitude: 139.7387 });

  // どのモックにも当たらないbackendへの要求は、ブラウザの外へ出さずに接続の拒否で返す（後から登録したルートが先に
  // 当たるので、最初に置いたこれは残りだけに当たる）。宛先が本番のbackendでも、要求は本番へ届かない。
  await page.route(`${API_BASE}/**`, (route) => route.abort("connectionrefused"));

  await page.route(`${API_BASE}/health`, (route) => route.fulfill({ json: { status: "ok" } }));
  await signInAsConsented(page);

  await page.route(`${API_BASE}/api/weather/amedas*`, (route) => route.fulfill({ json: amedasObservationFixture() }));
  // `*` は `/` を越えないので、`/api/weather/...` の口には当たらない。
  await page.route(`${API_BASE}/api/weather?*`, (route) => route.fulfill({ json: gridPointTodayFixture() }));
  // 警告バッジ3種は「警告なし」の成功応答にする。応答しないと取得失敗の印がヘッダーに出る。
  const noWarnings: components["schemas"]["WeatherWarnings"] = { warnings: [], valid_area: null };
  const noWbgt: components["schemas"]["WbgtStatus"] = { reading: null, valid_area: null };
  const noFlood: components["schemas"]["FloodForecasts"] = { forecasts: [], valid_area: null };
  await page.route(`${API_BASE}/api/weather/warnings*`, (route) => route.fulfill({ json: noWarnings }));
  await page.route(`${API_BASE}/api/weather/wbgt*`, (route) => route.fulfill({ json: noWbgt }));
  await page.route(`${API_BASE}/api/weather/flood-forecast*`, (route) => route.fulfill({ json: noFlood }));
  // ルートを通る時刻の警報級の見込みも、通る区域が無い成功応答にする（選んだ候補があると取りに行く）。
  const noRouteTimeline: components["schemas"]["RouteWarningTimeline"] = { areas: [] };
  await page.route(`${API_BASE}/api/weather/route-warning-timeline`, (route) =>
    route.fulfill({ json: noRouteTimeline }),
  );

  // ルート生成はジョブで動く。POST（ジョブ投稿）は
  // 即座にjob_idを返し、GET .../generate/{job_id}（ポーリング）は1回目から
  // status="done"を返す（e2eはUI操作の疎通確認が目的で、待ち状態の遷移自体は
  // frontend/src/features/route/routeApi.test.tsが検証するためここでは再現しない）。
  await page.route(`${API_BASE}/api/routes/generate`, (route) =>
    route.fulfill({ status: 202, json: { job_id: "e2e-fake-job" } }),
  );
  await page.route(`${API_BASE}/api/routes/generate/*`, (route) => route.fulfill({ json: doneJobFixture() }));

  await page.route(`${API_BASE}/api/client-config*`, (route) => route.fulfill({ json: clientConfigFixture() }));
  // 費用の軸は登坂と振動の2本（`src/testing/costAxes.ts: TWO_COST_AXES`）。
  await page.route(`${API_BASE}/api/cost-axes*`, (route) => route.fulfill({ json: TWO_COST_AXES }));
  // 時刻で変わる値のコマ。路面タイルもレンズも、どの出発時刻も1つのコマで覆う。
  await page.route(`${API_BASE}/api/region/time-frames`, (route) => route.fulfill({ json: WIDE_TIME_FRAMES }));

  // 地点の行が、置いた位置の辺りを引く。辺り無し（境界の外）で答える。
  await page.route(`${API_BASE}/api/place-area*`, (route) => route.fulfill({ json: { area: null } }));

  // Next.jsのrewritesでbackendへ中継される経路（タイル・時刻一覧等）。モックしないと、E2Eの
  // サーバーの中継が接続拒否をログへ出し続ける。経路は next.config.ts の宣言から取り、中身無しで
  // 返す。応答に中身が要る経路は、この後で個別に上書きする（後から登録したルートが先に当たる）。
  for (const { source } of await rewriteRules()) {
    await page.route(`**${source.replace("/:path*", "/**")}`, (route) =>
      route.fulfill({ status: 204, body: Buffer.alloc(0) }),
    );
  }

  // 基礎地図の配信元（OpenFreeMap）への要求を、sources/layersの空の自己完結スタイルで応答する
  // （外部タイル・グリフ・スプライトへの追加リクエストが起きない。地図の見た目は検証対象外）。
  await page.route(`${BASEMAP_ORIGIN}/**`, (route) => route.fulfill({ json: { version: 8, sources: {}, layers: [] } }));
  // 色別標高図の配信元（国土地理院）への要求も外へ出さず、中身無しで返す（取り次ぐタイルの口と同じ扱い）。
  await page.route(`${GSI_RELIEF_ORIGIN}/**`, (route) => route.fulfill({ status: 204, body: Buffer.alloc(0) }));

  // 気象庁の時刻一覧は配列が要る。空の配列（取得できたが時刻が無い）で返す。
  await page.route(
    (url) => url.pathname.startsWith("/api/jma-tile/") && url.pathname.includes("/targetTimes"),
    (route) => route.fulfill({ json: [] }),
  );
}

async function rewriteRules(): Promise<{ source: string }[]> {
  const rules = (await nextConfig.rewrites?.()) ?? [];
  return Array.isArray(rules)
    ? rules
    : [...(rules.beforeFiles ?? []), ...(rules.afterFiles ?? []), ...(rules.fallback ?? [])];
}

// ここから下は「UIを見たい場所まで進める」導線のヘルパー。テストごとに書き直すと、
// UIの中身とは無関係な段取り（板の顔を移す・生成の完了を待つ）で落ちて時間を使うため、
// 1箇所へ集約する。

/** スマホ縦持ち相当。useIsMobile（CSSの`--breakpoint-mobile`より狭い幅で立つ`--is-mobile`の旗）のモバイル分岐に入る幅。 */
export const MOBILE_VIEWPORT = { width: 390, height: 812 };

/** モバイルの地図の下の板の顔ごとの、板のアクセシブル名。 */
const MOBILE_SHEET_NAMES = {
  settings: translate("route.settingsTabs.label"),
  outcome: translate("route.outcome.list"),
} as const;

/** モバイルの地図の下の板の顔。 */
export type MobileSheetName = keyof typeof MOBILE_SHEET_NAMES;

/**
 * localStorageの初期値を流し込む（goto前に呼ぶ）。保存される画面状態（レイヤーのON/OFF・
 * 重みづけ等、page.tsxのStorage key定数）は、クリックで作らずここで与える。
 * 値はuseStoredStateのserializeが書く形式そのもの（キーによって生文字列とJSONがある）。
 */
export async function seedStoredState(page: Page, entries: Record<string, string>): Promise<void> {
  await page.addInitScript((items) => {
    for (const [key, value] of Object.entries(items)) {
      window.localStorage.setItem(key, value);
    }
  }, entries);
}

/** 初回の案内（地図の上に重なる）を閉じた保存状態。 */
export const INTRO_CLOSED: Record<string, string> = { "ridecompass:first-visit-intro-closed": "true" };

/** 全レイヤーONとデバッグログ（`[map:error]`を読むため）の保存状態。道の線の層は画面の設定が配るので、開く先の画面の設定の
 * 層を渡す（既定はモックの層）。 */
export function allLayersOn(roadLayers: readonly { id: string }[] = E2E_ROAD_LAYERS): Record<string, string> {
  const ids = [...mapDisplay.layers, ...roadLayers].map(({ id }) => id);
  return {
    "ridecompass:debug-enabled": "1",
    "ridecompass:layer-visibility": JSON.stringify(Object.fromEntries(ids.map((id) => [id, true]))),
  };
}

/**
 * スマホのキーボードの高さ（CSS の px）。Apple は高さを公開せず、アプリには実行時に測るよう求めるので、出どころは
 * 実測: iOS 27 のシミュレータで、6.1 型の iPhone（17e・18 Pro）の英字のキーボードが 301pt（変換の候補の帯なし。
 * https://github.com/Saffsanity/sill/pull/30 のコミット 9ee69c7）。
 */
export const KEYBOARD_HEIGHT = 301;

type OpenOptions = { storedState?: Record<string, string>; routes?: (page: Page) => Promise<unknown> };

/**
 * 今のビューポートでアプリを開き（APIモックの登録・goto）、地図の読み込みが終わるまで待つ。`window.__liveMap()`で地図を引ける。
 * `routes`は既定のモックの後・goto前に呼ばれる——テストが判定に使う応答や、置き直す現在地はここで与える。
 * 呼んだ直後は、まだクリックが効かない（ハイドレーション前の）可能性がある——
 * 操作はopenMobileSheet等のヘルパー経由で行う。
 * 初回の案内（地図の上に重なる）は閉じた状態で開く。
 */
export async function openMapApp(page: Page, { storedState, routes }: OpenOptions = {}): Promise<void> {
  await installApiMocks(page);
  if (routes) await routes(page);
  await seedStoredState(page, { ...INTRO_CLOSED, ...storedState });
  await page.addInitScript(installMapFinder);
  await page.goto("/");
  await waitForMapLoaded(page);
}

/** 開いた画面の地図の読み込み中の札が消えるまで待つ。 */
export async function waitForMapLoaded(page: Page): Promise<void> {
  // 入口の門が開くまで地図の画面は読み上げの木の外（`inert`）にあり、札を役割では引けないので、文で待つ。
  await expect(page.getByText(translate("map.load.loading"))).toBeHidden({
    timeout: 15_000,
  });
}

/** モバイル幅（`MOBILE_VIEWPORT`）で`openMapApp`する。 */
export async function openMobileApp(page: Page, options: OpenOptions = {}): Promise<void> {
  await page.setViewportSize(MOBILE_VIEWPORT);
  await openMapApp(page, options);
}

/** 板の顔ごとの、もう一方の顔からその顔へ移るボタン（「条件を変える」は後ろに並んでいる候補を作った条件の要約が、
 * 「候補へ戻る」は候補の件数が続く）。 */
const MOBILE_FACE_SWITCH: Record<MobileSheetName, RegExp> = {
  settings: new RegExp(`^${translate("route.panels.changeConditions")}`),
  outcome: new RegExp(`^${translate("route.panels.backToOutcome")}`),
};

/** 条件の列の出発時刻のボタン（名前の後ろに今の値が続く）。 */
export const DEPARTURE = new RegExp(
  `^${translate("conditions.bar.withValue", { name: translate("conditions.departure.name"), value: "" })}`,
);

/** 翌日の日本時間`hour`時（datetime-localの値）。予報の範囲に収まり、実行した時刻に左右されない。 */
export function tomorrowJst(hour: number): string {
  const jst = new Date(Date.now() + 9 * 3600_000 + 24 * 3600_000);
  return `${jst.toISOString().slice(0, 10)}T${String(hour).padStart(2, "0")}:00`;
}

/** 条件の列で、出発時刻を`value`（datetime-localの値）にする。 */
export async function setDeparture(page: Page, value: string): Promise<void> {
  await page.getByRole("button", { name: DEPARTURE }).click();
  await page.getByLabel(translate("conditions.departure.input")).fill(value);
  await page.keyboard.press("Escape");
  await expect(page.getByLabel(translate("conditions.departure.input"))).toBeHidden();
}

/** 作るボタンの名前（条件を変えた印の文が後ろに続くことがあるので頭で合わせる）。 */
const GENERATE_BUTTON = new RegExp(`^${translate("route.generate.name")}`);

/**
 * 地図の下の板を`name`の顔にして返す（既にその顔なら何もしない）。もう一方の顔の見出しの行のボタンで移る。
 * ハイドレーション前のクリックは画面に何も起こさないため、「押して移るまで」を再試行する（固定のwaitForTimeoutを置かない）。
 */
export async function openMobileSheet(page: Page, name: MobileSheetName) {
  const sheet = page.getByRole("region", { name: MOBILE_SHEET_NAMES[name] });
  await expect(async () => {
    if (!(await sheet.isVisible())) {
      // 操作の待ちに上限を付けないと、押せない間に1回の試みが終わらず、toPass がやり直せない。
      await page.getByRole("button", { name: MOBILE_FACE_SWITCH[name] }).click({ timeout: 2000 });
    }
    await expect(sheet).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  return sheet;
}

/** 開いている地図の下の板を中の段へ広げる（経由地・行の右の操作・「詳しい条件」は中の段でだけ出る。閉じた段からは2度押す）。 */
export async function expandMobileSheet(sheet: Locator) {
  const grip = sheet.getByRole("button", { name: translate("common.bottomSheet.handle") });
  for (let i = 0; i < 2 && (await grip.getAttribute("aria-expanded")) !== "true"; i++) await grip.click();
  await expect(grip).toHaveAttribute("aria-expanded", "true");
}

/** 地図の下の板を「ルート設定」の顔の中の段にし、「詳しい条件」を押して、その板を返す。 */
export async function openMobileDetails(page: Page): Promise<Locator> {
  const sheet = await openMobileSheet(page, "settings");
  await expandMobileSheet(sheet);
  await sheet.getByRole("button", { name: translate("route.routeForm.details"), exact: true }).click();
  return sheet;
}

/** 地図の下の板を「ルート設定」の顔の中の段にし、`tab`（`route.settingsTabs` の名前）のタブを選んで、その板を返す。タブは、
 * 中の段の「詳しい条件」から出る。 */
export async function openMobileSettingsTab(page: Page, tab: string): Promise<Locator> {
  const sheet = await openMobileSheet(page, "settings");
  await expandMobileSheet(sheet);
  const trigger = sheet.getByRole("tab", { name: tab, exact: true });
  if (!(await trigger.isVisible())) await openMobileDetails(page);
  await trigger.click();
  await expect(trigger).toHaveAttribute("aria-selected", "true");
  return sheet;
}

/**
 * 「ルート設定」（スマホ幅は地図の下の板、それ以外は横のパネル）で距離の目標を指定してルートを生成し、候補が出た「ルートの候補」の領域を返す。
 */
export async function generateRoutes(page: Page, { distanceKm = 20 }: { distanceKm?: number } = {}) {
  const sheet = await openMobileSheet(page, "settings");
  await setDistance(sheet, distanceKm);
  return generateInMobileSheet(page, sheet);
}

/** 「ルート設定」（スマホの板か PC の左の列。`scope`）の「▼周回」を開き、作るルートの形を`shape`にする（選ぶと吹き出しは閉じる）。 */
export async function chooseShape(scope: Page | Locator, shape: "loop" | "destination") {
  await scope.getByRole("button", { name: new RegExp(`^${translate("route.routeForm.shape")}`) }).click();
  // 吹き出しはページの直下に描く。
  const page = "page" in scope ? scope.page() : scope;
  await page.getByRole("radio", { name: translate(`route.shape.${shape}`) }).click();
}

/** 開いている「ルート設定」（周回）の1周の長さを、キー操作で`distanceKm`（5km刻み）のコマへ合わせる。目盛りが見えていなければ距離の札で
 * 吹き出しを開き、合わせたら閉じる（吹き出しは板の上の行を覆うので、開いたままだと「ルート生成」が押せない）。初めから見えていれば開け閉めしない。 */
export async function setDistance(sheet: Locator, distanceKm: number) {
  // 目盛りは板の上の吹き出し（ページの直下に描く）に開く。
  const ruler = sheet.page().getByRole("slider", { name: translate("route.routeForm.loopLength"), exact: true });
  const chip = new RegExp(`^${translate("route.routeForm.distanceChip", { loop: "true", value: "" })}`);
  const opened = !(await ruler.isVisible());
  if (opened) await sheet.getByRole("button", { name: chip }).click();
  await ruler.focus();
  await ruler.press("Home");
  for (let km = 5; km < distanceKm; km += 5) await ruler.press("ArrowRight");
  await expect(ruler).toHaveAttribute("aria-valuetext", `${distanceKm}km`);
  if (!opened) return;
  await ruler.press("Escape");
  await expect(ruler).toBeHidden();
}

/** 開いている「ルート設定」で「ルート生成」を押し、「ルートの候補」の領域に候補が出るまで（スマホ幅はその板へ移るまで）待って、その領域を返す。
 * 候補0件・失敗を見るテストと、候補が既に出ている画面は使わない。 */
export async function generateInMobileSheet(
  page: Page,
  settings: Locator,
  { timeout = 60_000 }: { timeout?: number } = {},
): Promise<Locator> {
  await settings.getByRole("button", { name: GENERATE_BUTTON }).click();
  const outcome = page.getByRole("region", { name: MOBILE_SHEET_NAMES.outcome });
  await expect(
    outcome.getByRole("listitem").first(),
    "「ルートの候補」に候補が出なかった（候補0件・失敗は窓で知らせる）",
  ).toBeVisible({ timeout });
  return outcome;
}

/** 「ルート生成」を押し、生成が終わってボタンの名前が「ルート生成」へ戻るまで待つ（実行中は進み方の名前になる）。`scope`はボタンを含む範囲
 * （スマホ幅は板、それ以外は画面）。スマホ幅で候補が出ると「ルート設定」の板を離れるので、そのときは
 * `generateInMobileSheet`を使う。 */
export async function runGeneration(
  scope: Page | Locator,
  { timeout = 60_000 }: { timeout?: number } = {},
): Promise<void> {
  await scope.getByRole("button", { name: GENERATE_BUTTON }).click();
  await expect(scope.getByRole("button", { name: GENERATE_BUTTON })).toBeVisible({ timeout });
}

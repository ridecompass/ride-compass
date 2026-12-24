import { expect, type Locator, type Page } from "@playwright/test";
import { E2E_ROAD_LAYERS } from "./mockResponses";
import { installApiMocks } from "./apiMocks";
import { installMapFinder } from "./liveMap";
import { translate } from "@/i18n/config";
import { mapDisplay } from "@/types/generated/mapDisplay";
import { HOUR_MS } from "@/lib/duration";
import { toJstLocalValue } from "@/lib/time";

// 通信の差し替え・応答の雛形・地図を押す段取りは別のファイルが持ち、ここから出し直す（撮影の口 `capture/context.ts` の `fixtures` は
// このモジュールごと載せるので、脚本はどれもここから呼べる）。
export * from "./apiMocks";
export * from "./mockResponses";
export * from "./liveMap";

// 「UIを見たい場所まで進める」導線のヘルパー。テストごとに書き直すと、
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

/** 板の顔ごとの、もう一方の顔からその顔へ移るボタン（「条件変更」は後ろに並んでいる候補を作った条件の要約が、
 * 「候補へ戻る」は候補の件数が続く）。 */
const MOBILE_FACE_SWITCH: Record<MobileSheetName, RegExp> = {
  settings: new RegExp(`^${translate("route.panels.changeConditions")}`),
  outcome: new RegExp(`^${translate("route.panels.backToOutcomeCount", { count: "\\d+" })}`),
};

/** 条件の列の出発時刻のボタン（名前の後ろに今の値が続く）。 */
export const DEPARTURE = new RegExp(
  `^${translate("conditions.bar.withValue", { name: translate("conditions.departure.name"), value: "" })}`,
);

/** 翌日の日本時間`hour`時（datetime-localの値）。予報の範囲に収まり、実行した時刻に左右されない。 */
export function tomorrowJst(hour: number): string {
  const tomorrow = toJstLocalValue(new Date(Date.now() + 24 * HOUR_MS)).slice(0, "YYYY-MM-DD".length);
  return `${tomorrow}T${String(hour).padStart(2, "0")}:00`;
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

/** 出ている地図の下の板を開いた段にする（経由地・行の右の操作・「詳細設定」は開いた段でだけ出る）。 */
export async function expandMobileSheet(sheet: Locator) {
  const grip = sheet.getByRole("button", { name: translate("common.bottomSheet.handle") });
  if ((await grip.getAttribute("aria-expanded")) !== "true") await grip.click();
  await expect(grip).toHaveAttribute("aria-expanded", "true");
}

/** 箱の位置は小数の px で返るので、箱の中かを比べるときに許す丸めの分。 */
const BOX_SLACK = 0.5;

/** `frame`の中の見えている操作（ボタン・リンク）のうち、`frame`の箱から出ているものの名前。操作が1つも無ければ落とす。 */
export async function controlsOutside(frame: Locator): Promise<string[]> {
  const outer = (await frame.boundingBox())!;
  const controls = await frame.locator("button:visible, a:visible").all();
  expect(controls.length).toBeGreaterThan(0);
  const outside: string[] = [];
  for (const control of controls) {
    const box = (await control.boundingBox())!;
    const inside =
      box.x >= outer.x - BOX_SLACK &&
      box.y >= outer.y - BOX_SLACK &&
      box.x + box.width <= outer.x + outer.width + BOX_SLACK &&
      box.y + box.height <= outer.y + outer.height + BOX_SLACK;
    if (!inside) outside.push((await control.getAttribute("aria-label")) ?? (await control.innerText()));
  }
  return outside;
}

/** 地図の下の板を「ルート設定」の顔の開いた段にし、「プリセット」の一覧の末から開いた詳細設定の板を返す。 */
export async function openMobileDetails(page: Page): Promise<Locator> {
  const sheet = await openMobileSheet(page, "settings");
  await expandMobileSheet(sheet);
  await sheet
    .getByRole("button", { name: new RegExp(`^${translate("route.profilePicker.value", { name: "" })}`) })
    .click();
  const name = translate("route.routeForm.details");
  await page.getByRole("button", { name: translate("route.profilePicker.openDetails", { details: name }) }).click();
  const details = page.getByRole("region", { name });
  await expect(details).toBeVisible();
  return details;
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

/** 開いた地点の検索の欄（`searchBox`）に`query`を打って探し、候補の一覧から名前が`name`で始まる候補を押す。 */
export async function choosePlace(searchBox: Locator, query: string, name: string) {
  await searchBox.fill(query);
  await searchBox.press("Enter");
  await searchBox
    .page()
    .getByRole("list", { name: translate("route.search.candidates") })
    .getByRole("button", { name: new RegExp(`^${name}`) })
    .click();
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

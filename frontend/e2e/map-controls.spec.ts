import { expect, test, type Page } from "@playwright/test";
import { translate } from "@/i18n/config";
import { controlsOutside, openMapApp, openMobileApp, openMobileSheet } from "./fixtures";
import { WIDTHS } from "./states";

// 地図の右の列のボタンが、ほかの部品の下に潜らず押せ、互いに重ならないこと（パターン4 観点1）。
// どちらも実寸と重なりの順番で決まり、単体テストでは見えない。押す点（中心）のヒットテストがボタン自身か子孫を返せば、上に何も重なっていない。
// 列に何のボタンが幾つ並ぶかは見ない（約束は潜らない・重ならないことで、ボタンを足し引きしても同じ）。地図の右の辺を覆う部品の中の
// ボタンを全部取り、どの2つの箱も重ならないことを見る。

const RIDE_MODE = translate("ride.mode.label");
const RIDE_ZOOM = translate("map.navigation.rideZoomShort");

type ColumnButton = { name: string; onTop: boolean; left: number; right: number; top: number; bottom: number };

/** 地図の右の辺を覆う部品の中のボタンの名前・押す点で最前面にあるか・箱。 */
async function rightColumnButtons(page: Page): Promise<ColumnButton[]> {
  const buttons = await page.locator('[data-map-overlay-edge="right"]').getByRole("button").all();
  return Promise.all(
    buttons.map((button) =>
      button.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return {
          name: el.getAttribute("aria-label") ?? el.textContent ?? "",
          onTop: hit !== null && el.contains(hit),
          left: box.left,
          right: box.right,
          top: box.top,
          bottom: box.bottom,
        };
      }),
    ),
  );
}

async function expectColumnSound(page: Page) {
  const column = await rightColumnButtons(page);
  // 列を見つけられずに素通りさせない（走行モードのボタンは、走っている間も列にある）。
  expect(column.map(({ name }) => name)).toContain(RIDE_MODE);
  expect(column.filter(({ onTop }) => !onTop)).toEqual([]);
  const overlaps = column.flatMap((a, i) =>
    column
      .slice(i + 1)
      .filter((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)
      .map((b) => `${a.name} × ${b.name}`),
  );
  expect(overlaps).toEqual([]);
}

test("スマホ: 地図の下に「ルート設定」の板を出していても、地図の右の列のボタンはほかの部品の下に潜らず、互いに重ならない", async ({
  page,
}) => {
  await openMobileApp(page);
  await openMobileSheet(page, "settings");
  await expectColumnSound(page);
});

test("PC: 地図の右の列のボタンはほかの部品の下に潜らず、互いに重ならない", async ({ page }) => {
  await page.setViewportSize(WIDTHS.desktop);
  await openMapApp(page);
  await expectColumnSound(page);
});

// 走行モードの間は、列のボタンの数が変わる（変わっても積み始めの位置が追わなければ重なる）。
test("スマホ: 走行モードの間も、地図の右の列のボタンはほかの部品の下に潜らず、互いに重ならない", async ({ page }) => {
  await openMobileApp(page);
  await page.getByRole("button", { name: RIDE_MODE }).click();
  await expect(page.getByRole("button", { name: new RegExp(`^${RIDE_ZOOM}`) })).toBeVisible();
  await expectColumnSound(page);
});

// 「地図に表示する情報」の一覧は、中身が収まらなければ画面の下端まで伸びて送る形になり、スマホでは地図の下の板と重なる。重なった所でも
// 一覧が上にあり、末尾まで押せること（重なりの順番で決まり、単体テストでは見えない）。一覧に何がどれだけ並ぶかに頼らないよう、開いた一覧の
// 上端と中身の高さを測り、画面の高さを中身が収まらない高さにする。末尾が板の上端より下にあることを先に見て、重なっていない配置で素通りさせない。
test("スマホ: 「ルート設定」の板を出したまま「地図に表示する情報」の一覧を末尾まで送っても、末尾の操作が板の下に潜らず押せる", async ({
  page,
}) => {
  await openMobileApp(page);
  await openMobileSheet(page, "settings");
  const layers = translate("map.overlay.listName");
  await page.getByRole("button", { name: layers, exact: true }).click();
  const list = page.getByRole("dialog", { name: layers, exact: true });
  // 画面の高さを、一覧の上端から中身の半分までにする（一覧は収まらず、画面の下端まで伸びる）。
  const opened = await list.evaluate((el) => ({ top: el.getBoundingClientRect().top, content: el.scrollHeight }));
  const viewport = page.viewportSize()!;
  await page.setViewportSize({
    ...viewport,
    height: Math.min(viewport.height, Math.floor(opened.top + opened.content / 2)),
  });
  const last = list.getByRole("button", { name: translate("map.overlay.clearFilters") });
  await last.scrollIntoViewIfNeeded();

  // 一覧は吹き出し（`modal`）で、開いている間ほかは読み上げから隠れるので、隠れた板も引く。
  const lowered = page.getByRole("region", { name: translate("route.settingsTabs.label"), includeHidden: true });
  const sheetTop = (await lowered.boundingBox())!.y;
  const lastBox = (await last.boundingBox())!;
  expect(lastBox.y + lastBox.height / 2).toBeGreaterThan(sheetTop);
  const onTop = await last.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit !== null && el.contains(hit);
  });
  expect(onTop).toBe(true);
});

// 「街並み」の帯は、右の列に重ならない幅に縛り、中の操作を1行に並べる。いちばん狭い幅でも、中の操作が帯の箱から出ないこと
// （実寸で決まり、単体テストでは見えない。画面の全状態の走査は、押すと出る帯を辿らず、部品が親の箱から出ることも見ない）。
test("スマホ: いちばん狭い幅でも、「街並み」の帯の中の操作は帯の箱に収まる", async ({ page }) => {
  await openMobileApp(page);
  await page.setViewportSize(WIDTHS.mobile);
  await page.getByRole("button", { name: translate("map.streetView.button") }).click();
  const bar = page.getByRole("group", { name: translate("map.streetView.bar") });
  expect(await controlsOutside(bar)).toEqual([]);
});

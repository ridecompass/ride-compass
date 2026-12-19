import { expect, test, type Page } from "@playwright/test";
import { translate } from "@/i18n/config";
import { openMapApp, openMobileApp, openMobileSheet } from "./fixtures";
import { WIDTHS } from "./states";

// 地図の右の列（拡大・縮小か走行中の縮尺から、走行モードまで）のボタンが、ほかの部品の下に潜らず押せ、互いに重ならないこと（パターン4 観点1）。
// どちらも実寸と重なりの順番で決まり、単体テストでは見えない。押す点（中心）のヒットテストがボタン自身か子孫を返せば、上に何も重なっていない。
// 重なりは、方位磁針から下で、前のボタンの下端より後のボタンの上端が上に来ないこと（走行中に列の上のボタンの数が変わったのに
// 積み始めの位置が追わなければ、方位磁針の下で重なる）。

const ZOOM_IN = translate("map.navigation.zoomIn");
const ZOOM_OUT = translate("map.navigation.zoomOut");
const COMPASS = translate("map.navigation.compass");
const RIDE_MODE = translate("ride.mode.label");
const RIDE_ZOOM = translate("map.navigation.rideZoomShort");
const HEADING_UP = translate("map.navigation.headingUpFromNorthUp");

/** 右の列のボタンの名前の頭（縮尺・向き・街並みのボタンは、名前の後ろに今の値が続く）。 */
const RIGHT_COLUMN = new RegExp(
  `^(${[
    ZOOM_IN,
    ZOOM_OUT,
    RIDE_ZOOM,
    COMPASS,
    translate("map.headingDial.resetNorth"),
    HEADING_UP,
    translate("map.locate.label"),
    translate("map.streetView.buttonShort"),
    RIDE_MODE,
  ].join("|")})`,
);

type ColumnButton = { name: string; onTop: boolean; top: number; bottom: number };

/** 走っていない間の列: 拡大・縮小と方位磁針の下に、現在地に移動・ストリートビュー・走行モードを積む。 */
const NOT_RIDING = { head: [ZOOM_IN, ZOOM_OUT], compass: COMPASS, stacked: 3 };

/** 右の列のボタンの名前・押す点で最前面にあるか・上端と下端（上から順）。地図の右の辺を覆う部品の中だけを見る。 */
async function rightColumnButtons(page: Page): Promise<ColumnButton[]> {
  const buttons = await page
    .locator('[data-map-overlay-edge="right"]')
    .getByRole("button", { name: RIGHT_COLUMN })
    .all();
  const measured = await Promise.all(
    buttons.map((button) =>
      button.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return {
          name: el.getAttribute("aria-label") ?? "",
          onTop: hit !== null && el.contains(hit),
          top: box.top,
          bottom: box.bottom,
        };
      }),
    ),
  );
  return measured.sort((a, b) => a.top - b.top);
}

/** `head`は方位磁針より上のボタンの名前、`compass`は方位磁針の名前、`stacked`はその下に積むボタンの数（走行モードまで）。 */
async function expectColumnSound(
  page: Page,
  { head, compass, stacked }: { head: string[]; compass: string; stacked: number },
) {
  const column = await rightColumnButtons(page);
  // 走行モードが列の末尾まで並んでいること（見つからない名前を素通りさせない）。
  expect(column.map(({ name }) => name)).toEqual(expect.arrayContaining([...head, compass, RIDE_MODE]));
  expect(column.at(-1)?.name).toBe(RIDE_MODE);
  expect(column.filter(({ onTop }) => !onTop)).toEqual([]);
  const fromCompass = column.slice(column.findIndex(({ name }) => name === compass));
  expect(fromCompass.length).toBeGreaterThanOrEqual(stacked + 1);
  const seams = fromCompass.slice(1).map((button, i) => ({
    seam: `${fromCompass[i].name} → ${button.name}`,
    gap: Math.round((button.top - fromCompass[i].bottom) * 10) / 10,
  }));
  expect(seams.filter(({ gap }) => gap < 0)).toEqual([]);
}

test("スマホ: 地図の下に「ルート設定」の板を出していても、地図の右の列のボタンはほかの部品の下に潜らず、互いに重ならない", async ({
  page,
}) => {
  await openMobileApp(page);
  await openMobileSheet(page, "settings");
  await expectColumnSound(page, NOT_RIDING);
});

test("PC: 地図の右の列のボタンはほかの部品の下に潜らず、互いに重ならない", async ({ page }) => {
  await page.setViewportSize(WIDTHS.desktop);
  await openMapApp(page);
  await expectColumnSound(page, NOT_RIDING);
});

// 走行モードの間は、拡大・縮小の代わりに縮尺のボタン1つを方位磁針の上に置き、その下に走行モードのボタンを積む。
test("スマホ: 走行モードの間も、地図の右の列のボタンはほかの部品の下に潜らず、互いに重ならない", async ({ page }) => {
  await openMobileApp(page);
  await page.getByRole("button", { name: RIDE_MODE }).click();
  await expect(page.getByRole("button", { name: new RegExp(`^${RIDE_ZOOM}`) })).toBeVisible();
  await expectColumnSound(page, { head: [], compass: HEADING_UP, stacked: 1 });
});

// 「地図に表示する情報」の一覧は画面の下端まで伸びるので、スマホでは地図の下の板と重なる。重なった所でも一覧が上にあり、末尾まで押せること
// （重なりの順番で決まり、単体テストでは見えない）。末尾が板の上端より下にあることを先に見て、重なっていない配置で素通りさせない。
test("スマホ: 「ルート設定」の板を出したまま「地図に表示する情報」の一覧を末尾まで送っても、末尾の操作が板の下に潜らず押せる", async ({
  page,
}) => {
  await openMobileApp(page);
  await openMobileSheet(page, "settings");
  const layers = translate("map.overlay.listName");
  await page.getByRole("button", { name: layers, exact: true }).click();
  const list = page.getByRole("dialog", { name: layers, exact: true });
  // 最初に並ぶ項目だけでは一覧が短く、板と重ならない。行の▾を全部開いて、一覧を画面の下端まで伸ばす。
  const info = list.getByRole("button", {
    name: new RegExp(`${translate("map.legend.rowDetails", { label: "" })}$`),
    expanded: false,
  });
  while ((await info.count()) > 0) await info.first().click();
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
  const frame = (await bar.boundingBox())!;
  // 箱の位置は小数の px で返るので、丸めの分だけ許す。
  const slack = 0.5;
  const controls = await bar.locator("button, a").all();
  expect(controls.length).toBeGreaterThan(0);
  const outside: string[] = [];
  for (const control of controls) {
    const box = (await control.boundingBox())!;
    const inside =
      box.x >= frame.x - slack &&
      box.y >= frame.y - slack &&
      box.x + box.width <= frame.x + frame.width + slack &&
      box.y + box.height <= frame.y + frame.height + slack;
    if (!inside) outside.push((await control.getAttribute("aria-label")) ?? (await control.innerText()));
  }
  expect(outside).toEqual([]);
});

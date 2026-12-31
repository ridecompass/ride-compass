import type { Page } from "@playwright/test";
import { expect, test } from "./test";
import { translate } from "@/i18n/config";
import {
  chooseShape,
  expandMobileSheet,
  KEYBOARD_HEIGHT,
  openMapApp,
  openMobileApp,
  openMobileSheet,
  answerPlaceSearch,
  choosePlace,
  doneJobFixture,
  MOBILE_VIEWPORT,
  OJI_CANDIDATE,
  routeGenerateResponseFixture,
  setDistance,
} from "./fixtures";

const DESTINATION = translate("common.pin.destination");
/** 目的地の行のボタンの名前（`name`は置いた地点の名前）。 */
const destinationRow = (name: string) => translate("route.pointRow.name", { title: DESTINATION, name });
const UNSET_ROW = destinationRow(translate("route.points.unset"));
const SEARCH_BOX = translate("route.search.input", { title: DESTINATION });
const SEARCH_DIALOG = translate("route.search.find", { title: DESTINATION });
const SEARCH_RESULTS = translate("route.search.candidates");

// 地点を探して置く操作と地点の小窓の、実ブラウザでしか出ない挙動（パターン4 観点1・2・3）。

// 目的地を探して置いた地点は、実際の地図のその位置にピンとして立ち、ピンを実際につかんで動かすと地点が動く（パターン4 観点2）。
// 単体テストの代役地図はピンの位置もドラッグも持たないため、ここで見る。置いた・動かした位置は、生成の要求に載る目的地で読む
// ——画面の印とは別の出口で確かめる。
test("目的地を探して置いた地点は地図のその位置にピンが立ち、ピンを動かすと目的地が動く", async ({ page }) => {
  await openMapApp(page, { routes: answerPlaceSearch([OJI_CANDIDATE]) });

  await chooseShape(page, "destination");
  await page.getByRole("button", { name: UNSET_ROW, exact: true }).click();
  const searchBox = page.getByRole("searchbox", { name: SEARCH_BOX });
  await choosePlace(searchBox, "王子", OJI_CANDIDATE.name);

  // ピンの位置（印の要素の中心）が、地図がその地点を描く位置にある。寄せる動きが終わるまで待つ。
  const pin = page.getByRole("button", { name: DESTINATION, exact: true });
  const offset = async () => {
    const box = (await pin.boundingBox())!;
    const at = await page.evaluate(
      ([lng, lat]) => {
        const map = window.__liveMap();
        const projected = map.project([lng, lat]);
        const canvas = map.getCanvas().getBoundingClientRect();
        return { x: canvas.left + projected.x, y: canvas.top + projected.y, moving: map.isMoving() };
      },
      [OJI_CANDIDATE.longitude, OJI_CANDIDATE.latitude],
    );
    return at.moving ? Infinity : Math.hypot(box.x + box.width / 2 - at.x, box.y + box.height / 2 - at.y);
  };
  await expect.poll(offset, { timeout: 10_000 }).toBeLessThan(2);

  // 落とす先の地点は、動かす前の地図で求める（ピンをつかめないと地図のほうが動き、後で求めると落とした先がずれる）。
  const box = (await pin.boundingBox())!;
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const to = { x: from.x + 80, y: from.y + 50 };
  const target = await page.evaluate(({ x, y }) => {
    const map = window.__liveMap();
    const canvas = map.getCanvas().getBoundingClientRect();
    const lngLat = map.unproject([x - canvas.left, y - canvas.top]);
    return { latitude: lngLat.lat, longitude: lngLat.lng };
  }, to);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();

  const request = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/api/routes/generate"));
  await page.getByRole("button", { name: translate("route.generate.name") }).click();
  const { destination } = (await request).postDataJSON() as { destination: { latitude: number; longitude: number } };
  // 動かした量に比べて十分小さい差なら、落とした先に動いている。
  const distance = (a: typeof target, b: typeof target) =>
    Math.hypot(a.latitude - b.latitude, a.longitude - b.longitude);
  expect(distance(destination, target)).toBeLessThan(distance(OJI_CANDIDATE, target) / 20);
});

// 地点を探す小窓を開いている間の外の押下は、閉じるだけで地図に届かない。実ブラウザの MapLibre が DOM の押しから地図の押しを作る所まで
// 止まることを、ここで見る。
test("探す小窓を開いたまま地図を押すと小窓を閉じるだけで、閉じてから押すと地点の小窓を開く", async ({ page }) => {
  await openMapApp(page);
  await chooseShape(page, "destination");
  await page.getByRole("button", { name: UNSET_ROW, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: SEARCH_DIALOG });
  await expect(dialog).toBeVisible();
  const canvas = (await page.locator(".maplibregl-canvas").boundingBox())!;
  const at = { x: canvas.x + canvas.width * 0.75, y: canvas.y + canvas.height / 2 };

  const spot = page.locator(".maplibregl-popup");
  await page.mouse.click(at.x, at.y);
  await expect(dialog).toBeHidden();
  await expect(spot).toHaveCount(0);

  await page.mouse.click(at.x, at.y);
  await expect(spot.getByRole("button", { name: translate("map.popup.spotDestination"), exact: true })).toBeVisible();
});

// 観点3（カスケードの勝ち負け）: 地点の小窓の三角は、明るい画面でも暗い画面でも本文の器と同じ面の色で塗られ、MapLibre の既定の白に
// 負けない。どちらが勝つかは MapLibre の CSS とアプリの CSS の詳細度と出力順で決まり、実ブラウザでしか決まらない。
test("地点の小窓の三角は、明るい画面でも暗い画面でも本文の器と同じ色で出る", async ({ page }) => {
  await openMapApp(page);
  const canvas = (await page.locator(".maplibregl-canvas").boundingBox())!;
  const spot = page.locator(".maplibregl-popup");
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.mouse.click(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
    await expect(spot.getByRole("button", { name: translate("map.popup.spotDestination"), exact: true })).toBeVisible();
    const colors = await spot.evaluate((popup) => {
      // 三角は、向きの名前（`maplibregl-popup-anchor-<向き>`の先頭の語）の逆の辺の枠で描かれる。
      const anchor = [...popup.classList].find((name) => name.startsWith("maplibregl-popup-anchor-"))!;
      const side = { top: "bottom", bottom: "top", left: "right", right: "left" }[
        anchor.slice("maplibregl-popup-anchor-".length).split("-")[0]
      ]!;
      const tip = popup.querySelector<HTMLElement>(".maplibregl-popup-tip")!;
      const content = popup.querySelector<HTMLElement>(".maplibregl-popup-content")!;
      return {
        tip: getComputedStyle(tip).getPropertyValue(`border-${side}-color`),
        content: getComputedStyle(content).backgroundColor,
      };
    });
    expect(colors.tip, colorScheme).toBe(colors.content);
    await page.keyboard.press("Escape");
    await expect(spot).toHaveCount(0);
  }
});

/**
 * キーボードが出たときにブラウザがすることを、見える範囲（visual viewport）の高さで見立てる。Playwright の Chromium は
 * ソフトウェアキーボードを出さないので、見える範囲を下から縮めて縮んだことを知らせる（fixed の基準は縮めない）。
 */
async function showKeyboard(page: Page): Promise<number> {
  return page.evaluate((keyboard) => {
    const viewport = window.visualViewport!;
    const height = window.innerHeight - keyboard;
    Object.defineProperty(viewport, "height", { configurable: true, get: () => height });
    viewport.dispatchEvent(new Event("resize"));
    return height;
  }, KEYBOARD_HEIGHT);
}

// 狭い画面では、行を押すと検索を画面いっぱいに開き（条件の板と重ねない）、欄へ移ってキーボードを出す。画面はキーボードの上までの
// 見える範囲いっぱいで、欄は頭にあり、候補は欄の下からキーボードの上までの中で送る。候補が多くてもキーボードに覆われずに末尾まで押せて、
// 押した候補が目的地になることを実ブラウザの寸法で見る（単体テストはレイアウトの実寸を持たない）。
test("モバイル: 目的地を打つと候補をキーボードに隠れずに選べ、選ぶと地点の行にその名前が出る", async ({ page }) => {
  const candidates = Array.from({ length: 30 }, (_, index) => ({
    kind: "facility" as const,
    level: "point" as const,
    name: `浅草寺${index + 1}`,
    area: "台東区浅草二丁目",
    latitude: 35.7148 + index * 0.001,
    longitude: 139.7967,
  }));
  // 末尾の候補を選ぶ（候補が多いと、隠れうるのは末尾の側）。
  const candidate = candidates[candidates.length - 1];
  await openMobileApp(page, {
    routes: answerPlaceSearch(candidates),
  });
  const settings = await openMobileSheet(page, "settings");
  await chooseShape(settings, "destination");
  await expandMobileSheet(settings);
  await settings.getByRole("button", { name: UNSET_ROW, exact: true }).click();
  const searchBox = page.getByRole("searchbox", { name: SEARCH_BOX });
  await expect(searchBox).toBeFocused();
  const keyboardTop = await showKeyboard(page);
  const screen = page.getByRole("dialog", { name: SEARCH_DIALOG });
  // 画面は、キーボードの上までの見える範囲いっぱいに開く（条件の板は覆われて見えない）。
  const expectFillsAboveKeyboard = () =>
    expect(async () => {
      const screenBox = (await screen.boundingBox())!;
      expect(screenBox).toEqual({ x: 0, y: 0, width: page.viewportSize()!.width, height: keyboardTop });
    }).toPass();
  await expectFillsAboveKeyboard();
  await searchBox.fill("浅草寺");
  const list = page.getByRole("list", { name: SEARCH_RESULTS });
  await expect(list).toBeVisible();
  await expectFillsAboveKeyboard();
  const box = (await searchBox.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(keyboardTop);
  const choice = list.getByRole("button", { name: new RegExp(`^${candidate.name}\\b`) });
  // 一覧の下端まで送る（中ほどへ送ると、一覧の下端がキーボードの裏にあっても見えてしまう）。
  await choice.evaluate((element) => element.scrollIntoView({ block: "end" }));
  const choiceBox = (await choice.boundingBox())!;
  expect(choiceBox.y).toBeGreaterThan(box.y + box.height);
  expect(choiceBox.y + choiceBox.height).toBeLessThanOrEqual(keyboardTop);
  await choice.click();

  await expect(settings.getByRole("button", { name: destinationRow(candidate.name), exact: true })).toBeVisible();
});

// 小窓を開いている間のブラウザの「戻る」は、アプリから離れずに小窓だけを閉じ、ルート設定の板に戻る。閉じたあと（「戻る」でも ✕ でも）の「戻る」は
// 履歴に余分な項目を残さず、アプリの前の頁へ戻る。履歴の項目の積み・戻しは実ブラウザの履歴でしか見えないので、ここで見る。
test("モバイル: 小窓を開いている間の「戻る」は小窓だけを閉じて板に戻り、閉じたあとの「戻る」はアプリから離れる", async ({
  page,
}) => {
  // アプリの前の頁を作る（離れたことを URL で読む）。
  await page.goto("about:blank");
  await openMobileApp(page);
  const appUrl = page.url();
  const settings = await openMobileSheet(page, "settings");
  await chooseShape(settings, "destination");
  await expandMobileSheet(settings);
  const searchButton = settings.getByRole("button", { name: UNSET_ROW, exact: true });
  const closeButton = page.getByRole("button", { name: translate("route.search.close") });

  await searchButton.click();
  await expect(closeButton).toBeVisible();
  await page.goBack();
  await expect(closeButton).toBeHidden();
  await expect(settings).toBeVisible();
  expect(page.url()).toBe(appUrl);

  await searchButton.click();
  await closeButton.click();
  await expect(closeButton).toBeHidden();
  await page.goBack();
  await expect(page).toHaveURL("about:blank");
});

/** 候補0件の理由。1行に収まらない長さにして、折り返した全体が見えるかを見る（本番の文は使わない）。 */
const LONG_NO_CANDIDATES_REASON =
  "出発地の近くに、条件に合う道路がありませんでした。距離を変えるか、除外した道路の種類を減らしてから試してください。";

// 観点1（収まる・押せる）: 生成を待つ間に開いた地点の検索（スマホは全面の画面、PC は小窓）があっても、押した「生成」の結果の窓は
// その前に、長い理由の文でも画面に収まって出て、閉じられる。閉じたあとも、地点の検索は開いたまま残る。
for (const [layout, viewport] of [
  ["スマホ", MOBILE_VIEWPORT],
  ["PC", null],
] as const) {
  test(`${layout}: 生成を待つ間に地点の検索を開いても、候補0件の理由の窓がその前に出て閉じられる`, async ({ page }) => {
    if (viewport) await page.setViewportSize(viewport);
    let releaseJob: () => void = () => {};
    const jobReleased = new Promise<void>((resolve) => {
      releaseJob = resolve;
    });
    await openMapApp(page, {
      routes: (page) =>
        page.route("**/api/routes/generate/*", async (route) => {
          await jobReleased;
          await route.fulfill({
            json: doneJobFixture({
              ...routeGenerateResponseFixture(),
              routes: [],
              no_candidates_reason: LONG_NO_CANDIDATES_REASON,
            }),
          });
        }),
    });
    const sheet = await openMobileSheet(page, "settings");
    await setDistance(sheet, 20);
    await sheet.getByRole("button", { name: translate("route.generate.name") }).click();
    const origin = translate("common.pin.origin");
    await sheet
      .getByRole("button", { name: new RegExp(`^${translate("route.pointRow.name", { title: origin, name: "" })}`) })
      .click();
    const searchBox = page.getByRole("searchbox", { name: translate("route.search.input", { title: origin }) });
    await searchBox.fill("浅草");
    // 窓が開くと後ろは読み上げの木から外れて役割で引けないので、開く前に要素をつかんでおく。
    const searchInput = (await searchBox.elementHandle())!;

    releaseJob();
    const notice = page.getByRole("dialog", { name: translate("route.generation.noticeTitle.empty") });
    const close = notice.getByRole("button", { name: translate("common.close") });
    await expect(close).toBeVisible();
    const onTop = await close.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return hit !== null && el.contains(hit);
    });
    expect(onTop).toBe(true);
    const reason = await notice.getByText(LONG_NO_CANDIDATES_REASON).evaluate((el) => {
      const box = el.getBoundingClientRect();
      // 文は行ごとの箱に分かれ、行の間の余白は文に当たらないので、字のある箱（幅0の改行の位置を除く）ごとの中央で重なりを見る。
      const lines = [...el.getClientRects()].filter((line) => line.width > 0);
      return {
        withinWidth: box.left >= 0 && box.right <= window.innerWidth && el.scrollWidth <= el.clientWidth,
        withinHeight: box.top >= 0 && box.bottom <= window.innerHeight,
        onTop:
          lines.length > 0 &&
          lines.every((line) => {
            const hit = document.elementFromPoint(line.left + line.width / 2, line.top + line.height / 2);
            return hit !== null && el.contains(hit);
          }),
      };
    });
    expect(reason).toEqual({ withinWidth: true, withinHeight: true, onTop: true });
    // 窓が開いている間は後ろの当たり判定が切られ（`pointer-events: none`）、重ならない所の小窓は当たり判定では見えないので、
    // 描く順で比べる。body の直下へ出た層どうしは、計算後の`z-index`、同じなら並びの後ろが前に描かれる。
    const drawOrder = (el: Element) => {
      let layer = el;
      while (layer.parentElement !== document.body) layer = layer.parentElement!;
      return [Number(getComputedStyle(layer).zIndex) || 0, [...document.body.children].indexOf(layer)];
    };
    const [noticeOrder, searchOrder] = await Promise.all([notice.evaluate(drawOrder), searchInput.evaluate(drawOrder)]);
    expect(
      noticeOrder[0] > searchOrder[0] || (noticeOrder[0] === searchOrder[0] && noticeOrder[1] > searchOrder[1]),
    ).toBe(true);

    await close.click();
    await expect(notice).toBeHidden();
    await expect(searchBox).toHaveValue("浅草");
  });
}

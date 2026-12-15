import { expect, test } from "@playwright/test";
import { translate } from "@/i18n/config";
import { MAP_OVERLAY_GROUP_LABELS } from "@/lib/mapDisplay/overlayGroups";
import {
  MOBILE_VIEWPORT,
  doneJobFixture,
  expandMobileSheet,
  openMapApp,
  openMobileApp,
  openMobileSheet,
  openMobileSettingsTab,
  routeGenerateResponseFixture,
  setDistance,
  answerPlaceSearch,
  choosePlace,
  OJI_CANDIDATE,
} from "./fixtures";

// モバイル（390px）で、要素が幅に収まり押せること（パターン4 観点1）。要素は画面外へ
// 出てもアクセシビリティツリーに残るため、役割・名前では捕まらない。幅と座標を実測する。

test("モバイル: 観測値の取得に失敗してもヘッダーが幅に収まり、メニューが押せる", async ({ page }) => {
  await openMobileApp(page, {
    routes: (page) =>
      page.route("**/api/weather/amedas*", (route) =>
        route.fulfill({ status: 503, json: { detail: "アメダス観測値の取得に失敗しました" } }),
      ),
  });

  await expect(
    page.getByRole("button", {
      // 名前の頭には、未取得の印の名前が入る。
      name: new RegExp(`${translate("conditions.weather.failedLabel", { mark: "" })}$`),
    }),
  ).toBeVisible();

  const header = page.locator("header").first();
  const size = await header.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
  expect(size.scrollWidth).toBeLessThanOrEqual(size.clientWidth);

  const menu = await page.getByRole("button", { name: translate("common.headerMenu.label") }).boundingBox();
  expect(menu).not.toBeNull();
  expect((menu?.x ?? 0) + (menu?.width ?? 0)).toBeLessThanOrEqual(MOBILE_VIEWPORT.width);
});

/** 候補0件の理由。1行に収まらない長さにして、折り返した全体が見えるかを見る（本番の文は使わない）。 */
const LONG_NO_CANDIDATES_REASON =
  "出発地の近くに、条件に合う道路がありませんでした。距離を変えるか、除外した道路の種類を減らしてから試してください。";

// 観点1（収まる・押せる）: 押した「生成」が候補を出せなかった理由の窓は、地図の下の板より前に、長い文でも画面に収まって
// 出て、閉じられる。窓の中の文はアクセシビリティツリーでは見えていても、重なり順で隠れうるので座標で見る。
test("モバイル: 候補0件の理由の窓が、開いている「ルート設定」より前に画面に収まって出て、閉じられる", async ({
  page,
}) => {
  await openMobileApp(page, {
    routes: (page) =>
      page.route("**/api/routes/generate/*", (route) =>
        route.fulfill({
          json: doneJobFixture({
            ...routeGenerateResponseFixture(),
            routes: [],
            no_candidates_reason: LONG_NO_CANDIDATES_REASON,
          }),
        }),
      ),
  });
  const sheet = await openMobileSheet(page, "settings");
  await setDistance(sheet, 20);
  await sheet.getByRole("button", { name: translate("route.generate.name") }).click();
  const notice = page.getByRole("dialog", { name: translate("route.generation.noticeTitle.empty") });
  const reason = notice.getByText(LONG_NO_CANDIDATES_REASON);
  await expect(reason).toBeVisible();

  const placement = await reason.evaluate((el) => {
    const box = el.getBoundingClientRect();
    // 文は行ごとの箱に分かれ、行の間の余白は文に当たらないので、字のある箱（幅0の改行の位置を除く）ごとの中央で重なりを見る。
    const lines = [...el.getClientRects()].filter((line) => line.width > 0);
    const onTop =
      lines.length > 0 &&
      lines.every((line) => {
        const hit = document.elementFromPoint(line.left + line.width / 2, line.top + line.height / 2);
        return hit !== null && el.contains(hit);
      });
    return {
      withinWidth: box.left >= 0 && box.right <= window.innerWidth && el.scrollWidth <= el.clientWidth,
      withinHeight: box.top >= 0 && box.bottom <= window.innerHeight,
      onTop,
    };
  });
  expect(placement).toEqual({ withinWidth: true, withinHeight: true, onTop: true });

  await notice.getByRole("button", { name: translate("common.close") }).click();
  await expect(notice).toBeHidden();
});

// 観点1（収まる）: 板を閉じた段の旅程の帯は、札と印を縮めずに横1列に並べるので、いちばん狭い幅（320px）で経由地の丸が加わり、
// 距離が3桁になっても、箱から横にはみ出さない。全状態の走査は経由地を置かないので、ここで置いて測る。
test("モバイル: 幅 320px で経由地があり距離が3桁でも、閉じた段の旅程の帯が箱に収まる", async ({ page }) => {
  await page.setViewportSize({ ...MOBILE_VIEWPORT, width: 320 });
  await openMapApp(page, {
    storedState: {
      "ridecompass:distance-km": "100",
      "ridecompass:distance-targeted": "true",
      "ridecompass:loop": "true",
    },
    routes: answerPlaceSearch([OJI_CANDIDATE]),
  });
  const sheet = await openMobileSheet(page, "settings");
  await expandMobileSheet(sheet);
  await sheet.getByRole("button", { name: translate("route.pointList.addWaypoint") }).click();
  const newWaypoint = translate("route.points.newWaypoint");
  await sheet
    .getByRole("button", {
      name: translate("route.pointRow.name", { title: newWaypoint, name: translate("route.points.unset") }),
    })
    .click();
  const searchBox = page.getByRole("searchbox", { name: translate("route.search.input", { title: newWaypoint }) });
  await choosePlace(searchBox, "王子", OJI_CANDIDATE.name);

  // つまみを下へ引くと閉じた段になる。
  const count = sheet.getByRole("button", { name: translate("route.pointList.waypointCount", { count: "1" }) });
  const grip = sheet.getByRole("button", { name: translate("common.bottomSheet.handle") });
  const g = (await grip.boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + 120, { steps: 10 });
  await page.mouse.up();
  await expect(count).toBeVisible();
  await expect(
    sheet.getByRole("button", {
      name: translate("route.routeForm.distanceChip", {
        loop: "true",
        value: translate("route.routeForm.distanceValue", { distance: "100" }),
      }),
    }),
  ).toBeVisible();

  const band = await count.evaluate((el) => {
    const row = el.parentElement!;
    return { scrollWidth: row.scrollWidth, clientWidth: row.clientWidth };
  });
  expect(band.scrollWidth).toBeLessThanOrEqual(band.clientWidth);
});

test("モバイル: 道路タブの「地図で見る」で、板を閉じた段へ下げて道路の色を避け方ごとにした項目のタブを開き、閉じた段は見出しの行の下に空きを残さない", async ({
  page,
}) => {
  await openMobileApp(page);
  const sheet = await openMobileSettingsTab(page, MAP_OVERLAY_GROUP_LABELS.road);

  await sheet.getByRole("button", { name: translate("route.hardFilter.showOnMap") }).click();

  const list = page.getByRole("dialog", { name: translate("map.overlay.listName") });
  await expect(list.getByRole("tab", { name: translate("map.overlay.layersTab") })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(list.getByRole("radio", { name: translate("map.overlay.roadColoringByAvoidance") })).toBeChecked();
  // 閉じた段の板は、見出しの行（タブの並びを持つ行）の下端で終わる（中身の枠の余白を残さない）。一覧は吹き出し（`modal`）で、
  // 開いている間ほかは読み上げから隠れるので、隠れた板も引く。
  const lowered = page.getByRole("region", { name: translate("route.settingsTabs.label"), includeHidden: true });
  await expect(
    lowered.getByRole("tab", { name: MAP_OVERLAY_GROUP_LABELS.road, exact: true, includeHidden: true }),
  ).toBeVisible();
  const gap = await lowered.evaluate((section) => {
    const header = [...section.children].find((child) => child.querySelector("[role=tablist]"))!;
    return section.getBoundingClientRect().bottom - header.getBoundingClientRect().bottom;
  });
  expect(gap).toBeLessThanOrEqual(1);
});

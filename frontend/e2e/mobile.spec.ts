import { expect, test } from "@playwright/test";
import { translate } from "@/i18n/config";
import { DISABLED_LABEL } from "@/lib/costPreference";
import { costAxisCatalog, TWO_COST_AXES } from "@/testing/costAxes";
import {
  MOBILE_VIEWPORT,
  doneJobFixture,
  expandMobileSheet,
  openMapApp,
  openMobileApp,
  openMobileSheet,
  openMobileDetails,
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

// 開いた吹き出しのボタンは板の顔が替わると隠れるので、閉じた吹き出しがフォーカスを戻せない。隠れた部品がフォーカスを受けないことは、
// 単体テストでは見えない。
test("モバイル: プリセットの一覧から詳細設定を開くと、開いたタブへフォーカスが移る", async ({ page }) => {
  await openMobileApp(page);
  const board = await openMobileDetails(page);
  await expect(board.getByRole("tab", { selected: true })).toBeFocused();
});

// 観点1（収まる）と3（カスケード）: 負荷の列は、名前の長さによらず同じ幅で分銅の底がそろう（列の高さで重く見る度合いを比べる）。
// 総合を含めないと、使わないほかの列だけが淡くなる。
test("モバイル: 詳細設定の負荷の列は名前の長さによらず同じ幅で底がそろい、総合を含めない間はほかの列だけ淡くなる", async ({
  page,
}) => {
  const [first, ...rest] = TWO_COST_AXES.axes;
  const costAxes = costAxisCatalog({ ...first, label: "路面の抵抗と段差の多さ" }, ...rest);
  await openMobileApp(page, {
    routes: (page) => page.route("**/api/cost-axes*", (route) => route.fulfill({ json: costAxes })),
  });
  const stacks = (await openMobileDetails(page)).getByRole("radiogroup");
  await expect(stacks).toHaveCount(1 + costAxes.axes.length);
  const boxes = await stacks.evaluateAll((groups) =>
    groups.map((group) => ({
      width: group.parentElement!.getBoundingClientRect().width,
      bottom: group.getBoundingClientRect().bottom,
    })),
  );
  for (const box of boxes) {
    expect(box.width).toBeCloseTo(boxes[0].width, 0);
    expect(box.bottom).toBeCloseTo(boxes[0].bottom, 0);
  }

  const opacities = () =>
    stacks.evaluateAll((groups) => groups.map((group) => Number(getComputedStyle(group.parentElement!).opacity)));
  expect(new Set(await opacities())).toEqual(new Set([1]));
  await stacks.first().getByRole("radio", { name: DISABLED_LABEL }).click();
  const [total, ...axes] = await opacities();
  expect(total).toBe(1);
  expect(Math.max(...axes)).toBeLessThan(1);
});

// 観点1（収まる）: 詳細設定の板は、2つのタブで同じ高さにし、切り替えてもタブの位置が動かない（中身の量は道のほうが多い）。
test("モバイル: 詳細設定のタブを切り替えても、板の高さとタブの位置が変わらない", async ({ page }) => {
  await openMobileApp(page);
  const board = await openMobileDetails(page);
  const boxes = () => Promise.all([board.boundingBox(), board.getByRole("tablist").boundingBox()]);
  const before = await boxes();
  await board.getByRole("tab", { selected: false }).click();
  await expect(board.getByRole("radiogroup")).toHaveCount(0);
  expect(await boxes()).toEqual(before);
});

// 観点1（収まる）: デバッグログの板は、いちばん狭い幅でも見出しを切らず、見出しの行の操作が板の箱に収まる。見出しが切れるかは
// 字の実寸で決まり、画面の全状態の走査はデバッグモードへ切り替えず、切る（`overflow: hidden`）見出しも見ない。
test("モバイル: いちばん狭い幅でも、デバッグログの板の見出しが切れず、見出しの行の操作が板に収まる", async ({
  page,
}) => {
  await page.setViewportSize({ ...MOBILE_VIEWPORT, width: 320 });
  await openMapApp(page, { storedState: { "ridecompass:debug-enabled": "1" } });
  await page.getByRole("button", { name: translate("common.headerMenu.label") }).click();
  await page.getByRole("button", { name: translate("common.headerMenu.debugConsole", { shown: "false" }) }).click();
  const level = page.getByRole("combobox", { name: translate("common.debugConsole.level") });
  await expect(level).toBeVisible();

  const header = await level.evaluate((el) => {
    const row = el.parentElement!.parentElement!;
    const panel = row.parentElement!.getBoundingClientRect();
    const title = row.querySelector("strong")!;
    const outside = [...row.querySelectorAll("button, select")].filter((control) => {
      const box = control.getBoundingClientRect();
      return box.left < panel.left || box.right > panel.right;
    });
    return { titleCut: title.scrollWidth > title.clientWidth, outside: outside.length };
  });
  expect(header).toEqual({ titleCut: false, outside: 0 });
});

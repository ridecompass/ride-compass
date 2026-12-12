import type { CaptureScript } from "../context";

// 脚本の例: 目的地へ向かう2候補の一方の区間を他方の道へ入れ替えて決め、編集で作ったルートの「元のルートとの違い」を撮る
// （モックの応答。スマホ幅は地図の下の板の候補の顔の開いた段、それ以外は横のパネル）。
//   node frontend/scripts/capture.mjs --script frontend/capture/examples/edit-difference.ts

const script: CaptureScript = async ({ page, expect, fixtures, states, translate, open, settle, shot }) => {
  const width = page.viewportSize()!.width < states.WIDTHS.desktop.width ? "mobile" : "desktop";
  // 区間を割る下限を0にして、短い候補の区間も入れ替えられるようにする。
  const config = fixtures.clientConfigFixture({ client_tuning: { "splice.min_stretch_km": 0 } });
  await open({ routes: (p) => p.route("**/api/client-config*", (route) => route.fulfill({ json: config })) });
  await states.splice(page, width);
  // 入れ替えた形で決め、入れ替えの画面が閉じるまで待つ。決めた道は編集で作ったルートとして並び、選ばれる。
  await page.getByRole("button", { name: translate("route.splice.apply") }).click();
  await expect(page.getByText(translate("route.splice.applied", { count: "1" }))).toBeHidden();
  if (width === "mobile") await fixtures.expandMobileSheet(await fixtures.openMobileSheet(page, "outcome"));
  await settle();
  await shot("編集で作ったルート");
  await shot("元のルートとの違い", page.getByRole("region", { name: translate("route.editDiff.title") }));
};

export default script;

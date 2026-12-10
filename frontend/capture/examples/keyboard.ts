import type { CaptureScript } from "../context";

// 脚本の例: スマホの幅で目的地の行から開いた検索に打って候補が出たところを、キーボードが出た画面に見立てて撮る（候補は脚本が返す応答）。
// 地図の塗りは本物の backend でしか出ないので、作業ツリーの版を本物の backend へ向けて撮る。
//   node frontend/scripts/capture.mjs --size 390x844 --api <本番の backend> --script frontend/capture/examples/keyboard.ts

const candidates = ["浅草寺", "浅草駅", "浅草橋駅", "浅草文化観光センター", "浅草演芸ホール"].map((name, index) => ({
  kind: "facility",
  level: "point",
  name,
  area: "台東区浅草",
  latitude: 35.71 + index * 0.002,
  longitude: 139.79 + index * 0.002,
}));

const script: CaptureScript = async ({ page, fixtures, translate, open, settle, shot, shotWithKeyboard, expect }) => {
  await open({
    routes: (p) => p.route("**/api/place-search*", (route) => route.fulfill({ json: { candidates } })),
  });
  const settings = await fixtures.openMobileSheet(page, "settings");
  const title = translate("common.pin.destination");
  await settings.getByRole("radio", { name: translate("route.shape.destination") }).click();
  await settings
    .getByRole("button", {
      name: translate("route.pointRow.name", { title, name: translate("route.points.unset") }),
      exact: true,
    })
    .click();
  const field = page.getByRole("searchbox", { name: translate("route.search.input", { title }) });
  await field.fill("浅草");
  await field.press("Enter");
  await expect(page.getByRole("list", { name: translate("route.search.candidates") })).toBeVisible();
  await settle();
  await shot("候補が出た");
  await shotWithKeyboard("候補が出た（キーボードあり）", field);
};

export default script;

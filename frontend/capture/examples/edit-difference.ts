import type { CaptureScript } from "../context";

// 脚本の例: 生成した周回をルート編集で逆回りにし、候補が並ぶ画面・変更したあとの画面と、決めたルートの元との差を撮る
// （モックの応答。スマホ幅は上の帯と地図の下の板、それ以外は横のパネル）。
//   node frontend/scripts/capture.mjs --script frontend/capture/examples/edit-difference.ts

const script: CaptureScript = async ({ page, fixtures, states, translate, open, settle, shot }) => {
  const width = page.viewportSize()!.width < states.WIDTHS.desktop.width ? "mobile" : "desktop";
  await open();
  await states.editRoute(page, width);
  await shot("編集の候補");
  await page.getByRole("button", { name: translate("route.edit.take") }).click();
  await settle();
  await shot("変更したルート");
  await page.getByRole("button", { name: translate("route.edit.apply") }).click();
  if (width === "mobile") await fixtures.expandMobileSheet(await fixtures.openMobileSheet(page, "outcome"));
  await settle();
  await shot("元のルートとの差");
};

export default script;

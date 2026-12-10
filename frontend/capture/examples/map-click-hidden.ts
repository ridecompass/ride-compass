import type { CaptureScript } from "../context";

// 脚本の例: デスクトップの幅で、地図の上の部品の下に来る点へ、地図を寄せてから目的地を置いて撮る（モックの応答）。
//   node frontend/scripts/capture.mjs --size 1280x800 --script frontend/capture/examples/map-click-hidden.ts

const script: CaptureScript = async ({ page, expect, translate, open, clickMap, clickVisible, settle, shot }) => {
  await open();
  const title = translate("common.pin.destination");
  const row = (name: string) =>
    page.getByRole("button", { name: translate("route.pointRow.name", { title, name }), exact: true });
  await page.getByRole("radio", { name: translate("route.shape.destination") }).click();
  // 行を押すと探す小窓が開く。小窓を閉じると、地図を押した点が目的地になる。
  await row(translate("route.points.unset")).click();
  const search = page.getByRole("dialog", { name: translate("route.search.find", { title }) });
  await expect(search).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();
  // 地図の左上の隅の点はレイヤーの切り替えの下にあり、clickMap では押せない。
  const hidden = await page.evaluate(() => window.__liveMap().unproject([40, 30]).toArray() as [number, number]);
  await expect(clickMap(hidden)).rejects.toThrow("押せない");
  await clickVisible(hidden);
  await expect(row(translate("route.points.mapPlaced"))).toBeVisible();
  await settle();
  await shot("部品の下の点に置いた目的地");
};

export default script;

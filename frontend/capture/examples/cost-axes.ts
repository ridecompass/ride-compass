import type { CaptureScript } from "../context";

// 脚本の例: モックの費用の軸の一覧を道のストレスの軸3つに、画面の設定を走行モデルの較正値に替えて、ルート設定の負荷の割合と巡航速度の
// 説明を撮る（モックの応答）。
//   node frontend/scripts/capture.mjs --script frontend/capture/examples/cost-axes.ts

const script: CaptureScript = async ({ page, fixtures, costAxes, translate, open, shot }) => {
  const catalog = costAxes.costAxisCatalog(
    ...["坂", "路面", "交通"].map((label, index) =>
      costAxes.costAxisEntry(`axis_${index}`, { ledger: "burden", label }),
    ),
  );
  const config = fixtures.clientConfigFixture({
    client_tuning: {
      "speed.mass_kg": 80,
      "speed.cda_m2": 0.32,
      "speed.max_descent_kmh": 50,
      "speed.walking_kmh": 6,
    },
  });
  await open({
    routes: async (p) => {
      await p.route("**/api/cost-axes", (route) => route.fulfill({ json: catalog }));
      await p.route("**/api/client-config*", (route) => route.fulfill({ json: config }));
    },
  });
  const sheet = await fixtures.openMobileSheet(page, "settings");
  await fixtures.expandMobileSheet(sheet);
  await sheet.getByRole("button", { name: translate("route.routeForm.details") }).click();
  await sheet.getByRole("tab", { name: translate("route.settingsTabs.weights") }).click();
  await shot("ルート設定の負荷の割合", sheet);
  const speed = translate("conditions.bar.withValue", { name: translate("conditions.speed.name"), value: "" });
  await page.getByRole("button", { name: new RegExp(`^${speed}`) }).click();
  await page.getByRole("button", { name: translate("conditions.speed.info") }).click();
  await shot("巡航速度の説明");
};

export default script;

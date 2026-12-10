import type { CaptureScript } from "../context";

// 脚本の例: 管理画面の「較正値」タブを、管理APIの応答を走行モデルの2件に替えて撮る（モックの応答）。
//   node frontend/scripts/capture.mjs --script frontend/capture/examples/admin-tuning.ts

const parameter = (id: string, label: string, unit: string, value: number) => ({
  id,
  label,
  unit,
  description: "",
  effect: "immediate",
  effect_title: "次のルート生成から反映",
  value,
});

const script: CaptureScript = async ({ openAdmin, translate, shot }) => {
  const tuning = [
    parameter("speed.mass_kg", "総質量", "kg", 72),
    parameter("speed.cda_m2", "空気抵抗 CdA", "m²", 0.32),
  ];
  const panel = await openAdmin({
    tab: translate("admin.tabs.tuning"),
    routes: (p) => p.route("**/admin/api/tuning", (route) => route.fulfill({ json: tuning })),
  });
  await panel.getByText("総質量").waitFor();
  await shot("較正値", panel);
};

export default script;

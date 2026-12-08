import type { CaptureScript } from "../context";

// 脚本の例: スマホの幅で生成して、ルート結果の板を撮る（モックの応答）。
//   node frontend/scripts/capture.mjs --script frontend/capture/examples/route-result.ts

const script: CaptureScript = async ({ page, fixtures, open, shot }) => {
  await open();
  const sheet = await fixtures.generateRoutes(page);
  await shot("ルート結果");
  await shot("ルート結果の板", sheet);
};

export default script;

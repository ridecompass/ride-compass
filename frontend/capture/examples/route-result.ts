import type { CaptureScript } from "../context";

// 脚本の例: スマホの幅で生成して、ルートの候補の板を撮る（モックの応答）。
//   node frontend/scripts/capture.mjs --script frontend/capture/examples/route-result.ts

const script: CaptureScript = async ({ page, fixtures, open, shot }) => {
  await open();
  const sheet = await fixtures.generateRoutes(page);
  await shot("ルートの候補");
  await shot("ルートの候補の板", sheet);
};

export default script;

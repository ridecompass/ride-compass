import type { CaptureScript } from "../context";

// 脚本の例: 生成して、ルートの候補を撮る（モックの応答。スマホ幅は地図の下の板、それ以外は横のパネルの候補）。
//   node frontend/scripts/capture.mjs --script frontend/capture/examples/route-result.ts

const script: CaptureScript = async ({ page, fixtures, open, settle, shot }) => {
  await open();
  const sheet = await fixtures.generateRoutes(page);
  await settle();
  await shot("ルートの候補");
  await shot("ルートの候補の板", sheet);
};

export default script;

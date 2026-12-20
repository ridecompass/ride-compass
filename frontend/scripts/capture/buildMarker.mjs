// 撮影（scripts/capture.mjs）が .next に残すビルドの印（作った版の中身と埋め込んだ環境変数）。e2e の設定（playwright.config.ts）も読むので、
// Playwright が CJS へ変換して読める形（import.meta を使わない）に保つ。

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const markerPath = (dir) => path.join(dir, ".next", "capture-build");

/** 印を書く。ほかの道具（e2e 等）の next build は .next を消してから作るので、印も消える。 */
export function markBuild(dir, build) {
  writeFileSync(markerPath(dir), build);
}

/** dir の .next が撮影の作ったビルドなら、その印。 */
export function builtWith(dir) {
  const marker = markerPath(dir);
  return existsSync(path.join(dir, ".next", "BUILD_ID")) && existsSync(marker) ? readFileSync(marker, "utf-8") : null;
}

/** 撮影が作った .next のビルドが焼き込んだ backend の宛先。撮影のビルドでなければ null。 */
export function builtApi(dir) {
  const build = builtWith(dir);
  return build ? JSON.parse(build).env.NEXT_PUBLIC_API_URL : null;
}

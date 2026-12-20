// @vitest-environment node
/**
 * `lib/urlTemplate.ts: fillTemplate`——パスのテンプレートの`{名前}`を値で埋める（backendのパスと気象庁の配信のパスが使う）。
 */
import { describe, expect, it } from "vitest";

import { fillTemplate } from "./urlTemplate";

describe("fillTemplate", () => {
  it.each([
    [
      "渡した名前を値で埋め、数値は文字列にする",
      "/tiles/{lens_id}/{z}.pbf",
      { lens_id: "ascent", z: 14 },
      "/tiles/ascent/14.pbf",
    ],
    [
      "渡さなかった名前は`{名前}`のまま残す（タイルの座標は地図ライブラリが埋める）",
      "/tiles/{z}/{x}/{y}.png",
      {},
      "/tiles/{z}/{x}/{y}.png",
    ],
    ["値は区切りの`/`を含めてそのまま埋める", "/jma/{path}", { path: "hrpns/1/2/3.png" }, "/jma/hrpns/1/2/3.png"],
  ])("%s", (_, template, values, filled) => {
    expect(fillTemplate(template, values)).toBe(filled);
  });
});

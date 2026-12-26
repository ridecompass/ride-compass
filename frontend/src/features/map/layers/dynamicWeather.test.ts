// @vitest-environment node
import { describe, expect, it } from "vitest";

import { pointsAtFailedTiles, type DynamicWeatherRenderPayload } from "./dynamicWeather";

describe("pointsAtFailedTiles（描く中身が、配信の返らないタイルのコマを指すか）", () => {
  // 記録の値は、失敗したタイルのコマのテンプレート（`jmaTileProtocol.ts`が描画ペイロードと同じ文字列で持つ）。
  const TEMPLATE = "https://example.com/risk/20260924000000/none/20260924010000/inund/{z}/{x}/{y}.png";
  const failures = new Map([["inund", TEMPLATE]]);
  const nextFrame = TEMPLATE.replace("20260924010000", "20260924011000");

  it.each([
    ["ベクタタイルが、いま失敗しているコマを指す", { kind: "vectorTile", tileUrlTemplate: TEMPLATE }, true],
    [
      "コマが進んで別のコマを指していれば、古い失敗は当たらない",
      { kind: "vectorTile", tileUrlTemplate: nextFrame },
      false,
    ],
  ] satisfies [string, DynamicWeatherRenderPayload | undefined, boolean][])("%s", (_scene, payload, expected) => {
    expect(pointsAtFailedTiles(payload, failures)).toBe(expected);
  });
});

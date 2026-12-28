// @vitest-environment node
/**
 * `features/route/routeEditDiff.ts`——編集で作ったルートの、元のルートとの差。
 * - `metricDifferences`: 距離・所要（分）・負荷（内訳の和の分）の差（どちらも表示する桁で丸めた値の、編集後 − 元）
 * - `formatDelta`: 差を表示の桁で丸めて符号付きで書く。丸めて0なら「±0」
 * - `deltaTone`: 差の増減の印。表示する桁で丸めた差で決める
 */
import { describe, expect, it } from "vitest";

import { makeRouteCandidate } from "@/testing/routeFixtures";

import { deltaTone, formatDelta, metricDifferences } from "./routeEditDiff";

describe("metricDifferences", () => {
  it("距離・所要時間・負荷（道の負担の秒。避ける道で上乗せした秒は入れない）の差を、編集後から元を引いて出す", () => {
    const origin = makeRouteCandidate({
      distance_km: 20,
      estimated_duration_seconds: 3600,
      penalty: {
        axis_seconds: { ascent: 300, vibration: 60 },
        preferred_seconds: 0,
        avoided_seconds: 60,
        ride_band_seconds: 0,
        turn_penalty_seconds: 0,
        total_seconds: 420,
        burden_seconds: 360,
      },
    });
    const edited = makeRouteCandidate({
      distance_km: 21.5,
      estimated_duration_seconds: 3300,
      penalty: {
        axis_seconds: { ascent: 120, vibration: 60 },
        preferred_seconds: 0,
        avoided_seconds: 0,
        ride_band_seconds: 0,
        turn_penalty_seconds: 0,
        total_seconds: 180,
        burden_seconds: 180,
      },
    });
    expect(metricDifferences(origin, edited).map(({ figure, delta }) => [figure, delta])).toEqual([
      ["distance", 1.5],
      ["duration", -5],
      ["burden", -3],
    ]);
  });
});

describe("formatDelta", () => {
  it.each([
    [2, 1, "+2.0"],
    [-2.04, 0, "−2"],
    [0.04, 1, "±0"],
  ])("%sを小数%s桁で書くと「%s」（減りはマイナス記号、丸めて0なら±0）", (value, digits, text) => {
    expect(formatDelta(value, digits)).toBe(text);
  });
});

describe("deltaTone", () => {
  it.each([
    [0.05, 1, "悪い"],
    [-0.05, 1, "良い"],
    [0.04, 1, "なし"],
  ])("差%sを小数%s桁で出すときの印は「%s」（丸めて0なら印を付けない）", (delta, digits, expected) => {
    const tone = deltaTone({ delta, digits });

    expect(tone["data-worse"] ? "悪い" : tone["data-better"] ? "良い" : "なし").toBe(expected);
  });
});

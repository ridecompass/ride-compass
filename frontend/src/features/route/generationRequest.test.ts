// @vitest-environment node
/**
 * `features/route/generationRequest.ts: changedConditions`——前に作ったときから変えた条件の欄。送る値のうち、利用者が選んで
 * いない出発時刻を除いて変わった欄で、倍率・除外の項目の並びは比べない。
 *
 * ここで見ないもの:
 * - 送る値の形（目標距離・経由地・目的地は値があるときだけ載せる） → `useRouteGeneration.test.ts`
 * - 画面の状態から入力を組み立てること・変えたことを作るボタンの印で出すこと → `useRouteGeneration.test.ts`・`page.mobile.test.tsx`
 * - 乗り換えの評価に生成の入力を使い回すこと → `useSpliceSession.preview.test.ts`
 * - 描いた帯を地図の印として送ること → `app/page.bands.test.tsx`
 */
import { describe, expect, it } from "vitest";

import { changedConditions, type ComparedField, type GenerationInput } from "./generationRequest";
import { STANDARD_COST_PREFERENCE } from "@/lib/costPreference";

const START = new Date("2026-10-04T01:30:00Z");

const LOOP: GenerationInput = {
  origin: { latitude: 35.68, longitude: 139.77 },
  distanceKm: 40,
  maxRoutes: 3,
  assumedSpeedKmh: 22,
  startTime: START,
  roadAvoidance: { "layer.row_a": "avoid", "layer.row_b": "pass" },
  costPreference: STANDARD_COST_PREFERENCE,
  waypoints: [],
  destination: null,
  rideBands: [],
  startTimePinned: false,
};

describe("changedConditions", () => {
  const changed = (overrides: Partial<GenerationInput>, before: Partial<GenerationInput> = {}) =>
    changedConditions({ ...LOOP, ...before }, { ...LOOP, ...overrides });
  const A = { latitude: 35.7, longitude: 139.8 };
  const B = { latitude: 35.71, longitude: 139.81 };

  it.each<[string, Partial<GenerationInput>, Partial<GenerationInput>, ComparedField[]]>([
    ["何も変えなければ、変えていない", {}, {}, []],
    ["変えた欄だけを返す", { distanceKm: 30, assumedSpeedKmh: 25 }, {}, ["distanceKm", "assumedSpeedKmh"]],
    ["目的地を置き直したら、変えた", { destination: B }, { destination: A }, ["destination"]],
    ["経由地の順番が違えば、変えた", { waypoints: [B, A] }, { waypoints: [A, B] }, ["waypoints"]],
    [
      "避け方・倍率の項目の並びが違うだけなら、変えていない",
      {
        roadAvoidance: { "layer.row_b": "pass", "layer.row_a": "avoid" },
        costPreference: { ...STANDARD_COST_PREFERENCE, multipliers: { vibration: 2, ascent: 0.5 } },
      },
      {
        roadAvoidance: { "layer.row_a": "avoid", "layer.row_b": "pass" },
        costPreference: { ...STANDARD_COST_PREFERENCE, multipliers: { ascent: 0.5, vibration: 2 } },
      },
      [],
    ],
  ])("%s", (_, after, before, expected) => {
    expect(changed(after, before)).toEqual(expected);
  });

  it("出発時刻は、利用者が選んだときだけ比べる", () => {
    const later = new Date(START.getTime() + 5 * 60 * 1000);
    expect(changed({ startTime: later })).toEqual([]);
    expect(changed({ startTime: later, startTimePinned: true }, { startTimePinned: true })).toEqual(["startTime"]);
  });
});

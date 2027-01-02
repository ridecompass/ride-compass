// @vitest-environment node
/**
 * `features/route/RouteProfile/routeTotals.ts`——標高と負荷のグラフの見出しに出す、ルートの合計と走行中の残り。
 *
 * ここで見ないもの: 枠への描き方 → `features/route/RouteOutcome/RouteOutcome.selected.test.tsx`。時刻の読み方 → `lib/routeClock.ts`。
 */
import { describe, expect, it } from "vitest";

import { makeRouteCandidate, makeRouteSegment, penaltyFields } from "@/testing/routeFixtures";
import { vocabulary } from "@/types/generated/vocabulary";

import { routeTotals } from "./routeTotals";

/** 前の2kmを10分（待ち4分）、後ろの1kmを5.6分（待ち1.6分）で走るルート。 */
const ROUTE = makeRouteCandidate({
  estimated_duration_seconds: 936,
  elevation_gain_m: 31,
  ...{ penalty: penaltyFields({ ascent: 300 }, 3).penalty },
  segments: [
    makeRouteSegment({
      distance_km: 2,
      estimated_arrival_time: "2026-10-13T09:00:00+09:00",
      wait_seconds: 240,
      elevation_gain_m: 20,
      stops: [
        { label: vocabulary.signalCountLabel, count: 4 },
        { label: "踏切", count: 9 },
      ],
      ...penaltyFields({ ascent: 240 }, 2),
    }),
    makeRouteSegment({
      distance_km: 1,
      estimated_arrival_time: "2026-10-13T09:10:00+09:00",
      wait_seconds: 96,
      elevation_gain_m: 11,
      stops: [{ label: vocabulary.signalCountLabel, count: 1 }],
      ...penaltyFields({ ascent: 60 }, 1),
    }),
  ],
});

describe("routeTotals", () => {
  it.each([
    // 走行10分・待ち5.6分を別々に丸めると16分にならないこともあるので、走行は所要時間から待ちを引いた残り。
    ["全体", null, { ridingMinutes: 10, waitingMinutes: 6, signals: 5, elevationGainM: 31, burdenSeconds: 300 }],
    [
      "前の区間の半分から先",
      1,
      { ridingMinutes: 7, waitingMinutes: 4, signals: 3, elevationGainM: 21, burdenSeconds: 180 },
    ],
    ["終わり", 3, { ridingMinutes: 0, waitingMinutes: 0, signals: 0, elevationGainM: 0, burdenSeconds: 0 }],
  ])("%sの値を、区間の残りの長さの割合で数える", (_, fromKm, expected) => {
    expect(routeTotals(ROUTE, fromKm)).toEqual(expected);
  });
});

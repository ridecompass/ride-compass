/**
 * `features/route/routeEditDiff.ts`——編集で作ったルートの、元のルートとの差（表示する桁で丸めた値の、編集後 − 元）と、その書き方
 * （`MetricDelta/MetricDelta.tsx`）。
 */
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import { makeRouteCandidate } from "@/testing/routeFixtures";

import { MetricDelta } from "./MetricDelta/MetricDelta";
import { metricDifferences } from "./routeEditDiff";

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
  const { distance, duration, burden } = metricDifferences(origin, edited);
  expect([distance.delta, duration.delta, burden.delta]).toEqual([1.5, -5, -3]);
});

it.each([
  [2.04, "+2.0km", "text-worse"],
  [-0.05, "−0.1km", "text-accent-text"],
  [0.04, "±0km", ""],
])("%skm変わると「%s」と書き、増えと減りを色で分ける（丸めて0なら色を付けない）", (change, text, tone) => {
  const [origin, edited] = [20, 20 + change].map((distance_km) => makeRouteCandidate({ distance_km }));
  render(<MetricDelta metric={metricDifferences(origin, edited).distance} />);
  expect(screen.getByText(text).className).toBe(`font-bold ${tone}`.trim());
});

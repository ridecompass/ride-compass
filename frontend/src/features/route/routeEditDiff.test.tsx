/**
 * `features/route/routeEditDiff.ts`——編集で作ったルートの、元のルートとの差（表示する桁で丸めた値の、編集後 − 元）と、その書き方
 * （`MetricDelta/MetricDelta.tsx`）。
 */
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import { makeRouteCandidate, penaltyFields } from "@/testing/routeFixtures";

import { MetricDelta } from "./MetricDelta/MetricDelta";
import { metricDifferences } from "./routeEditDiff";

/** 避ける道で上乗せした秒（`avoidedSeconds`）は、負荷の合計にだけ入り、道の負担には入らない。 */
const figures = (distance_km: number, seconds: number, burdenSeconds: number, avoidedSeconds: number) =>
  makeRouteCandidate({
    distance_km,
    estimated_duration_seconds: seconds,
    ...penaltyFields({ ascent: burdenSeconds }, distance_km, avoidedSeconds),
  });

it.each([
  ["長く重くなる", figures(20, 3600, 180, 0), figures(21.5, 3900, 360, 600)],
  ["丸める前の差だと引き算が合わない", figures(20.04, 3629, 89, 0), figures(20.16, 3691, 91, 0)],
])("%sとき、元の値に差を足すと、編集後に画面へ出す値になる", (_, origin, edited) => {
  const { distance, duration, burden } = metricDifferences(origin, edited);
  expect(distance.base + distance.delta).toBeCloseTo(Number(edited.distance_km.toFixed(1)));
  expect(duration.base + duration.delta).toBe(Math.round(edited.estimated_duration_seconds / 60));
  expect(burden.base + burden.delta).toBe(Math.round(edited.penalty.burden_seconds / 60));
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

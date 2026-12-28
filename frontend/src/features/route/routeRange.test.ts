// @vitest-environment node
/** `features/route/routeRange.ts`——ルートの一部の範囲だけの、距離・所要時間・負荷。 */
import { describe, expect, it } from "vitest";

import { makeRouteCandidate, penaltyFields, routeThrough, type Places } from "@/testing/routeFixtures";

import { rangeFigures, rangeFiguresAfter } from "./routeRange";

const PLACES: Places = { A: [139, 35], B: [139.01, 35], C: [139.02, 35] };

/** 2kmずつの2区間。負荷は1つ目が100秒・2つ目が300秒、1つ目を10分・2つ目を20分で走る。 */
function route(timed: boolean) {
  const shape = routeThrough(PLACES, ["A", "B", "C"], [2, 2]);
  return makeRouteCandidate({
    ...shape,
    ...penaltyFields({ ascent: 400 }, 4),
    distance_km: 4,
    estimated_duration_seconds: 1800,
    segments: shape.segments.map((segment, i) => ({
      ...segment,
      ...penaltyFields({ ascent: [100, 300][i] }, 2),
      estimated_arrival_time: timed ? `2026-10-01T09:${["00", "10"][i]}:00+09:00` : null,
    })),
  });
}

describe("rangeFigures", () => {
  it.each([
    ["計画の時刻で測る", true, 300 + 600],
    ["計画の時刻が無ければ、距離の割合で分ける", false, 900],
  ])("範囲に入る分だけの値を出す。所要時間は%s", (_, timed, seconds) => {
    const figures = rangeFigures({ route: route(timed), loKm: 1, hiKm: 3 });
    expect(figures.distance_km).toBe(2);
    expect(figures.estimated_duration_seconds).toBe(seconds);
    expect(figures.penalty.burden_seconds).toBe(50 + 150);
  });
});

it("替えたあとの区間の値は、今の区間の値にルート全体どうしの差を足す", () => {
  const now = { route: route(false), loKm: 1, hiKm: 3 };
  const after = {
    ...route(false),
    ...penaltyFields({ ascent: 340 }, 5),
    distance_km: 5,
    estimated_duration_seconds: 2100,
  };
  expect(rangeFiguresAfter(now, after)).toEqual({
    distance_km: 3,
    estimated_duration_seconds: 1200,
    penalty: { burden_seconds: 140 },
  });
});

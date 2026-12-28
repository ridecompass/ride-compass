// @vitest-environment node
/**
 * `features/route/routeOverlay.ts`——2本のルートを1枚のグラフに重ねる横軸と、その上の標高の線と負荷の帯。
 *
 * ここで見ないもの: 図の描き方（線の太さ・色・名前） → `app/page.routeEdit.test.tsx`。
 */
import { describe, expect, it } from "vitest";

import { makeRouteCandidate, penaltyFields, routeThrough, type Places } from "@/testing/routeFixtures";
import type { RoadSpan, RouteCandidate } from "@/types/route";

import { overlayLines, overlayLoads, overlaySpans, overlayWidth, overlayX } from "./routeOverlay";

const PLACES: Places = Object.fromEntries([..."ABCDEPQ"].map((name, i) => [name, [139 + i * 0.01, 35]]));

/** 地点を順に通るルート。`burdens`は区間ごとの1kmあたりの負荷（秒）、標高は道のり（km）の10倍。 */
function route(names: string, km: number[], burdens: number[] = km.map(() => 0)): RouteCandidate {
  const shape = routeThrough(PLACES, [...names], km);
  return makeRouteCandidate({
    ...shape,
    geometry: {
      type: "LineString",
      coordinates: shape.geometry.coordinates.map((at, i) => [...at, shape.point_distances_m[i] / 100]),
    },
    segments: shape.segments.map((segment, i) => ({
      ...segment,
      ...penaltyFields({ ascent: burdens[i] * km[i] }, km[i]),
    })),
  });
}
const colorOf = (_: unknown, secondsPerKm: number) => String(Math.round(secondsPerKm));

// B→C を P 回り（1km長い）に替えた候補。
const NOW = route("ABCD", [1, 1, 2]);
const ROADS: RoadSpan[] = [
  { same: true, before: [0, 1], after: [0, 1] },
  { same: false, before: [1, 2], after: [1, 3] },
  { same: true, before: [2, 4], after: [3, 5] },
];

describe("overlaySpans", () => {
  it("同じ道は同じ位置に重ね、違う所は長い方の幅を取り、短い方の右に空きを残す", () => {
    const spans = overlaySpans(ROADS);
    expect(spans.map(({ x, width }) => [x, width])).toEqual([
      [0, 1],
      [1, 2],
      [3, 2],
    ]);
    expect(overlayWidth(spans)).toBe(5);
    expect(overlayX(spans, 4)).toBe(4);
  });

  it("逆に回る候補には、今のルートを終わりからたどって重ねる", () => {
    const spans = overlaySpans([{ same: true, before: [4, 0], after: [0, 4] }]);
    const [{ points }] = overlayLines(spans, "before", NOW);
    expect([points[0], points.at(-1)]).toEqual([
      [0, 40],
      [4, 0],
    ]);
  });
});

it("標高の線は、違う所の空きをまたがずに切る", () => {
  const lines = overlayLines(overlaySpans(ROADS), "before", NOW);
  expect(lines.map(({ same, points }) => [same, points[0], points.at(-1)])).toEqual([
    [true, [0, 0], [1, 10]],
    [false, [1, 10], [2, 20]],
    [true, [3, 20], [5, 40]],
  ]);
});

describe("overlayLoads", () => {
  it("負荷の違う所だけを違うと数える", () => {
    const before = route("ABCD", [1, 1, 2], [10, 20, 30]);
    const after = route("ABPCD", [1, 1, 1, 2], [10, 50, 50, 30]);
    const loads = overlayLoads(overlaySpans(ROADS), before, after, colorOf);
    const lane = (side: "before" | "after") =>
      loads.filter((block) => block.side === side).map(({ x, width, color, differs }) => [x, width, color, differs]);
    expect(lane("before")).toEqual([
      [0, 1, "10", false],
      [1, 1, "20", true],
      [3, 2, "30", false],
    ]);
    expect(lane("after")).toEqual([
      [0, 1, "10", false],
      [1, 1, "50", true],
      [2, 1, "50", true],
      [3, 2, "30", false],
    ]);
  });

  it("短すぎる区間は、隣とまとめて平均の負荷にする", () => {
    const fine = route("ABCD", [5, 0.1, 5], [10, 1000, 10]);
    const spans = overlaySpans([{ same: true, before: [0, 10.1], after: [0, 10.1] }]);
    const loads = overlayLoads(spans, null, fine, colorOf);
    expect(loads).toHaveLength(2);
    expect(loads.map(({ color }) => Number(color)).sort((a, b) => a - b)[0]).toBe(10);
    expect(overlayWidth(spans)).toBeCloseTo(loads[0].width + loads[1].width);
  });
});

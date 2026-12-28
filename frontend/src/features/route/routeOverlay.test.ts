// @vitest-environment node
/**
 * `features/route/routeOverlay.ts`——2本のルートを1枚のグラフに重ねる横軸と、その上の標高の線と負荷の帯。
 *
 * ここで見ないもの: 図の描き方（線の太さ・色・名前） → `app/page.routeEdit.test.tsx`。
 */
import { describe, expect, it } from "vitest";

import { makeRouteCandidate, penaltyFields, routeThrough, type Places } from "@/testing/routeFixtures";
import type { RouteCandidate } from "@/types/route";

import { closeUp, overlayLines, overlayLoads, overlaySpans, overlayWidth, overlayX } from "./routeOverlay";
import type { RouteRange } from "./routeRange";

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
const whole = (candidate: RouteCandidate): RouteRange => ({
  route: candidate,
  loKm: 0,
  hiKm: candidate.point_distances_m.at(-1)! / 1000,
});
const colorOf = (_: unknown, secondsPerKm: number) => String(Math.round(secondsPerKm));

// B→C を P 回り（1km長い）に替えた候補。
const NOW = whole(route("ABCD", [1, 1, 2]));
const NEXT = whole(route("ABPCD", [1, 1, 1, 2]));

describe("overlaySpans", () => {
  it("同じ道は同じ位置に重ね、違う所は長い方の幅を取り、短い方の右に空きを残す", () => {
    const spans = overlaySpans(NOW, NEXT, false);
    expect(spans).toEqual([
      { same: true, x: 0, width: 1, now: [0, 1], next: [0, 1] },
      { same: false, x: 1, width: 2, now: [1, 2], next: [1, 3] },
      { same: true, x: 3, width: 2, now: [2, 4], next: [3, 5] },
    ]);
    expect(overlayWidth(spans)).toBe(5);
    expect(overlayX(spans, "now", 3)).toBe(4);
    expect(overlayX(spans, "next", 4)).toBe(4);
  });

  it("逆に回る候補は、今のルートを逆からたどって、向きの違う同じ道を重ねる", () => {
    const directed = (candidate: RouteCandidate, edge_ids: string[]) => ({ ...candidate, edge_ids });
    const now = whole(directed(route("ABC", [1, 2]), ["1-fwd", "2-fwd"]));
    const back = whole(directed(route("CBA", [2, 1]), ["2-bwd", "1-bwd"]));
    expect(overlaySpans(now, back, true)).toEqual([{ same: true, x: 0, width: 3, now: [0, 3], next: [0, 3] }]);
    expect(overlayLines(overlaySpans(now, back, true), "now", now, true)[0].points[0]).toEqual([0, 30]);
  });
});

it("標高の線は、違う所の空きをまたがずに切る", () => {
  const spans = overlaySpans(NOW, NEXT, false);
  const lines = overlayLines(spans, "now", NOW, false);
  expect(lines.map(({ same, points }) => [same, points[0], points.at(-1)])).toEqual([
    [true, [0, 0], [1, 10]],
    [false, [1, 10], [2, 20]],
    [true, [3, 20], [5, 40]],
  ]);
});

describe("closeUp", () => {
  const now = route("ABCDE", [5, 1, 5, 5]);
  const next = route("ABPCDE", [5, 1, 1, 5, 5]);

  it("違う所の前後を少し残し、道の境まで広げて切る", () => {
    const range = closeUp(now, next, []);
    expect([range.now.loKm, range.now.hiKm]).toEqual([0, 11]);
    expect([range.next.loKm, range.next.hiKm]).toEqual([0, 12]);
  });

  it("必ず入れる範囲までは広げる", () => {
    expect(closeUp(now, next, [{ startKm: 13, endKm: 14 }]).next.hiKm).toBe(17);
  });

  it("道の違う所が無ければ、切らない", () => {
    expect(closeUp(now, now, []).next).toEqual(whole(now));
  });
});

describe("overlayLoads", () => {
  it("負荷の違う所だけを違うと数え、同じ見た目の続きは1つにつなぐ", () => {
    const now = whole(route("ABCD", [1, 1, 2], [10, 20, 30]));
    const next = whole(route("ABPCD", [1, 1, 1, 2], [10, 50, 50, 30]));
    const loads = overlayLoads(overlaySpans(now, next, false), now, next, false, colorOf);
    const lane = (side: "now" | "next") =>
      loads.filter((block) => block.side === side).map(({ x, width, color, differs }) => [x, width, color, differs]);
    expect(lane("now")).toEqual([
      [0, 1, "10", false],
      [1, 1, "20", true],
      [3, 2, "30", false],
    ]);
    expect(lane("next")).toEqual([
      [0, 1, "10", false],
      [1, 2, "50", true],
      [3, 2, "30", false],
    ]);
  });

  it("短すぎる区間は、隣とまとめて平均の負荷にする", () => {
    const fine = whole(route("ABCD", [5, 0.1, 5], [10, 1000, 10]));
    const loads = overlayLoads(overlaySpans(fine, fine, false), null, fine, false, colorOf);
    expect(loads).toHaveLength(2);
    expect(loads.map(({ color }) => Number(color)).sort((a, b) => a - b)[0]).toBe(10);
    expect(overlayWidth(overlaySpans(fine, fine, false))).toBeCloseTo(loads[0].width + loads[1].width);
  });
});

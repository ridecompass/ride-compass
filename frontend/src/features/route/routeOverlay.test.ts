// @vitest-environment node
/**
 * `features/route/routeOverlay.ts`——2本のルートを1枚のグラフに重ねる横軸と、その上の標高の線と負荷の帯。どの重ね方でも成り立つ
 * 条件（同じ道は重なる・空きに線を引かない・負荷の合計が変わらない）で確かめる。
 *
 * ここで見ないもの: 図の描き方（線の太さ・色・名前） → `app/page.routeEdit.test.tsx`。
 */
import { describe, expect, it } from "vitest";

import { makeRouteCandidate, penaltyFields, routeThrough, type Places } from "@/testing/routeFixtures";
import type { RoadSpan, RouteCandidate } from "@/types/route";

import { overlayLines, overlayLoads, overlaySpans, overlayWidth, overlayX } from "./routeOverlay";

const PLACES: Places = Object.fromEntries([..."ABCDP"].map((name, i) => [name, [139 + i * 0.01, 35]]));
/** 標高は場所で決まり、負荷は登るほど重い（同じ道でも、逆に走ると負荷が変わる）。 */
const heightAt = (longitude: number) => ((longitude - 139) * 100) ** 2;
const burdenOf = ([from, to]: string) => 10 + Math.max(0, heightAt(PLACES[to][0]) - heightAt(PLACES[from][0]));

/** 地点を順に通るルート。 */
function route(names: string, km: number[]): RouteCandidate {
  const shape = routeThrough(PLACES, [...names], km);
  const coordinates = shape.geometry.coordinates.map((at) => [...at, heightAt(at[0])]);
  return makeRouteCandidate({
    ...shape,
    geometry: { type: "LineString", coordinates },
    segments: shape.segments.map((segment, i) => ({
      ...segment,
      ...penaltyFields({ ascent: burdenOf(names.slice(i, i + 2)) * km[i] }, km[i]),
    })),
  });
}
const kmOf = (candidate: RouteCandidate) => candidate.point_distances_m.at(-1)! / 1000;
const burden = (candidate: RouteCandidate) =>
  candidate.segments.reduce((sum, segment) => sum + segment.penalty.burden_seconds, 0);
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

const DIRECT = route("ABCD", [1, 1, 2]);
const DETOUR = route("ABPCD", [1, 1, 1, 2]);
const FINE = route("ABCD", [5, 0.1, 5]);
const span = (same: boolean, before: [number, number], after: [number, number]): RoadSpan => ({ same, before, after });

describe.each<[string, RouteCandidate, RouteCandidate, RoadSpan[]]>([
  [
    "長い道に替えた",
    DIRECT,
    DETOUR,
    [span(true, [0, 1], [0, 1]), span(false, [1, 2], [1, 3]), span(true, [2, 4], [3, 5])],
  ],
  ["逆回りにした", DIRECT, route("DCBA", [2, 1, 1]), [span(true, [4, 0], [0, 4])]],
  ["細かい区間がある", FINE, FINE, [span(true, [0, 10.1], [0, 10.1])]],
])("%sとき", (_, before, after, roads) => {
  const spans = overlaySpans(roads);
  const sides = [
    ["before", before],
    ["after", after],
  ] as const;

  it("同じ道の標高の線は重なり、線は空きをまたがず、横軸の位置は候補の線の上にある", () => {
    const [now, made] = sides.map(([side, candidate]) => overlayLines(spans, side, candidate));
    const sameRoad = (lines: typeof now) => lines.filter(({ same }) => same).flatMap(({ points }) => points.flat());
    expect(sameRoad(now).length).toBeGreaterThan(0);
    sameRoad(now).forEach((value, i) => expect(value).toBeCloseTo(sameRoad(made)[i]));
    [now, made].forEach((lines, i) =>
      expect(sum(lines.map(({ points }) => points.at(-1)![0] - points[0][0]))).toBeCloseTo(kmOf(sides[i][1])),
    );
    const drawn = made.flatMap(({ points }) => points);
    after.geometry.coordinates.forEach(([, , height], i) => {
      const x = overlayX(spans, after.point_distances_m[i] / 1000);
      expect(drawn.some((point) => Math.abs(point[0] - x) + Math.abs(point[1] - height) < 1e-6)).toBe(true);
    });
  });

  it("負荷の帯は、合計がルートの負荷と同じで、読める幅より細かくせず、もう1本と違う所だけを違うと数える", () => {
    const loads = overlayLoads(spans, before, after, (_, secondsPerKm) => secondsPerKm.toFixed(6));
    for (const [side, candidate] of sides) {
      const lane = loads.filter((block) => block.side === side);
      expect(lane.length).toBeGreaterThan(0);
      expect(sum(lane.map(({ width, color }) => width * Number(color)))).toBeCloseTo(burden(candidate), 3);
      for (const { x, width, color, differs } of lane) {
        expect(width).toBeGreaterThan(overlayWidth(spans) / 25);
        const other = loads.find((block) => block.side !== side && block.x === x);
        expect(differs).toBe(other === undefined || other.color !== color || other.width !== width);
      }
    }
  });
});

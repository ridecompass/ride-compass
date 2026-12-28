// @vitest-environment node
/**
 * `features/route/pairedStretches.ts`——2本のルートが別々の道を通る区間を、利用者が1か所と数える単位で返す。
 *
 * ここで見ないもの: 同じ道を同じ位置に重ねること（`sharedRoads`の使い手） → `routeOverlay.test.ts`。
 */
import { describe, expect, it } from "vitest";

import { makeRouteCandidate, routeThrough, type Places } from "@/testing/routeFixtures";

import { changedStretches } from "./pairedStretches";

const PLACES: Places = Object.fromEntries([..."ABCDEFPQW"].map((name, i) => [name, [139 + i * 0.01, 35]]));

const route = (names: string, segmentKm: number[]) => makeRouteCandidate(routeThrough(PLACES, [...names], segmentKm));

describe("changedStretches", () => {
  // A→P→B と C→Q→D の2か所を変え、間のB→Cを`gapKm`にする。
  it.each([
    [0.05, 1],
    [0.5, 2],
  ])("変更した区間の間が%skmなら、%s か所と数える", (gapKm, count) => {
    const changed = changedStretches(route("ABCD", [1, gapKm, 1]), route("APBCQD", [1, 1, gapKm, 1, 1]));
    expect(changed).toHaveLength(count);
    expect(changed[0].displayed.start).toBe(0);
    expect(changed.at(-1)).toMatchObject({ displayed: { end: 3 }, target: { end: 5 } });
  });

  it("寄り道を足しただけの所と、離れた別の変更を、別々に数える", () => {
    const changed = changedStretches(route("ABCDEF", [1, 1, 1, 1, 1]), route("ABPBCDQF", [1, 1, 1, 1, 1, 1, 1]));
    expect(changed).toEqual([
      { displayed: { start: 1, end: 1 }, target: { start: 1, end: 3 } },
      { displayed: { start: 3, end: 5 }, target: { start: 5, end: 7 } },
    ]);
  });
});

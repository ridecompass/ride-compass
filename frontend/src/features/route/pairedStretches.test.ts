// @vitest-environment node
/**
 * `features/route/pairedStretches.ts`——2本のルートが別々の道を通る区間を、Edge id列の差から対応づける。
 * - `pairedStretches`: 区間を両側で起点に近い順に対応づける。本数が食い違えば対応づけない（null）
 * - `changedStretches`: 利用者が1か所と数える単位にまとめる。間の短い区間はつなぎ、対応づけられない変更は全体を1か所にする
 *
 * ここで見ないもの: 区間の位置と長さの差 → `routeEditDiff.test.ts`。
 */
import { describe, expect, it } from "vitest";

import { makeRouteCandidate, routeThrough, type Places } from "@/testing/routeFixtures";

import { changedStretches, pairedStretches } from "./pairedStretches";

const PLACES: Places = Object.fromEntries([..."ABCDEFPQW"].map((name, i) => [name, [139 + i * 0.01, 35]]));

const route = (names: string, segmentKm: number[]) => makeRouteCandidate(routeThrough(PLACES, [...names], segmentKm));
const edges = (names: string) => routeThrough(PLACES, [...names]).edge_ids;

describe("pairedStretches", () => {
  it("別の道を通る区間を、両側の範囲（終わりを含まない）で起点に近い順に対応づける", () => {
    expect(pairedStretches(edges("ABCDEF"), edges("APBCDWF"))).toEqual([
      { displayed: { start: 0, end: 1 }, target: { start: 0, end: 2 } },
      { displayed: { start: 3, end: 5 }, target: { start: 4, end: 6 } },
    ]);
  });

  it("両側の区間の本数が食い違えば、対応づけずにnull", () => {
    expect(pairedStretches(["a", "b", "c", "d", "e"], ["a", "c", "x", "e"])).toBeNull();
  });
});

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

  it("寄り道を足しただけで対応づけられなければ、変わり始めから変わり終わりまでの1か所にする", () => {
    expect(changedStretches(route("ABCD", [1, 1, 1]), route("ABPBCD", [1, 1, 1, 1, 1]))).toEqual([
      { displayed: { start: 1, end: 1 }, target: { start: 1, end: 3 } },
    ]);
  });
});

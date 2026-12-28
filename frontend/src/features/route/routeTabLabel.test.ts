// @vitest-environment node
/**
 * `features/route/routeTabLabel.ts`——「ルートの候補」の一覧の並び・群・名前。
 * - `routeListEntries`: 生成した候補（届いた順にA・B…）・編集で作ったルート（元の候補の名前に番号）の順に、群を付けて置く。
 *   生成した候補は並べ方の値の小さい順に並べ替え、名前はおすすめの順のまま変えない
 * - `distanceGoalOf`: 距離で並べる基準（周回だけが頼んだ距離に近い順）
 *
 * ここで見ないもの:
 * - 一覧・タブへの描き方（群の印・区切りの線） → `RouteOutcome/RouteOutcome.test.tsx`
 * - 生成した候補をこの並びで結果へ渡すこと → `useRouteGeneration.result.test.ts`
 */
import { describe, expect, it } from "vitest";

import { makeRouteCandidate } from "@/testing/routeFixtures";
import type { RouteCandidate } from "@/types/route";

import { distanceGoalOf, routeListEntries } from "./routeTabLabel";

function route(id: string, seconds: number, overrides: Partial<RouteCandidate> = {}) {
  return makeRouteCandidate({ id, direction_label: `${id}の方位`, estimated_duration_seconds: seconds, ...overrides });
}

/** 行を「id:群:名前」で並べる。 */
function entriesOf(entries: ReturnType<typeof routeListEntries<RouteCandidate>>) {
  return entries.map((e) => `${e.route.id}:${e.group}:${e.name}`);
}

describe("routeListEntries", () => {
  it("生成した候補を届いた順（おすすめの順）のままA・B…と名付け、最速の印の1本も前へ動かさず、編集で作ったルートは後へ、たどった元の候補の名前に作った順の番号を付けて並べる", () => {
    const generated = [route("a", 900), route("b", 600, { is_fastest: true }), route("c", 500)];
    const edits = [
      { route: route("e1", 700), originId: "b" },
      { route: route("e2", 650), originId: "e1" },
      { route: route("e3", 640), originId: "a" },
      { route: route("e4", 630), originId: "b" },
    ];
    expect(entriesOf(routeListEntries(generated, edits))).toEqual([
      "a:generated:A",
      "b:generated:B",
      "c:generated:C",
      "e1:spliced:B-1",
      "e2:spliced:B-2",
      "e3:spliced:A-1",
      "e4:spliced:B-3",
    ]);
  });

  it.each([
    ["速い順は所要時間の短い順にする", "duration", null, ["c", "b", "n", "a"]],
    ["距離の目標があれば、目標に近い順にする", "distance", 20, ["b", "c", "n", "a"]],
    ["距離の目標が無ければ、短い順にする", "distance", null, ["a", "n", "b", "c"]],
  ] as const)("%s。名前はおすすめの順のまま", (_, sort, goal, expected) => {
    const generated = [
      route("a", 900, { distance_km: 15 }),
      route("b", 600, { distance_km: 20.5 }),
      route("c", 500, { distance_km: 22 }),
      route("n", 800, { distance_km: 16 }),
    ];
    const entries = routeListEntries(generated, [], sort, goal);
    expect(entries.map((entry) => entry.route.id)).toEqual(expected);
    expect(entries.map((entry) => entry.name)).toEqual(expected.map((id) => ({ a: "A", b: "B", c: "C", n: "D" })[id]));
  });
});

describe("distanceGoalOf", () => {
  it.each([
    ["周回なら頼んだ距離", "loop", 30],
    ["目的地へ行く経路なら null（短い順）", "destination", null],
  ] as const)("%s", (_, kind, expected) => {
    expect(distanceGoalOf([route("a", 600, { kind })], 30)).toBe(expected);
  });
});

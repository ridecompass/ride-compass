// @vitest-environment node
/**
 * `features/route/routeTabLabel.ts`——「ルートの候補」の一覧の並び・名前。
 * - `routeListEntries`: 生成した候補（届いた順にA・B…）・編集で作ったルート（元の候補の名前に番号）の順に置く。
 *   生成した候補は並べ方の値の小さい順に並べ替え、名前は届いた順のまま変えない
 * - `distanceGoalOf`: 距離で並べる基準（周回だけが頼んだ距離に近い順）
 *
 * ここで見ないもの:
 * - 一覧・タブへの描き方（区切りの線） → `RouteOutcome/RouteOutcome.test.tsx`
 * - 生成した候補をこの並びで結果へ渡すこと → `useRouteGeneration.result.test.ts`
 */
import { describe, expect, it } from "vitest";

import { makeRouteCandidate } from "@/testing/routeFixtures";
import type { RouteCandidate } from "@/types/route";

import { distanceGoalOf, routeListEntries } from "./routeTabLabel";

function route(id: string, seconds: number, overrides: Partial<RouteCandidate> = {}) {
  return makeRouteCandidate({ id, direction_label: `${id}の方位`, estimated_duration_seconds: seconds, ...overrides });
}

/** 行を「id:比べる相手のいる候補か:名前」で並べる。 */
function entriesOf(entries: ReturnType<typeof routeListEntries<RouteCandidate>>) {
  return entries.map((e) => `${e.route.id}:${e.compared}:${e.name}`);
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
      "a:true:A",
      "b:true:B",
      "c:true:C",
      "e1:false:B-1",
      "e2:false:B-2",
      "e3:false:A-1",
      "e4:false:B-3",
    ]);
  });

  it("Zの次の候補からAA・AB…と2文字で名付け、AZの次をBAにし、2文字の候補から作ったルートもその名前に番号を付ける", () => {
    const generated = Array.from({ length: 53 }, (_, index) => route(`g${index}`, 600));
    const names = routeListEntries(generated, [{ route: route("e", 600), originId: "g26" }]).map((e) => e.name);
    expect([25, 26, 27, 51, 52, 53].map((index) => names[index])).toEqual(["Z", "AA", "AB", "AZ", "BA", "AA-1"]);
  });

  it("おすすめ順では、続きで後ろに足した候補も並べた値の小さい位置に入り、名前は届いた順のまま変わらない", () => {
    const order = (seconds: number) => ({ order: { per_km: true, seconds } });
    const generated = [route("a", 900, order(2.1)), route("b", 600, order(2.6)), route("c", 500, order(2.3))];
    expect(entriesOf(routeListEntries(generated, []))).toEqual(["a:true:A", "c:true:C", "b:true:B"]);
  });

  it.each([
    ["速い順", "duration", null, (r: RouteCandidate) => r.estimated_duration_seconds],
    ["距離の目標に近い順", "distance", 20, (r: RouteCandidate) => Math.abs(r.distance_km - 20)],
  ] as const)(
    "%sに並べても、値の小さい順になるだけで、どのルートの名前も変わらず、編集で作ったルートは後ろに残る",
    (_, sort, goal, valueOf) => {
      const generated = [
        route("a", 900, { distance_km: 15 }),
        route("b", 600, { distance_km: 20.5 }),
        route("c", 500, { distance_km: 22 }),
        route("n", 800, { distance_km: 16 }),
      ];
      const edits = [{ route: route("e", 100, { distance_km: 1 }), originId: "b" }];
      const entries = routeListEntries(generated, edits, sort, goal);
      const values = entries.slice(0, -1).map((entry) => valueOf(entry.route));
      expect(values).toEqual([...values].sort((a, b) => a - b));
      expect(entries.at(-1)!.route.id).toBe("e");
      const byName = (list: typeof entries) => new Map(list.map((entry) => [entry.name, entry.route.id]));
      expect(byName(entries)).toEqual(byName(routeListEntries(generated, edits)));
    },
  );
});

describe("distanceGoalOf", () => {
  it.each([
    ["周回なら頼んだ距離", "loop", 30],
    ["目的地へ行く経路なら null（短い順）", "destination", null],
  ] as const)("%s", (_, kind, expected) => {
    expect(distanceGoalOf([route("a", 600, { kind })], 30)).toBe(expected);
  });
});

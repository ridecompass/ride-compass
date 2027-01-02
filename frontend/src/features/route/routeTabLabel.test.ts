// @vitest-environment node
/**
 * `features/route/routeTabLabel.ts`——「ルートの候補」の一覧の並び・名前。
 * - `routeListEntries`: 生成した候補（届いた順にA・B…）・編集で作ったルート（元の候補の名前に番号）の順に置く。
 *   生成した候補はおすすめの順（並べた値の小さい順）に置き、名前は届いた順のまま変えない
 *
 * ここで見ないもの:
 * - 一覧・タブへの描き方（区切りの線） → `RouteOutcome/RouteOutcome.test.tsx`
 * - 生成した候補をこの並びで結果へ渡すこと → `useRouteGeneration.result.test.ts`
 */
import { describe, expect, it } from "vitest";

import { makeRouteCandidate } from "@/testing/routeFixtures";
import type { RouteCandidate } from "@/types/route";

import { routeListEntries } from "./routeTabLabel";

function route(id: string, seconds: number, overrides: Partial<RouteCandidate> = {}) {
  return makeRouteCandidate({ id, direction_label: `${id}の方位`, estimated_duration_seconds: seconds, ...overrides });
}

/** 行を「id:比べる相手のいる候補か:名前」で並べる。 */
function entriesOf(entries: ReturnType<typeof routeListEntries<RouteCandidate>>) {
  return entries.map((e) => `${e.route.id}:${e.compared}:${e.name}`);
}

describe("routeListEntries", () => {
  it("生成した候補を届いた順（おすすめの順）のままA・B…と名付け、最速の1本も前へ動かさず、編集で作ったルートは後へ、たどった元の候補の名前に作った順の番号を付けて並べる", () => {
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

  it("続きで後ろに足した候補も並べた値の小さい位置に入り、名前は届いた順のまま変わらない", () => {
    const order = (seconds: number) => ({ order: { per_km: true, seconds } });
    const generated = [route("a", 900, order(2.1)), route("b", 600, order(2.6)), route("c", 500, order(2.3))];
    expect(entriesOf(routeListEntries(generated, []))).toEqual(["a:true:A", "c:true:C", "b:true:B"]);
  });
});

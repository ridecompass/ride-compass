// @vitest-environment node
/**
 * `features/route/routeTabLabel.ts`——「ルートの候補」の一覧の並び・群・名前。
 * - `routeListEntries`: 生成した候補（届いた順に1からの番号）・合成で作ったルート（「組み合わせN」）の順に、群を付けて置く。
 *   生成した候補は並べ方の値の小さい順に並べ替え、名前はおすすめの順のまま変えない
 * - `distanceGoalOf`: 距離で並べる基準（周回だけが頼んだ距離に近い順）
 *
 * ここで見ないもの:
 * - 一覧・タブへの描き方（群の印・区切りの線） → `RouteOutcome/RouteOutcome.test.tsx`
 * - 生成した候補をこの並びで結果へ渡すこと → `useRouteGeneration.result.test.ts`
 */
import { describe, expect, it } from "vitest";

import { translate } from "@/i18n/config";
import { makeRouteCandidate } from "@/testing/routeFixtures";
import type { RouteCandidate } from "@/types/route";

import { distanceGoalOf, routeListEntries } from "./routeTabLabel";

function route(id: string, seconds: number | null, overrides: Partial<RouteCandidate> = {}) {
  return makeRouteCandidate({ id, direction_label: `${id}の方位`, estimated_duration_seconds: seconds, ...overrides });
}

/** 行を「id:群:名前」で並べる。 */
function entriesOf(entries: ReturnType<typeof routeListEntries<RouteCandidate>>) {
  return entries.map((e) => `${e.route.id}:${e.group}:${e.name}`);
}

describe("routeListEntries", () => {
  it("生成した候補を届いた順（おすすめの順）のまま1から「候補N」と番号を振り、最速の印の1本も前へ動かさず、組み合わせたルートは後へ「組み合わせN」で並べる", () => {
    const generated = [route("a", 900), route("b", 600, { is_fastest: true }), route("c", 500)];
    const edits = [
      { route: route("e2", 700), number: 2 },
      { route: route("e1", 650), number: 1 },
    ];
    expect(entriesOf(routeListEntries(generated, edits))).toEqual([
      `a:generated:${translate("route.tabLabel.generated", { number: "1" })}`,
      `b:generated:${translate("route.tabLabel.generated", { number: "2" })}`,
      `c:generated:${translate("route.tabLabel.generated", { number: "3" })}`,
      `e2:spliced:${translate("route.tabLabel.spliced", { number: "2" })}`,
      `e1:spliced:${translate("route.tabLabel.spliced", { number: "1" })}`,
    ]);
  });

  it.each([
    ["速い順は所要時間の短い順にし、所要時間の無い候補は後ろへ置く", "duration", null, ["c", "b", "a", "n"]],
    ["距離の目標があれば、目標に近い順にする", "distance", 20, ["b", "c", "n", "a"]],
    ["距離の目標が無ければ、短い順にする", "distance", null, ["a", "n", "b", "c"]],
  ] as const)("%s。名前はおすすめの順のまま", (_, sort, goal, expected) => {
    const generated = [
      route("a", 900, { distance_km: 15 }),
      route("b", 600, { distance_km: 20.5 }),
      route("c", 500, { distance_km: 22 }),
      route("n", null, { distance_km: 16 }),
    ];
    const entries = routeListEntries(generated, [], sort, goal);
    expect(entries.map((entry) => entry.route.id)).toEqual(expected);
    const number = (id: string) => String(generated.findIndex((candidate) => candidate.id === id) + 1);
    expect(entries.map((entry) => entry.name)).toEqual(
      expected.map((id) => translate("route.tabLabel.generated", { number: number(id) })),
    );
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

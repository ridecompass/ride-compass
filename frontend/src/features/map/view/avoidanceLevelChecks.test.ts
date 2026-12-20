/**
 * `features/map/view/avoidanceLevelChecks.ts`——避け方の段ごとのチェックが、組んだ段で塗らない段を凡例で隠す鍵へ読み書きすること。
 *
 * ここで見ないもの: 一覧の目盛りの見た目と押した段の名前（`app/page.test.tsx`が画面から見る）、チェックを外した段の道を地図で塗らないこと
 * （`features/map/scene/groups/roadLines.test.ts`）。
 */
import { describe, expect, it } from "vitest";

import { AVOIDANCE_LEVELS } from "@/testing/clientConfig";
import type { RoadAvoidanceView } from "@/types/route";

import { AVOIDANCE_LEVELS_LEGEND_KEY, hiddenAfterLevelCheck, levelChecksOf } from "./avoidanceLevelChecks";

const AVOIDANCE: RoadAvoidanceView = { levels: AVOIDANCE_LEVELS, sections: [], rows: [] };
const ALL_KEYS = AVOIDANCE_LEVELS.map(({ key }) => key);

describe("levelChecksOf", () => {
  it.each([
    { name: "隠した段が無い", hiddenLevels: [], checked: ALL_KEYS, all: true },
    {
      name: "一部の段を隠した",
      hiddenLevels: ["avoid"],
      checked: ALL_KEYS.filter((k) => k !== "avoid"),
      all: "indeterminate",
    },
    { name: "全部の段を隠した", hiddenLevels: ALL_KEYS, checked: [], all: false },
  ])("$name", ({ hiddenLevels, checked, all }) => {
    const checks = levelChecksOf(AVOIDANCE, "light", {
      [AVOIDANCE_LEVELS_LEGEND_KEY]: hiddenLevels,
      highway: ALL_KEYS,
    });

    expect(checks.levels.filter((level) => level.checked).map(({ key }) => key)).toEqual(checked);
    expect(checks.all).toBe(all);
  });
});

describe("hiddenAfterLevelCheck", () => {
  it("段だけを出す・隠し、ほかの凡例の隠し方は残す。null は全部の段", () => {
    const hidden = { [AVOIDANCE_LEVELS_LEGEND_KEY]: ["avoid", "prefer"], highway: ["trunk"] };

    expect(hiddenAfterLevelCheck(AVOIDANCE, hidden, "avoid", true)).toEqual({
      [AVOIDANCE_LEVELS_LEGEND_KEY]: ["prefer"],
      highway: ["trunk"],
    });
    expect(hiddenAfterLevelCheck(AVOIDANCE, hidden, "pass", false)).toEqual({
      [AVOIDANCE_LEVELS_LEGEND_KEY]: ["avoid", "prefer", "pass"],
      highway: ["trunk"],
    });
    expect(hiddenAfterLevelCheck(AVOIDANCE, hidden, null, true)).toEqual({
      [AVOIDANCE_LEVELS_LEGEND_KEY]: [],
      highway: ["trunk"],
    });
    expect(hiddenAfterLevelCheck(AVOIDANCE, hidden, null, false)[AVOIDANCE_LEVELS_LEGEND_KEY]).toEqual(
      expect.arrayContaining(ALL_KEYS),
    );
  });
});

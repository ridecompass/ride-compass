/**
 * `features/map/view/avoidanceLevelChecks.ts`——避け方の段ごとのチェックが、出している層の凡例の行のチェックをまとめて読み書きすること。
 *
 * ここで見ないもの: 一覧の目盛りの見た目と押した段の名前（`app/page.test.tsx`が画面から見る）。
 */
import { describe, expect, it } from "vitest";

import { AVOIDANCE_LEVELS, avoidanceRow } from "@/testing/clientConfig";
import type { RoadAvoidanceView } from "@/types/route";

import { hiddenAfterLevelCheck, levelChecksOf } from "./avoidanceLevelChecks";

const AVOIDANCE: RoadAvoidanceView = {
  levels: AVOIDANCE_LEVELS,
  sections: [],
  rows: [
    avoidanceRow("highway.trunk", "highway", { default: "avoid" }),
    avoidanceRow("highway.primary", "highway", { default: "avoid" }),
    avoidanceRow("highway.residential", "highway"),
    avoidanceRow("surface.gravel", "surface", { default: "avoid" }),
  ],
};
const SHOWN = ["highway", "surface"];
const checkedOf = (checks: ReturnType<typeof levelChecksOf>) =>
  Object.fromEntries(checks.levels.map(({ key, checked }) => [key, checked]));

describe("levelChecksOf", () => {
  it("段ごとに、出している層のその段の行が全部出ていれば真・全部隠れていれば偽・一部なら途中、行が無ければ null。選んだ段で数える", () => {
    const checks = levelChecksOf(AVOIDANCE, { "highway.residential": "prefer" }, "light", SHOWN, {
      highway: ["trunk"],
    });

    expect(checkedOf(checks)).toEqual({
      prefer: true,
      slight_prefer: null,
      pass: null,
      slight_avoid: null,
      avoid: "indeterminate",
      exclude: null,
    });
    expect(checks.all).toBe("indeterminate");
    // 出していない層の行は数えない。
    expect(checkedOf(levelChecksOf(AVOIDANCE, {}, "light", ["surface"], { highway: ["trunk"] })).avoid).toBe(true);
  });
});

describe("hiddenAfterLevelCheck", () => {
  it("段の行だけを出す・隠し、ほかの行と出していない層の隠し方は残す。null は全部の段", () => {
    const hidden = { highway: ["trunk", "residential", "gone"], footpath: ["steps"] };

    expect(hiddenAfterLevelCheck(AVOIDANCE, {}, ["highway"], hidden, "avoid", true)).toEqual({
      highway: ["residential", "gone"],
      footpath: ["steps"],
    });
    expect(hiddenAfterLevelCheck(AVOIDANCE, {}, SHOWN, { highway: [] }, "avoid", false)).toEqual({
      highway: ["trunk", "primary"],
      surface: ["gravel"],
    });
    expect(hiddenAfterLevelCheck(AVOIDANCE, {}, ["highway"], hidden, null, true)).toEqual({
      highway: ["gone"],
      footpath: ["steps"],
    });
  });
});

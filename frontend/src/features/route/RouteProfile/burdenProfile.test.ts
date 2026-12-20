// @vitest-environment node
/**
 * `features/route/RouteProfile/burdenProfile.ts`——札の並びと最初に出す軸、札の行と「ほか」への振り分け、標高の図に塗る坂、帯の段と濃さ。
 *
 * ここで見ないもの: 札を押して出す・消すこと、坂と帯を描くこと → `RouteProfile.test.tsx`。分への丸め → `lib/duration.test.ts`。
 */
import { describe, expect, it } from "vitest";

import { routeStretches } from "@/lib/routeDistance";
import { makeRouteSegment, penaltyFields } from "@/testing/routeFixtures";

import {
  SLOPE_MIN_SECONDS,
  SLOPE_SEGMENT_MIN_SECONDS,
  burdenChips,
  climbSlopes,
  lensLevel,
  levelShade,
  splitChipRow,
} from "./burdenProfile";

describe("burdenChips", () => {
  it("軸を大きい順に並べ、1分以上の軸だけを最初に出す", () => {
    expect(burdenChips({ headwind: 20, ascent: 120, vibration: 90 })).toEqual({
      chips: [
        { axisId: "ascent", seconds: 120 },
        { axisId: "vibration", seconds: 90 },
        { axisId: "headwind", seconds: 20 },
      ],
      initiallyShown: ["ascent", "vibration"],
    });
  });
});

describe("splitChipRow", () => {
  const { chips } = burdenChips({ a: 300, b: 200, c: 100, d: 10 });
  const MAJOR = burdenChips({ a: 300, b: 200, c: 100 }).chips;

  it.each([
    {
      why: "1分以上の札が全部入っても、1分未満の札は「ほか」に入れ、「ほか」の幅を取る",
      items: chips,
      rowWidth: 100 + 4 + 100 + 4 + 100,
      row: ["a", "b"],
      other: ["c", "d"],
    },
    {
      why: "1分未満の札が無く全部が入るなら「ほか」の幅を取らない",
      items: MAJOR,
      rowWidth: 100 + 4 + 100 + 4 + 100,
      row: ["a", "b", "c"],
      other: [],
    },
    {
      why: "入らない札から後ろを「ほか」に入れ、「ほか」の幅を残す",
      items: MAJOR,
      rowWidth: 100 + 4 + 100 + 4 + 100 - 1,
      row: ["a"],
      other: ["b", "c"],
    },
    {
      why: "行をまだ測っていない間は、1分以上の札を全部行に置く",
      items: chips,
      rowWidth: 0,
      row: ["a", "b", "c"],
      other: ["d"],
    },
  ])("$why", ({ items, rowWidth, row, other }) => {
    const split = splitChipRow(
      items,
      items.map(() => 100),
      rowWidth,
      100,
      4,
    );
    expect([split.row.map(({ axisId }) => axisId), split.other.map(({ axisId }) => axisId)]).toEqual([row, other]);
  });
});

describe("climbSlopes", () => {
  /** 1kmずつの区間（登坂の秒の並び）。 */
  const columns = (seconds: number[]) =>
    routeStretches(seconds.map((ascent) => makeRouteSegment({ distance_km: 1, ...penaltyFields({ ascent }, 1) })));
  /** 0kmから1kmごとに`gain`mずつ上がる標高の線。 */
  const run = (count: number, gain: number) =>
    Array.from({ length: count + 1 }, (_, index) => ({ km: index, value: index * gain }));
  const BELOW = SLOPE_SEGMENT_MIN_SECONDS - 1;
  const HALF = SLOPE_MIN_SECONDS / 2;

  it.each([
    {
      why: "下限以上の区間を、下限に届かない区間を1つ挟んでつなぎ、つないだ区間の秒の和を坂の秒にする",
      seconds: [HALF, BELOW, HALF],
      slopes: [[0, 3, HALF * 2 + BELOW]],
    },
    {
      why: "下限に届かない区間が2つ続けば坂を分け、合計が下限に届かない坂は塗らない",
      seconds: [HALF, BELOW, BELOW, HALF],
      slopes: [],
    },
    { why: "合計が坂の下限ちょうどなら塗る", seconds: [HALF, HALF], slopes: [[0, 2, SLOPE_MIN_SECONDS]] },
    {
      why: "下限に届かない区間だけでは、合計が坂の下限を超えても坂にしない",
      seconds: [BELOW, BELOW, BELOW, BELOW],
      slopes: [],
    },
  ])("$why", ({ seconds, slopes }) => {
    const found = climbSlopes(columns(seconds), "ascent", []);
    expect(found.map(({ startKm, endKm, seconds: sum }) => [startKm, endKm, sum])).toEqual(slopes);
  });

  it("上る高さは坂の範囲の標高の線の上りの和で、範囲に標高の点が無ければnull", () => {
    const stretch = columns([SLOPE_MIN_SECONDS, 0, 0]);
    expect(climbSlopes(stretch, "ascent", [run(3, 10)])[0].gainM).toBe(10);
    expect(climbSlopes(stretch, "ascent", [])[0].gainM).toBeNull();
  });
});

describe("lensLevel と levelShade", () => {
  it.each([
    { value: null, level: 0 },
    { value: 9.9, level: 0 },
    { value: 10, level: 1 },
    { value: 30, level: 2 },
  ])("1kmあたり$value秒は段$level（境目ちょうどは上の段）", ({ value, level }) => {
    expect(lensLevel([10, 30], value)).toBe(level);
  });

  it("いちばん下の段は塗らず、上の段ほど濃く、いちばん上の段は不透明。いちばん薄い段も透明ではない", () => {
    const shades = [0, 1, 2, 3].map((level) => levelShade(level, 4));
    expect(shades[0]).toBeNull();
    expect(shades[1]).toBeGreaterThan(0);
    expect(shades[1]!).toBeLessThan(shades[2]!);
    expect(shades[3]).toBe(1);
  });
});

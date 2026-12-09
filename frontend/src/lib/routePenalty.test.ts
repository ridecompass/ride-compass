/**
 * `lib/routePenalty.ts`——内訳の行と難所の書き方。
 *
 * 見るもの: 一覧が届くまで・取れない間の行の名前と軸の色。好む道で下げた分が上回った難所を「−」で書くこと。
 *
 * ここで見ないもの: 軸の行の並びと事実 → `features/route/RouteProfile/RouteProfile.test.tsx`。
 */
import { describe, expect, it } from "vitest";

import palette from "@/types/generated/palette.json";

import { costAxisColor, formatBurden, formatPenalty, penaltyRows, type PenaltyCatalog } from "./routePenalty";

const AXIS_SECONDS = { stopping: 30 };
const NOT_LOADED: Omit<PenaltyCatalog, "failed"> = {
  axes: [],
  axisColors: {},
  loaded: false,
};

describe("penaltyRows", () => {
  it.each([
    [false, "読み込み中"],
    [true, "取得できません"],
  ])("一覧が届いていない間（失敗 %s）は、どの行の名前も「%s」", (failed, label) => {
    expect(penaltyRows(AXIS_SECONDS, { ...NOT_LOADED, failed }).map((row) => row.label)).toEqual([label]);
  });

  it("好む道で下げた分が上乗せを上回った難所は「−」で書く", () => {
    expect([
      formatPenalty(-180),
      formatBurden(-180),
      formatBurden(660),
      formatBurden(20),
      formatBurden(-20),
      formatBurden(0),
    ]).toEqual(["−3分", "−3分ぶん", "11分ぶん", "1分未満", "−1分未満", "0分"]);
  });
});

describe("costAxisColor", () => {
  it("一覧が届くまでは中立の色、届いたら一覧が配るその軸の色で、届いた一覧に無い軸は既定の色で塗らずに投げる", () => {
    expect(costAxisColor(NOT_LOADED, "stopping")).toBe(palette.semantic.neutral);
    expect(costAxisColor({ axisColors: { stopping: "#000007" }, loaded: true }, "stopping")).toBe("#000007");
    expect(() => costAxisColor({ axisColors: { other: "red" }, loaded: true }, "stopping")).toThrow();
  });
});

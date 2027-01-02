/**
 * `lib/routePenalty.ts`——軸の名前と色・負荷の書き方。
 *
 * 見るもの: 一覧が届くまで・取れない間の軸の名前と軸の色。好む道で下げた分が上回った負荷を「−」で書くこと。
 *
 * ここで見ないもの: 札の並び → `features/route/RouteProfile/burdenProfile.test.ts`。
 */
import { describe, expect, it } from "vitest";

import { translate } from "@/i18n/config";
import palette from "@/types/generated/palette.json";

import { costAxisColor, costAxisLabel, formatBurden } from "./routePenalty";

const NOT_LOADED = { axes: [], axisColors: {}, loaded: false };

describe("costAxisLabel・formatBurden", () => {
  it.each([
    [false, "読み込み中"],
    [true, "取得できません"],
  ])("一覧が届いていない間（失敗 %s）は、軸の名前は「%s」", (failed, label) => {
    expect(costAxisLabel({ ...NOT_LOADED, failed }, "stopping")).toBe(label);
  });

  it("好む道で下げた分が上乗せを上回った負荷は「−」で書き、1に満たない負荷は0と書き分ける", () => {
    const written = [-180, 660, 0, 20].map(formatBurden);
    expect(written).toEqual(["−3", "11", "0", translate("common.underOneBurden")]);
  });
});

describe("costAxisColor", () => {
  it("一覧が届くまでは中立の色、届いたら一覧が配るその軸の色で、届いた一覧に無い軸は既定の色で塗らずに投げる", () => {
    expect(costAxisColor(NOT_LOADED, "stopping")).toBe(palette.semantic.neutral);
    expect(costAxisColor({ axisColors: { stopping: "#000007" }, loaded: true }, "stopping")).toBe("#000007");
    expect(() => costAxisColor({ axisColors: { other: "red" }, loaded: true }, "stopping")).toThrow();
  });
});

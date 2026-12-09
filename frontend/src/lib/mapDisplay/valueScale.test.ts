// @vitest-environment node
/**
 * `lib/mapDisplay/valueScale.ts`——地図がレンズを塗る段の並び（下限・鍵・範囲の文字・体感ラベル・色）。
 * 入口は`valueBands`・`bandCondition`・`bandStep`で、確かめるのは戻り値（段の式はMapLibreと同じ評価器で値へ当てる）。
 * 配色の中継点は生成物の`palette.json`から引く（色の値はbackendの宣言が持ち、ここは並べ方を見る）。
 *
 * ここで見ないもの:
 * - 範囲の文字・鍵の書き方と、体感ラベルを添える条件 → `mapColorLegend.test.ts`
 * - 段の式で道・ルートの線を塗り、凡例の行を絞ること → `routeStyleModes.test.ts`・`features/map/scene/groups/axisLines.test.ts`
 * - 費用の軸の一覧の段から塗る宣言を作ること（`costLensPaint`）→ 項目をそのまま移すだけで、レンズの凡例
 *   （`features/map/view/lens.test.ts`）が通す
 * - 中継点の間の色の見え方（濁らないこと）→ 数の性質として書けず、管理画面の段のプレビューで見る
 */
import { describe, expect, it } from "vitest";

import { hexToRgb, rgbToHsl } from "@/lib/rgbHsl";
import { evaluateExpression } from "@/testing/mapExpressions";
import palette from "@/types/generated/palette.json";

import { bandCondition, bandStep, valueBands, type MapPaintDeclaration } from "./valueScale";

const { evaluation_good: GOOD, evaluation_mid: MID, evaluation_extreme: EXTREME } = palette.semantic;

/** 明るい地の上で`boundaries`の境界で塗る宣言。 */
const paint = (boundaries: readonly number[], bandLabels: readonly string[] = []): MapPaintDeclaration => ({
  ground: "light",
  boundaries,
  unit: "秒/km",
  bandLabels,
});
/** 境界`n`本（段は`n+1`）の段の色。値そのものは配色に効かない。 */
const colorsOf = (n: number) =>
  valueBands(paint(Array.from({ length: n }, (_, i) => i * 10))).map((band) => band.color);

/** 色相（度）。 */
const hueOf = (color: string) => rgbToHsl(hexToRgb(color))[0];

describe("段の配色", () => {
  it.each([1, 3, 10])("境界%i本でも、段は境界の数＋1で、一番下は良い色・一番上は最も悪い色", (n) => {
    const colors = colorsOf(n);
    expect(colors).toHaveLength(n + 1);
    expect([colors[0], colors[n]]).toEqual([GOOD, EXTREME]);
  });

  it.each([3, 10])("境界%i本でも、良い色の段は一番下の1つだけで、2段目は良い色と中の色の間の色相になる", (n) => {
    const second = hueOf(colorsOf(n)[1]);
    expect(second).toBeLessThan(hueOf(GOOD));
    expect(second).toBeGreaterThan(hueOf(MID));
  });

  it("段を増やしても、隣り合う段は違う色になる", () => {
    const colors = colorsOf(11);

    colors.slice(1).forEach((color, i) => expect(color, `段${i}と段${i + 1}`).not.toBe(colors[i]));
  });

  it("境界が無ければ、軽い色の段1つになる", () => {
    expect(colorsOf(0)).toEqual([GOOD]);
  });
});

describe("valueBands", () => {
  it("体感ラベルを段の範囲に添える", () => {
    expect(valueBands(paint([33], ["軽い", "重い"])).map((band) => band.label)).toEqual([
      "軽い[33秒/km未満]",
      "重い[33秒/km以上]",
    ]);
  });
});

describe("bandCondition", () => {
  const bands = valueBands(paint([30, 70]));
  const bandsOf = (value: number) =>
    bands.flatMap((_, index) =>
      evaluateExpression(bandCondition(bands, index, ["get", "v"]), { v: value }) ? [index] : [],
    );

  it.each([
    [29.99, 0],
    [30, 1],
    [69.99, 1],
    [70, 2],
  ])("値%sはちょうど1つの段%sに入り、境界ちょうどの値は上の段に入る", (value, band) => {
    expect(bandsOf(value)).toEqual([band]);
  });

  it("段が1つなら、どの値もその段に入る", () => {
    const single = valueBands(paint([]));
    expect(evaluateExpression(bandCondition(single, 0, ["get", "v"]), { v: -1000 })).toBe(true);
  });
});

describe("bandStep", () => {
  const bandOf = (bands: ReturnType<typeof valueBands>, value: number) =>
    evaluateExpression(
      bandStep(bands, ["get", "v"], (band) => band.key),
      { v: value },
    );

  // 後ろの段に覆われる段（下限が後ろの段以上）は選ばれない: 段の下限は[-∞,70,30,30,50]で、値の入る最後の段を選ぶ。
  it.each([
    [29.99, 0],
    [30, 3],
    [49.99, 3],
    [50, 4],
    [70, 4],
  ])("境界が昇順でない（[70,30,30,50]）の値%sに、下限を満たす最後の段%sを選ぶ", (value, index) => {
    const bands = valueBands(paint([70, 30, 30, 50]));
    expect(bandOf(bands, value)).toBe(bands[index].key);
  });

  it("段が1つなら、どの値もその段になる", () => {
    const single = valueBands(paint([]));
    expect(bandOf(single, -1000)).toBe(single[0].key);
  });
});

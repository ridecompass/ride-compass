// @vitest-environment node
/**
 * `lib/mapDisplay/routeStyleModes.ts`——ルートの線の色分けのモード（レンズ）の、色・破線の式。
 * 入口はレンズからモードを導く`lensRouteStyleMode`。式はMapLibreと同じ評価器で区間1本へ当て（`testing/mapExpressions.ts`）、
 * その区間が何色に塗られ、レンズのどの段の色か、破線になるかを見る。
 *
 * ここで見ないもの:
 * - 段の色・範囲の文字の決め方 → `valueScale.test.ts`・`mapColorLegend.test.ts`
 * - ルートの線をどのレンズで塗るか → `features/map/scene/scene.state.contract.test.ts`・`features/map/view/lens.test.ts`
 * - 区間が持つ値（代償の内訳）を作ること → backendのルート生成のテスト
 * - モードが区間のどの欄の値で塗るか（区間の地物に載る欄で決まる）と、一覧が届く前の線 →
 *   `features/map/scene/scene.state.contract.test.ts`
 * - モードを選ぶ画面と、選んだモードの式を地図へ渡すこと → `features/map/LensControl/LensControl.test.tsx`・
 *   `features/map/view/lens.test.ts`
 */
import { describe, expect, it } from "vitest";

import { evaluateExpression } from "@/testing/mapExpressions";
import palette from "@/types/generated/palette.json";

import { costLensPaint } from "./costLensPaint";
import { lensRouteStyleMode, ROUTE_LENS_SECONDS_PROPERTY, type RouteStyleMode } from "./routeStyleModes";
import { valueBands, type MapPaintDeclaration } from "./valueScale";

/** 区間1本の描かれ方: 塗る色・破線か。 */
function drawn(mode: RouteStyleMode, segment: Record<string, unknown>) {
  return {
    color: evaluateExpression(mode.colorExpression, segment),
    dashed: evaluateExpression(mode.noDataExpression, segment),
  };
}

/** 境界の手前・ちょうど・先と、両端の外の値。 */
function probeValues(boundaries: readonly number[]): number[] {
  expect(boundaries.length).toBeGreaterThan(0);
  return [boundaries[0] - 1000, ...boundaries.flatMap((b) => [b - 0.01, b, b + 0.01]), boundaries.at(-1)! + 1000];
}

/** どの値の区間も、値の入る段の色で塗り、境界ちょうどの値は上の段に入る。 */
function expectColorsMatchBands(
  mode: RouteStyleMode,
  paint: MapPaintDeclaration,
  boundaries: readonly number[],
  segmentOf: (v: number) => object,
) {
  const bandRows = valueBands(paint);
  expect(bandRows).toHaveLength(boundaries.length + 1);
  for (const value of probeValues(boundaries)) {
    const { color, dashed } = drawn(mode, segmentOf(value) as Record<string, unknown>);
    const band = boundaries.filter((boundary) => value >= boundary).length;
    expect({ value, color, dashed }).toEqual({
      value,
      color: bandRows[band].color,
      dashed: false,
    });
  }
}

describe("段で塗るモード（費用のレンズの1kmあたりの負荷）", () => {
  const paint = costLensPaint({ lens: { thresholds: [20, 50] } }, "light");
  const mode = lensRouteStyleMode({ lensId: "ax", display: paint });
  const segmentOf = (value: unknown) => ({
    [ROUTE_LENS_SECONDS_PROPERTY]: value === null ? {} : { ax: value, other: 99 },
  });

  it("区間のその軸の値の入る段の色で塗る", () => {
    expectColorsMatchBands(mode, paint, [20, 50], segmentOf);
  });

  it("値0の区間は最も軽い段で、値が無い区間だけが「データなし」の色の破線になる", () => {
    const lowest = valueBands(paint)[0];
    expect(drawn(mode, segmentOf(0))).toEqual({ color: lowest.color, dashed: false });
    expect(drawn(mode, segmentOf(null))).toEqual({
      color: palette.semantic.no_data,
      dashed: true,
    });
  });
});

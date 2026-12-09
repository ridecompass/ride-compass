// @vitest-environment node
/**
 * `lib/numberFormat.ts`——差の前に置く符号。候補の所要時間の差・編集の前後の差が、この符号で書かれる。
 *
 * ここで見ないもの:
 * - 桁での丸め（`roundToDigits`）——標準の`toFixed`へ渡すだけで、読むのはデバッグの記録だけ
 * - 差を何の桁で書くか・0の差をどう書くか → `features/route/routeTabLabel.test.ts`・`features/route/routeEditDiff.test.ts`
 */
import { describe, expect, it } from "vitest";

import { signMark } from "./numberFormat";

describe("signMark", () => {
  it.each([
    [3, "+"],
    [-3, "−"],
    [0, ""],
  ])("%sの前には「%s」", (value, mark) => {
    expect(signMark(value)).toBe(mark);
  });
});

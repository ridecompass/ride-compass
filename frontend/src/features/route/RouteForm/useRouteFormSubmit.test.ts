/**
 * 生成の前の検証（`RouteForm/useRouteFormSubmit.ts`）——目的地へ向かうのに目的地が無ければ、目的地か周回を促す。通れば前の文言を消す。
 *
 * ここで見ないもの:
 * - 出発地が仮の地点のままのとき（窓を出さず出発地の行へ導く） → `app/page.mobile.test.tsx`
 * - 文言を出す場所（「ルートの候補」欄・モバイルの地図の下の板） → `RouteOutcome/RouteOutcome.test.tsx`・`app/page.mobile.test.tsx`
 * - 検証を通った値で何を送るか（距離・経由地・目的地・候補数。周回はいつも距離を送る） → `useRouteGeneration.test.ts`
 * - 候補数の選び手が並べる数 → `GenerateRouteActions/GenerateRouteActions.test.tsx`
 * - 距離・候補数の値域 → 検証しない（入力はルーラー・件数の選び手で、保存値は読むときに範囲の外を捨てる。
 *   `useGenerationConditions.test.ts`）
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { translate } from "@/i18n/config";

import { useRouteFormSubmit } from "./useRouteFormSubmit";

const NO_DESTINATION = translate("route.formSubmit.noDestination", {
  destinationNeeded: translate("route.formSubmit.destinationNeeded"),
  loop: translate("route.shape.loop"),
});

interface Options {
  loop: boolean;
  destinationSet: boolean;
}

function renderSubmit(options: Options) {
  return renderHook((props: Options) => useRouteFormSubmit(props), { initialProps: options });
}

function check(result: { current: ReturnType<typeof useRouteFormSubmit> }) {
  let passed: boolean | undefined;
  act(() => {
    passed = result.current.check();
  });
  return passed;
}

describe("useRouteFormSubmit", () => {
  it.each([
    { label: "周回", options: { loop: true, destinationSet: false } },
    { label: "目的地を置いて目的地へ", options: { loop: false, destinationSet: true } },
  ])("「$label」なら生成する", ({ options }) => {
    const { result } = renderSubmit(options);

    expect(check(result)).toBe(true);
    expect(result.current.blocked).toBeNull();
  });

  it("目的地へ向かうのに目的地を置いていなければ生成せず、目的地か周回を促す。文言は押し直すまで残り、目的地を置いて押し直すと消えて生成する", () => {
    const { result, rerender } = renderSubmit({ loop: false, destinationSet: false });
    expect(result.current.blocked).toBe("noDestination");
    expect(check(result)).toBe(false);
    expect(result.current.error).toBe(NO_DESTINATION);

    rerender({ loop: false, destinationSet: true });
    expect(result.current.error).toBe(NO_DESTINATION);

    expect(check(result)).toBe(true);
    expect(result.current.error).toBeNull();
  });
});

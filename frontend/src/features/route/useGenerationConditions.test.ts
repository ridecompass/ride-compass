/**
 * 生成の条件（`useGenerationConditions.ts`）——周回か・距離の目標を決めるか・距離・候補数・つまみと倍率・道ごとの避け方を返し、
 * 形を切り替えると選んでいる地点を既定へ戻す。保存する値（地点以外）は開き直しても残る。倍率は、費用の軸の一覧が届いた後に、
 * 今の軸のものだけを送る。名前を付けて端末に保存していたコースの値は、読み込みのときに消す。
 *
 * ここで見ないもの:
 * - 地点（出発地以外）の置き方・動かし方・消し方と、検索・名前のある点で置いた地点の候補と、周回の間に覚えておく目的地 →
 *   `usePointPlacement.test.ts`
 * - 一覧が届かない間に倍率を送らないこと → `useRouteGeneration.result.test.ts`
 * - 保存の読み書きそのもの → `hooks/useStoredState.test.tsx`
 * - 地図で置いた出発地を位置の持ち主が受け取ったあと → `hooks/useLocation.test.ts`
 * - 地図のタップが選んだ地点を置く場面（「ルート設定」の条件が効いている間だけ） → `app/page.map.test.tsx`
 * - 条件を生成へ送る形 → `useRouteGeneration.test.ts`
 *
 * 差し替えたもの: 費用の軸の一覧の応答（網の層）。保存はテスト環境の`localStorage`を
 * 本物のまま使い、開き直しは同じ保存の上でフックを描き直して作る。
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { holdCostAxisCatalog } from "@/testing/backendServer";

import { useGenerationConditions } from "./useGenerationConditions";
import { STANDARD_COST_PREFERENCE } from "@/lib/costPreference";

function renderConditions() {
  const onOriginPlace = vi.fn();
  const rendered = renderHook(() => useGenerationConditions({ onOriginPlace, originLocated: true }));
  return { ...rendered, onOriginPlace };
}

/** 同じ保存の上で開き直す。 */
function reopen(rendered: { unmount: () => void }) {
  rendered.unmount();
  return renderConditions();
}

beforeEach(() => {
  window.localStorage.clear();
  // 既定は届かないまま（倍率を見るテストだけが届ける）。
  holdCostAxisCatalog();
});

describe("周回と距離の目標", () => {
  it.each([
    { label: "周回", initial: true, read: "loop", set: "switchShape" },
    { label: "距離の目標", initial: false, read: "distanceTargeted", set: "setDistanceTargeted" },
  ] as const)("$labelは既定で $initial で、変えたことは開き直しても残る", ({ initial, read, set }) => {
    const first = renderConditions();
    // 周回の間は距離の目標をいつも送るので、目的地へ向かう形で見る（周回の行は既定を見てから切り替える）。
    if (read === "distanceTargeted") act(() => first.result.current.switchShape(false));
    expect(first.result.current[read]).toBe(initial);

    act(() => first.result.current[set](!initial));

    expect(reopen(first).result.current[read]).toBe(!initial);
  });

  it("形を目的地へ切り替えると、出発地を選んでいても、目的地が無ければ目的地を選ぶ", () => {
    const { result } = renderConditions();
    act(() => result.current.selectPoint({ role: "origin" }));

    act(() => result.current.switchShape(false));

    expect(result.current.selectedPoint).toEqual({ role: "destination" });
  });
});

describe("距離と候補数", () => {
  it("入力した値は文字列のまま持ち、開き直しても残る", () => {
    const first = renderConditions();
    act(() => first.result.current.setDistanceInput("55"));
    act(() => first.result.current.setMaxRoutesInput("3"));

    const { result } = reopen(first);

    expect(result.current.distanceInput).toBe("55");
    expect(result.current.maxRoutesInput).toBe("3");
  });
});

describe("つまみと倍率", () => {
  it("変えたつまみと倍率は開き直しても残る", () => {
    const first = renderConditions();
    act(() =>
      first.result.current.setCostPreference({
        ...STANDARD_COST_PREFERENCE,
        strength: 1.5,
        multipliers: { ascent: 2, vibration: 1, gone: 2 },
      }),
    );

    expect(reopen(first).result.current.costPreference).toEqual({
      ...STANDARD_COST_PREFERENCE,
      strength: 1.5,
      multipliers: { ascent: 2, vibration: 1, gone: 2 },
    });
  });
});

describe("道ごとの避け方", () => {
  it("変えた避け方は開き直しても残る", () => {
    const first = renderConditions();

    act(() => first.result.current.setRoadAvoidance({ gravel: "exclude" }));

    expect(reopen(first).result.current.roadAvoidance).toEqual({ gravel: "exclude" });
  });
});

describe("保存していたコース", () => {
  it("名前を付けて端末に保存していたコースの値（2つの鍵）は、読み込みのときに端末から消す", () => {
    const keys = ["ridecompass:saved-courses", "ridecompass:saved-conditions"];
    for (const key of keys)
      window.localStorage.setItem(key, JSON.stringify([{ name: "週末", loop: true, distance: "30" }]));

    renderConditions();

    for (const key of keys) expect(window.localStorage.getItem(key)).toBeNull();
  });
});

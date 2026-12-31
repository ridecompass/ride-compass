/**
 * 生成の条件（`useGenerationConditions.ts`）——周回か・距離の目標を決めるか・距離・候補数・つまみと倍率・道ごとの避け方・選んだ
 * プリセットの既定と、変えた値が開き直しても残ること。
 *
 * ここで見ないもの:
 * - 地点（出発地以外）の置き方・動かし方・消し方と、検索・名前のある点で置いた地点の候補と、周回の間に覚えておく目的地 →
 *   `usePointPlacement.test.ts`
 * - 一覧が届かない間は、選んだ倍率をそのまま送ること → `useRouteGeneration.result.test.ts`
 * - 一覧が届いたあと、今の軸に無い倍率と無効を画面に出さず送らないこと → `app/page.test.tsx`
 * - 保存の読み書きそのもの → `hooks/useStoredState.test.tsx`
 * - 置いた出発地を位置の持ち主が受け取ったあと → `hooks/useLocation.test.ts`
 * - 地図の小窓から置く場面 → `app/page.map.test.tsx`
 * - 条件を生成へ送る形 → `useRouteGeneration.test.ts`
 *
 * 差し替えたもの: 費用の軸の一覧の応答（網の層。届かないままにし、保存した倍率をそのまま返させる）。保存はテスト環境の
 * `localStorage`を本物のまま使い、開き直しは同じ保存の上でフックを描き直して作る。
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { holdCostAxisCatalog } from "@/testing/backendServer";

import { useGenerationConditions } from "./useGenerationConditions";
import { STANDARD_COST_PREFERENCE } from "@/lib/costPreference";

function renderConditions() {
  return renderHook(() => useGenerationConditions({ onOriginPlace: vi.fn() }));
}

beforeEach(() => {
  window.localStorage.clear();
  holdCostAxisCatalog();
});

it("周回は既定で入り、距離の目標は既定で外れ、変えた条件は欄ごとに開き直しても残る", () => {
  const first = renderConditions();
  expect(first.result.current.loop).toBe(true);
  // 周回の間は距離の目標をいつも送るので、目的地へ向かう形にしてから既定を見る。
  act(() => first.result.current.switchShape(false));
  expect(first.result.current.distanceTargeted).toBe(false);
  const costPreference = {
    ...STANDARD_COST_PREFERENCE,
    strength: 1.5,
    multipliers: { ascent: 2, vibration: 1, gone: 2 },
  };
  const night = {
    name: "夜",
    short_label: null,
    description: "",
    cost_preference: STANDARD_COST_PREFERENCE,
    road_avoidance: { "surface.gravel": "exclude" as const },
  };

  act(() => {
    first.result.current.setDistanceTargeted(true);
    first.result.current.setDistanceInput("55");
    first.result.current.setMaxRoutesInput("3");
    first.result.current.setCostPreference(costPreference);
    first.result.current.setRoadAvoidance({ "surface.gravel": "exclude" });
    first.result.current.setChosenProfile(night);
  });
  first.unmount();

  const { result } = renderConditions();
  expect(result.current).toMatchObject({
    loop: false,
    distanceTargeted: true,
    distanceInput: "55",
    maxRoutesInput: "3",
  });
  expect(result.current.costPreference).toEqual(costPreference);
  expect(result.current.roadAvoidance).toEqual({ "surface.gravel": "exclude" });
  expect(result.current.chosenProfile).toEqual(night);
});

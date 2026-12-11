/**
 * 保存したコース（`useSavedConditions.ts`）——いまのコースを名前を付けて保存し、呼び出すと生成の条件
 * （`useGenerationConditions.ts`。本物を通す）のコースが保存した値に入れ替わり、負荷と道路は呼び出す前のまま残る。出発地は
 * 位置の持ち主へ渡す: 固定して保存したものは保存したときの出発地に、固定せずに保存したものは現在地へ戻す。一覧は開き直しても残る。
 *
 * ここで見ないもの:
 * - 保存値の1件ずつの読み方・名前の案・同じ名前の上書き → `savedConditions.test.ts`
 * - 一覧の表示と押した操作・出発地を固定するかの既定 → `SavedConditionsPanel/SavedConditionsPanel.test.tsx`
 * - 出発地を受け取ったあと（地図で置いた出発地・現在地の取り直し） → `hooks/useLocation.test.ts`
 *
 * 差し替えたもの: 費用の軸の一覧の応答（網の層）。保存はテスト環境の`localStorage`を本物のまま使う。
 */
import { translate } from "@/i18n/config";
import { serveCostAxisCatalog } from "@/testing/backendServer";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Coordinates } from "@/types/route";

import { useGenerationConditions } from "./useGenerationConditions";
import { useSavedConditions } from "./useSavedConditions";
import { STANDARD_COST_PREFERENCE } from "@/lib/costPreference";

const A: Coordinates = { latitude: 35.1, longitude: 139.1 };
const B: Coordinates = { latitude: 35.2, longitude: 139.2 };
const ORIGIN: Coordinates = { latitude: 35.3, longitude: 139.3 };

interface OriginProps {
  origin: Coordinates | null;
  originManual: boolean;
}

function renderSaved(initialOrigin: OriginProps = { origin: ORIGIN, originManual: false }) {
  const onOriginPlace = vi.fn();
  const onOriginFollowCurrent = vi.fn();
  const rendered = renderHook(
    ({ origin, originManual }: OriginProps) => {
      const conditions = useGenerationConditions({ onOriginPlace: () => {}, originLocated: origin !== null });
      return {
        conditions,
        saved: useSavedConditions({ conditions, origin, originManual, onOriginPlace, onOriginFollowCurrent }),
      };
    },
    { initialProps: initialOrigin },
  );
  return { ...rendered, onOriginPlace, onOriginFollowCurrent };
}

beforeEach(() => {
  window.localStorage.clear();
  serveCostAxisCatalog();
});

describe("保存して呼び出す", () => {
  it("保存したあとに変えたコースが、呼び出すと保存した値へ戻り、負荷と道路は呼び出す前のまま変わらない", () => {
    const { result } = renderSaved();
    act(() => result.current.conditions.selectPoint({ role: "waypoint", index: null }));
    act(() => {
      result.current.conditions.setLoop(false);
      result.current.conditions.setDistanceTargeted(false);
      result.current.conditions.setMaxRoutesInput("3");
      result.current.conditions.placeAtSelected(A, null);
      result.current.conditions.setDestination(B);
      result.current.conditions.setCostPreference(STANDARD_COST_PREFERENCE);
      result.current.conditions.setRoadAvoidance({});
    });
    act(() => result.current.saved.save("荒川へ", false));

    const laterCostPreference = { ...STANDARD_COST_PREFERENCE, strength: 0.5, multipliers: { ascent: 2 } };
    act(() => {
      result.current.conditions.setLoop(true);
      result.current.conditions.setDistanceTargeted(true);
      result.current.conditions.setDistanceInput("80");
      result.current.conditions.setMaxRoutesInput("5");
      result.current.conditions.removeWaypoint(0);
      result.current.conditions.clearDestination();
      result.current.conditions.setCostPreference(laterCostPreference);
      result.current.conditions.setRoadAvoidance({ gravel: "exclude" });
    });
    act(() => result.current.saved.recall(result.current.saved.saved[0]));

    const conditions = result.current.conditions;
    expect(conditions.loop).toBe(false);
    expect(conditions.distanceTargeted).toBe(false);
    expect(conditions.distanceInput).toBe("30");
    expect(conditions.maxRoutesInput).toBe("3");
    expect(conditions.waypoints).toEqual([A]);
    expect(conditions.destination).toEqual(B);
    expect(conditions.selectedPoint).toEqual({ role: "origin" });
    expect(conditions.costPreference).toEqual(laterCostPreference);
    expect(conditions.roadAvoidance).toEqual({ gravel: "exclude" });
  });

  it("名前が空なら仮の名前で保存し、一覧は開き直しても残る", () => {
    const first = renderSaved();
    act(() => first.result.current.saved.save("  ", false));
    first.unmount();

    expect(renderSaved().result.current.saved.saved.map((entry) => entry.name)).toEqual([
      `${translate("route.shape.loop")} ${translate("route.savedConditions.distance", { distance: "30" })}`,
    ]);
  });

  it("消すとその件だけが一覧から外れる", () => {
    const { result } = renderSaved();
    act(() => result.current.saved.save("A", false));
    act(() => result.current.saved.save("B", false));

    act(() => result.current.saved.remove("A"));

    expect(result.current.saved.saved.map((entry) => entry.name)).toEqual(["B"]);
  });
});

describe("前の形の保存", () => {
  it("負荷と道路も入れて保存していた前の鍵の一覧は出さず、その値を端末から消す", () => {
    const retired = "ridecompass:saved-conditions";
    window.localStorage.setItem(retired, JSON.stringify([{ name: "前の保存", loop: true, distance: "30" }]));

    const { result } = renderSaved();

    expect(result.current.saved.saved).toEqual([]);
    expect(window.localStorage.getItem(retired)).toBeNull();
  });
});

describe("出発地", () => {
  it("固定せずに保存したものは、呼び出したとき地図で置いた出発地があれば現在地へ戻し、現在地のままなら何もしない", () => {
    const { result, rerender, onOriginFollowCurrent } = renderSaved({ origin: A, originManual: true });
    act(() => result.current.saved.save("現在地から", false));
    rerender({ origin: ORIGIN, originManual: false });

    act(() => result.current.saved.recall(result.current.saved.saved[0]));
    expect(onOriginFollowCurrent).not.toHaveBeenCalled();

    rerender({ origin: A, originManual: true });
    act(() => result.current.saved.recall(result.current.saved.saved[0]));

    expect(onOriginFollowCurrent).toHaveBeenCalledOnce();
  });
});

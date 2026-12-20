/**
 * `features/route/RouteProfile/useProfileLayers.ts`——道のりのグラフに重ねるレイヤの選択と、端末に覚えること。
 *
 * ここで見ないもの: 一覧で選ぶ画面 → `RouteProfile.test.tsx`。保存・復元の仕組み → `hooks/useStoredState.ts`。
 */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useProfileLayers } from "./useProfileLayers";

const NO_AVOIDANCE = { levels: [], rows: [] };

describe("useProfileLayers", () => {
  it("はじめは標高を重ね、外したことを開き直しても覚えている", () => {
    const first = renderHook(() => useProfileLayers(NO_AVOIDANCE));
    expect(first.result.current.ids).toEqual(["elevation"]);
    act(() => first.result.current.toggle("elevation"));
    expect(first.result.current.ids).toEqual([]);
    first.unmount();

    const reopened = renderHook(() => useProfileLayers(NO_AVOIDANCE));
    expect(reopened.result.current.ids).toEqual([]);
    act(() => reopened.result.current.toggle("elevation"));
    expect(reopened.result.current.ids).toEqual(["elevation"]);
  });

  it("覚えた中に今は分からないレイヤ（画面の設定が届く前の道の層）があっても捨てない", () => {
    // 読むときに捨てると、画面の設定が届く前に開いた回で、選んでいた道の層が選択から消える。
    localStorage.setItem("ridecompass:profile-layers", JSON.stringify(["road_layer", "elevation"]));
    const { result } = renderHook(() => useProfileLayers(NO_AVOIDANCE));
    expect(result.current.ids).toEqual(["road_layer", "elevation"]);
  });
});

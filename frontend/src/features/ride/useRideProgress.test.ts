/**
 * `features/ride/useRideProgress.ts: useRideProgress`——走行中のルートの上の位置を当て、当てた位置を一時保存に載せ、
 * 読み込み直して戻したルートではその位置から続ける。
 *
 * ここで見ないもの:
 * - 1つの位置から距離を選ぶ決まり → `routeProgress.test.ts`・`useRouteProgress.test.ts`。外れたときの止め方 → `app/page.ride.test.tsx`
 * - 保存の書き方・期限・復元の知らせ → `rideSession.test.ts`・`useRideSession.test.ts`
 * - 当てた位置が保存に載り、読み込み直したあと続きから案内すること → `app/page.rideControl.test.tsx`
 */
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { makeRouteCandidate, routeThrough } from "@/testing/routeFixtures";
import type { Coordinates, RouteCandidate } from "@/types/route";

import { saveRideProgress, saveRideRoute, type RideSession } from "./rideSession";
import { useRideProgress } from "./useRideProgress";

// 北緯35度の上を、東へ経度0.02度進んで同じ道を戻る往復（行きは0〜2km、帰りは2〜4km）。
function outAndBack(id: string): RouteCandidate {
  return makeRouteCandidate({
    id,
    ...routeThrough({ WEST: [139, 35], EAST: [139.02, 35] }, ["WEST", "EAST", "WEST"], [2, 2]),
  });
}

// 行きの0.5km・帰りの3.5kmと同じ地点。
const QUARTER: Coordinates = { latitude: 35, longitude: 139.005 };
const ROUTE = outAndBack("r1");

afterEach(() => {
  window.localStorage.clear();
});

type Props = { route: RouteCandidate | null; riding: boolean; position: Coordinates | null };

function render() {
  const restored: RideSession[] = [];
  const hook = renderHook(
    ({ route, riding, position }: Props) =>
      useRideProgress({
        route,
        riding,
        resting: false,
        position,
        accuracyM: 20,
        headingDeg: null,
        onRestore: (session) => restored.push(session),
      }),
    { initialProps: { route: null, riding: false, position: null } as Props },
  );
  return { ...hook, restored };
}

describe("useRideProgress", () => {
  it("帰り道で読み込み直して戻したルートは、前に当てた位置から続く側に当て、別のルートと、作り直して同じ id が付いたルートと、走行モードを止めてから走り直した戻したルートでは始点に近い側から当てる", () => {
    saveRideRoute(ROUTE);
    saveRideProgress({ route: ROUTE, km: 3.4, resting: false }, Date.now());
    const { result, rerender, restored } = render();
    rerender({ route: restored[0].route, riding: true, position: QUARTER });
    expect(result.current.km).toBeCloseTo(3.5);

    rerender({ route: outAndBack("r2"), riding: true, position: QUARTER });
    expect(result.current.km).toBeCloseTo(0.5);

    rerender({ route: outAndBack("r1"), riding: true, position: QUARTER });
    expect(result.current.km).toBeCloseTo(0.5);

    rerender({ route: restored[0].route, riding: false, position: null });
    rerender({ route: restored[0].route, riding: true, position: QUARTER });
    expect(result.current.km).toBeCloseTo(0.5);
  });
});

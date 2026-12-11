// @vitest-environment node
/**
 * `features/route/ProfileChart/profileScale.ts: columnAtKm`——グラフ上の距離が入る区間と、その区間の中の割合。範囲の外は端の柱へ寄せ、
 * 長さの無い柱は選ばない。
 *
 * ここで見ないもの:
 * - 区間の長さの積み上げ・区間の中の割合から地点を出すこと → `lib/routeDistance.test.ts`
 * - 押した位置から距離を出すこと・選んだ地点を区間の選択にすること → `ProfileChart.test.tsx`
 */
import { describe, expect, it } from "vitest";

import { routeStretches } from "@/lib/routeDistance";
import { makeRouteSegment } from "@/testing/routeFixtures";

import { columnAtKm } from "./profileScale";

const segment = (distanceKm: number) => makeRouteSegment({ distance_km: distanceKm, end_longitude: 1 });

describe("columnAtKm", () => {
  const columns = routeStretches([segment(1), segment(0), segment(2)]);

  it.each([
    { km: 0.25, column: 0, fraction: 0.25, why: "距離が入る柱と、柱の中の割合" },
    { km: 1, column: 2, fraction: 0, why: "柱の境目ちょうどは後ろの柱の始まりで、長さの無い柱は選ばない" },
    { km: -0.5, column: 0, fraction: 0, why: "始点より手前は始めの柱へ寄せる" },
    { km: 10, column: 2, fraction: 1, why: "終点より先は終わりの柱へ寄せる" },
  ])("$why", ({ km, column, fraction }) => {
    expect(columnAtKm(columns, km)).toEqual({ column: columns[column], fraction });
  });

  it("長さのある柱が無ければnull", () => {
    expect(columnAtKm(routeStretches([segment(0)]), 0)).toBeNull();
  });
});

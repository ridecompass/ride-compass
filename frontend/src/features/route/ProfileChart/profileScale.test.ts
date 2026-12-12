// @vitest-environment node
/**
 * `features/route/ProfileChart/profileScale.ts: columnAtKm`——グラフ上の距離が入る区間と、その区間の中の割合。範囲の外は端の柱へ寄せ、
 * 長さの無い柱は選ばない。
 * `features/route/ProfileChart/profileScale.ts: viewAround`——グラフを広げて見せる範囲。指・ホイールで広げても横軸の外を見せず、
 * 細くしすぎず、全体まで縮めたら広げていない表示へ戻す。
 *
 * ここで見ないもの:
 * - 区間の長さの積み上げ・区間の中の割合から地点を出すこと → `lib/routeDistance.test.ts`
 * - 押した位置から距離を出すこと・選んだ地点を区間の選択にすること → `ProfileChart.test.tsx`
 */
import { describe, expect, it } from "vitest";

import { routeStretches } from "@/lib/routeDistance";
import { makeRouteSegment } from "@/testing/routeFixtures";

import { columnAtKm, MIN_VIEW_KM, viewAround } from "./profileScale";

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

describe("viewAround", () => {
  it.each([
    { anchorKm: 25, ratio: 0.5, spanKm: 10, view: { startKm: 20, endKm: 30 }, why: "距離を範囲の中の割合の所に置く" },
    { anchorKm: 2, ratio: 0.5, spanKm: 10, view: { startKm: 0, endKm: 10 }, why: "始点より手前へははみ出さない" },
    { anchorKm: 49, ratio: 0.5, spanKm: 10, view: { startKm: 40, endKm: 50 }, why: "横軸の右端より先へははみ出さない" },
    {
      anchorKm: 25,
      ratio: 0.5,
      spanKm: MIN_VIEW_KM / 4,
      view: { startKm: 25 - MIN_VIEW_KM / 2, endKm: 25 + MIN_VIEW_KM / 2 },
      why: "最も短い長さより細くしない",
    },
    { anchorKm: 25, ratio: 0.5, spanKm: 50, view: null, why: "横軸の全体まで縮めたら、広げていない表示へ戻す" },
  ])("$why", ({ anchorKm, ratio, spanKm, view }) => {
    expect(viewAround(anchorKm, ratio, spanKm, 50)).toEqual(view);
  });
});

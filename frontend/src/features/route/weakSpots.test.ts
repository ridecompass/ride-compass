// @vitest-environment node
/**
 * `features/route/weakSpots.ts`——ルートの範囲の難所（登坂・道の区分・負荷の重い所）を通る順に取り出す。
 *
 * ここで見ないもの: 難所の名前と「どれだけか」の書き方・札の並び → `app/page.routeEdit.test.tsx`。
 */
import { describe, expect, it } from "vitest";

import { makeRouteCandidate, penaltyFields, routeThrough, type Places } from "@/testing/routeFixtures";
import { vocabulary } from "@/types/generated/vocabulary";
import type { RouteSegmentDetail } from "@/types/route";

import { weakSpotsOf, type WeakSpot } from "./weakSpots";

const NAMES = [..."ABCDEFGHIJKLM"];
const PLACES: Places = Object.fromEntries(NAMES.map((name, i) => [name, [139 + i * 0.01, 35]]));

/** 1kmずつの区間を並べたルート。`heights`は地点ごとの標高（省けば平ら）。 */
function route(parts: Partial<RouteSegmentDetail>[], heights: number[] = parts.concat({}).map(() => 0)) {
  const shape = routeThrough(
    PLACES,
    NAMES.slice(0, parts.length + 1),
    parts.map(() => 1),
  );
  return makeRouteCandidate({
    ...shape,
    segments: shape.segments.map((segment, i) => ({ ...segment, ...parts[i] })),
    geometry: {
      type: "LineString",
      // 地点の間に点を1つ挟む形なので、間の点は両端の真ん中の高さにする。
      coordinates: shape.geometry.coordinates.map((at, i) => [
        ...at,
        (heights[Math.floor(i / 2)] + heights[Math.ceil(i / 2)]) / 2,
      ]),
    },
  });
}

const burden = (axisId: string, seconds: number) => penaltyFields({ [axisId]: seconds }, 1);
const surface = (value: string, distance_km = 1) => ({ road_classes: { surface: [{ value, distance_km }] } });
const places = (spots: readonly WeakSpot[]) =>
  spots.map(({ axisId, roadClass, startKm, endKm }) => [axisId ?? roadClass?.key, startKm, endKm]);

describe("weakSpotsOf", () => {
  it("負荷の重い区間を、一番効いている軸で挙げ、続く区間は停止の数を足して1つにする", () => {
    const stops = [{ label: "信号", count: 2 }];
    const spots = weakSpotsOf(
      route([
        burden("stopping", 100),
        { ...burden("stopping", 200), stops },
        { ...burden("stopping", 300), stops },
        burden("vibration", 200),
      ]),
      0,
      4,
    );
    expect(places(spots)).toEqual([
      ["stopping", 1, 3],
      ["vibration", 3, 4],
    ]);
    expect(spots[0].stops).toBe(4);
  });

  it("走りにくい道の区分を、区間の中の並びの位置で挙げる", () => {
    const mixed = {
      road_classes: {
        surface: [
          { value: "asphalt", distance_km: 0.6 },
          { value: "gravel", distance_km: 0.4 },
        ],
      },
    };
    const [spot, ...rest] = weakSpotsOf(route([{}, mixed]), 0, 2);
    expect(rest).toEqual([]);
    expect(spot.roadClass).toEqual({ layerId: "surface", key: "gravel" });
    expect(spot.startKm).toBeCloseTo(1.6);
    expect(spot.endKm).toBeCloseTo(2);
  });

  it("登坂は標高の線から上りの続く範囲で挙げ、勾配は区間の続く急さと比べて急な方にする。登りの負荷の重い区間では重ねて挙げない", () => {
    const climbing = { ...burden(vocabulary.climbAxisId, 600), sustained_gradient_percent: 9 };
    const spots = weakSpotsOf(route([{}, climbing, climbing, {}], [0, 0, 40, 80, 80]), 0, 4);
    expect(places(spots)).toEqual([[vocabulary.climbAxisId, 1, 3]]);
    expect(spots[0].climb).toEqual({ upM: 80, gradePercent: 9 });
  });

  it("緩い上りは挙げない", () => {
    expect(weakSpotsOf(route([{}, {}], [0, 10, 20]), 0, 2)).toEqual([]);
  });

  it("範囲の外は挙げず、またぐ所は範囲で切る", () => {
    const spots = weakSpotsOf(route([surface("gravel"), {}, surface("gravel"), surface("soil")]), 0.5, 2.5);
    expect(places(spots)).toEqual([
      ["gravel", 0.5, 1],
      ["gravel", 2, 2.5],
    ]);
  });

  it("1つの種類が並びを埋めないよう、種類ごとに長い所から数を絞る", () => {
    // 砂利が1つおきに6か所。3つ目だけ短い。
    const parts = Array.from({ length: 11 }, (_, i) =>
      i % 2 === 1
        ? {}
        : i === 4
          ? {
              road_classes: {
                surface: [
                  { value: "gravel", distance_km: 0.3 },
                  { value: "asphalt", distance_km: 0.7 },
                ],
              },
            }
          : surface("gravel"),
    );
    const spots = weakSpotsOf(route([...parts, surface("soil")]), 0, 12);
    const gravel = spots.filter(({ roadClass }) => roadClass?.key === "gravel");
    expect(gravel).toHaveLength(4);
    expect(gravel.map(({ startKm }) => startKm)).not.toContain(4);
    expect(spots.at(-1)?.roadClass?.key).toBe("soil");
  });
});

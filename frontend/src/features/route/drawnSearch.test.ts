// @vitest-environment node
/**
 * `features/route/drawnSearch.ts`——道指定で描いた線を今のルートに当て、生成に頼む要求と、返った候補から今と違う道の区間を出す。
 *
 * ここで見ないもの: 候補が足りるまで順に頼むこと・見つけた道をつないで評価すること → `useRouteEdit.test.ts`。
 * 要求のほかの欄の組み立て → `generationRequest.test.ts`。
 */
import { describe, expect, it } from "vitest";

import { STANDARD_COST_PREFERENCE } from "@/lib/costPreference";
import { makeRouteCandidate, routeThrough, type Places } from "@/testing/routeFixtures";
import type { RideBand } from "@/types/route";

import { detoursIn, drawnRequests, drawnSearchOn } from "./drawnSearch";
import type { GenerationInput } from "./generationRequest";

// 東西に0.01度（約0.91km）ずつ並ぶ今の道（A〜F）と、C〜D の北の地点（P〜U）。
const PLACES: Places = {
  A: [139.0, 35.0],
  B: [139.01, 35.0],
  C: [139.02, 35.0],
  D: [139.03, 35.0],
  E: [139.04, 35.0],
  F: [139.05, 35.0],
  P: [139.02, 35.004],
  Q: [139.03, 35.004],
  R: [139.02, 35.005],
  S: [139.03, 35.005],
  T: [139.02, 35.0045],
  U: [139.03, 35.0045],
  X: [139.025, 34.97],
};
const at = (name: string) => ({ longitude: PLACES[name][0], latitude: PLACES[name][1] });

const route = (names: string, cost_seconds = 0) =>
  makeRouteCandidate({ ...routeThrough(PLACES, [...names]), id: names, cost_seconds });

const NOW = route("ABCDEF");
/** P から Q へ描いた線。 */
const DRAWN: RideBand = { path: [at("P"), { longitude: 139.025, latitude: 35.004 }, at("Q")], widthM: 100 };
const SEARCH = drawnSearchOn(NOW, DRAWN, [])!;

const BASIS: GenerationInput = {
  origin: at("A"),
  distanceKm: 30,
  maxRoutes: 8,
  assumedSpeedKmh: 20,
  startTime: new Date("2026-10-01T00:00:00Z"),
  roadAvoidance: {},
  costPreference: STANDARD_COST_PREFERENCE,
  waypoints: [at("X")],
  destination: null,
  rideBands: [],
  startTimePinned: false,
};

describe("drawnSearchOn", () => {
  it("描いた線に近い所の1つ手前から1つ先までを探す範囲にし、逆に描いても走る向きにそろえる", () => {
    expect(SEARCH).toEqual({ start: 1, end: 4, along: { start: 2, end: 3 }, band: DRAWN });
    const drawnBack: RideBand = { ...DRAWN, path: [...DRAWN.path].reverse() };
    expect(drawnSearchOn(NOW, drawnBack, [])).toEqual(SEARCH);
  });

  // 描いた線は C〜D（2〜3）に当たり、余白は B と E（1 と 4）まで。
  it.each([
    ["手前の変更した所の終わりから", { start: 0, end: 2 }, { start: 2, end: 4 }],
    ["先の変更した所の始まりまで", { start: 3, end: 5 }, { start: 1, end: 3 }],
    ["手前の経由地から", { start: 2, end: 2 }, { start: 2, end: 4 }],
    ["描いた所がその変更の上なら、余白のとおりに", { start: 2, end: 3 }, { start: 1, end: 4 }],
  ])("探す範囲は、%s", (_, kept, expected) => {
    expect(drawnSearchOn(NOW, DRAWN, [kept])).toMatchObject(expected);
  });

  it("変更した所へ深く重ねて描いたら、描いた終わりまでを範囲に入れる", () => {
    const drawn: RideBand = { path: [at("B"), at("D")], widthM: 100 };
    expect(drawnSearchOn(NOW, drawn, [{ start: 2, end: 5 }])).toMatchObject({ start: 0, end: 4 });
  });

  it("周回の出発地をまたいで描いた線は、どの範囲にも当てない", () => {
    const across: RideBand = { path: [at("X"), at("A"), at("B")], widthM: 100 };
    expect(drawnSearchOn(route("ABCDEXA"), across, [])).toBeNull();
  });
});

describe("drawnRequests", () => {
  it("範囲の始まりから終わりまでを、描いた線の真ん中・始まり・終わりの点を通って結ぶ道を、距離の目標を置かずに頼む", () => {
    const requests = drawnRequests(BASIS, NOW, SEARCH);
    expect(requests.map(({ waypoints }) => waypoints)).toEqual([[DRAWN.path[1]], [DRAWN.path[0]], [DRAWN.path[2]]]);
    for (const request of requests) {
      expect(request).toMatchObject({
        ...at("B"),
        destination: at("E"),
        map_marks: [{ kind: "ride_band", path: DRAWN.path, width_m: DRAWN.widthM }],
        start_time: BASIS.startTime.toISOString(),
      });
      expect(request).not.toHaveProperty("distance_km");
    }
  });

  it("出発時刻は、今のルートが範囲の始まりを通る時刻にする", () => {
    const timed = {
      ...NOW,
      estimated_duration_seconds: 1500,
      segments: NOW.segments.map((segment, i) => ({
        ...segment,
        estimated_arrival_time: new Date(Date.UTC(2026, 9, 1, 9, i * 5)).toISOString(),
      })),
    };
    expect(drawnRequests(BASIS, timed, SEARCH)[0].start_time).toBe("2026-10-01T09:05:00.000Z");
  });
});

describe("detoursIn", () => {
  it("今と違う道の区間だけを、費用の小さい候補から順に取り出す", () => {
    expect(detoursIn([route("BCRSDE", 20), route("BCPQDE", 10)], NOW, SEARCH)).toEqual([
      { from: 2, to: 3, edgeIds: ["C-P", "P-Q", "Q-D"], swaps: true },
      { from: 2, to: 3, edgeIds: ["C-R", "R-S", "S-D"], swaps: true },
    ]);
  });

  it("描いた所の今の道を残して輪を足す道は、入れ替わる道より後ろに置く", () => {
    const found = detoursIn([route("BCPQDCDE", 10), route("BCRSDE", 20)], NOW, SEARCH);
    expect(found.map(({ edgeIds, swaps }) => [edgeIds[0], swaps])).toEqual([
      ["C-R", true],
      ["C-P", false],
    ]);
  });

  it.each([
    ["今と同じ道", "BCDE"],
    ["描いた所を通らない道", "BCXDE"],
    ["今のルートへつなげない道", "CPQDE"],
  ])("%sは候補にしない", (_, names) => {
    expect(detoursIn([route(names)], NOW, SEARCH)).toEqual([]);
  });

  it("描いた所の近くを通るのが今と同じ道の部分だけなら、候補にしない", () => {
    const beside: RideBand = {
      path: [139.02, 139.0225, 139.025, 139.0275, 139.03].map((longitude) => ({ longitude, latitude: 35.0008 })),
      widthM: 100,
    };
    expect(detoursIn([route("BCDXE")], NOW, drawnSearchOn(NOW, beside, [])!)).toEqual([]);
  });

  it("もう出した道とほとんど同じ道は足さない", () => {
    expect(detoursIn([route("BCPQDE"), route("BCPQDE")], NOW, SEARCH)).toHaveLength(1);
  });
});

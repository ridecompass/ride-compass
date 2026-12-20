// @vitest-environment node
/**
 * `features/route/generationRequest.ts`——生成の入力から、backendへ送る値と、前に作ったときから条件を変えたかを決める。
 * - `buildGenerateRequest`: 決まった項目（つまみと倍率を含む）は常に送り、目標距離・経由地・目的地・描いた帯は値があるときだけ送る
 * - `changedConditions`: 送る値のうち、利用者が選んでいない出発時刻を除いて変わった欄。倍率・除外の項目の並びは比べない
 *
 * ここで見ないもの:
 * - 画面の状態から入力を組み立てること・変えたことを作るボタンの印で出すこと → `useRouteGeneration.test.ts`・`page.mobile.test.tsx`
 * - 乗り換えの評価に生成の入力を使い回すこと → `useSpliceSession.preview.test.ts`
 */
import { describe, expect, it } from "vitest";

import { buildGenerateRequest, changedConditions, type ComparedField, type GenerationInput } from "./generationRequest";
import { STANDARD_COST_PREFERENCE } from "@/lib/costPreference";

const START = new Date("2026-10-04T01:30:00Z");

const LOOP: GenerationInput = {
  origin: { latitude: 35.68, longitude: 139.77 },
  distanceKm: 40,
  maxRoutes: 3,
  assumedSpeedKmh: 22,
  startTime: START,
  roadAvoidance: { "layer.row_a": "avoid", "layer.row_b": "pass" },
  costPreference: STANDARD_COST_PREFERENCE,
  waypoints: [],
  destination: null,
  rideBands: [],
  startTimePinned: false,
};

describe("buildGenerateRequest", () => {
  it("地点を置かなければ、出発地・目標距離・避け方・つまみと倍率・候補数・速度・出発時刻を送り、値の無い項目は載せない", () => {
    expect(buildGenerateRequest(LOOP)).toEqual({
      latitude: 35.68,
      longitude: 139.77,
      distance_km: 40,
      road_avoidance: { "layer.row_a": "avoid", "layer.row_b": "pass" },
      cost_preference: STANDARD_COST_PREFERENCE,
      max_routes: 3,
      assumed_speed_kmh: 22,
      start_time: "2026-10-04T01:30:00.000Z",
    });
  });

  it("目標距離が無ければ距離を載せず、置いた経由地と目的地を送る", () => {
    const waypoints = [
      { latitude: 35.7, longitude: 139.8 },
      { latitude: 35.71, longitude: 139.81 },
    ];
    const request = buildGenerateRequest({
      ...LOOP,
      distanceKm: null,
      waypoints,
      destination: { latitude: 35.75, longitude: 139.85 },
    });
    expect(request).not.toHaveProperty("distance_km");
    expect(request.waypoints).toEqual(waypoints);
    expect(request.destination).toEqual({ latitude: 35.75, longitude: 139.85 });
  });

  it("描いた帯を、描いた向きの線と幅のまま地図の印として送る", () => {
    const path = [
      { latitude: 35.7, longitude: 139.8 },
      { latitude: 35.71, longitude: 139.81 },
    ];
    expect(buildGenerateRequest({ ...LOOP, rideBands: [{ path, widthM: 120 }] }).map_marks).toEqual([
      { kind: "ride_band", path, width_m: 120 },
    ]);
  });
});

describe("changedConditions", () => {
  const changed = (overrides: Partial<GenerationInput>, before: Partial<GenerationInput> = {}) =>
    changedConditions({ ...LOOP, ...before }, { ...LOOP, ...overrides });
  const A = { latitude: 35.7, longitude: 139.8 };
  const B = { latitude: 35.71, longitude: 139.81 };

  it.each<[string, Partial<GenerationInput>, Partial<GenerationInput>, ComparedField[]]>([
    ["何も変えなければ、変えていない", {}, {}, []],
    ["変えた欄だけを返す", { distanceKm: 30, assumedSpeedKmh: 25 }, {}, ["distanceKm", "assumedSpeedKmh"]],
    ["目的地を置き直したら、変えた", { destination: B }, { destination: A }, ["destination"]],
    ["経由地の順番が違えば、変えた", { waypoints: [B, A] }, { waypoints: [A, B] }, ["waypoints"]],
    [
      "避け方・倍率の項目の並びが違うだけなら、変えていない",
      {
        roadAvoidance: { "layer.row_b": "pass", "layer.row_a": "avoid" },
        costPreference: { ...STANDARD_COST_PREFERENCE, multipliers: { vibration: 2, ascent: 0.5 } },
      },
      {
        roadAvoidance: { "layer.row_a": "avoid", "layer.row_b": "pass" },
        costPreference: { ...STANDARD_COST_PREFERENCE, multipliers: { ascent: 0.5, vibration: 2 } },
      },
      [],
    ],
  ])("%s", (_, after, before, expected) => {
    expect(changed(after, before)).toEqual(expected);
  });

  it("出発時刻は、利用者が選んだときだけ比べる", () => {
    const later = new Date(START.getTime() + 5 * 60 * 1000);
    expect(changed({ startTime: later })).toEqual([]);
    expect(changed({ startTime: later, startTimePinned: true }, { startTimePinned: true })).toEqual(["startTime"]);
  });
});

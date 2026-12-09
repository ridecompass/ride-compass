// @vitest-environment node
/**
 * `features/route/generationRequest.ts`——生成の入力から、backendへ送る値と、前に作ったときから変えた所を作る。
 * - `buildGenerateRequest`: 決まった項目（つまみと倍率を含む）は常に送り、目標距離・経由地・目的地は値があるときだけ送る
 * - `conditionChanges`: 送る値のうち、利用者が選んでいない出発時刻を除いて変わった所を、利用者へ見せる言葉で返す。
 *   倍率・除外の項目の並びは比べない
 *
 * ここで見ないもの:
 * - 画面の状態から入力を組み立てること・変えた所を板に出すこと → `useRouteGeneration.test.ts`・`page.mobile.test.tsx`
 * - 乗り換えの評価に生成の入力を使い回すこと → `useSpliceSession.preview.test.ts`
 */
import { describe, expect, it } from "vitest";

import { buildGenerateRequest, conditionChanges, type GenerationInput } from "./generationRequest";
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
});

describe("conditionChanges", () => {
  const changes = (overrides: Partial<GenerationInput>, before: Partial<GenerationInput> = {}) =>
    conditionChanges({ ...LOOP, ...before }, { ...LOOP, ...overrides });
  const A = { latitude: 35.7, longitude: 139.8 };
  const B = { latitude: 35.71, longitude: 139.81 };

  it.each<[string, Partial<GenerationInput>, Partial<GenerationInput>, string[]]>([
    ["何も変えなければ、空", {}, {}, []],
    ["距離は、前と後の値", { distanceKm: 30 }, {}, ["40km → 30km"]],
    ["距離を決めるのをやめたら、指定なし", { distanceKm: null }, {}, ["40km → 指定なし"]],
    ["候補の数は、前と後の件数", { maxRoutes: 5 }, {}, ["候補 3件 → 5件"]],
    ["周回から目的地へ変えたら、形の名前", { destination: A }, {}, ["周回 → 目的地"]],
    ["目的地を置き直しただけなら、目的地", { destination: B }, { destination: A }, ["目的地"]],
    ["経由地の順番が違えば、経由地", { waypoints: [B, A] }, { waypoints: [A, B] }, ["経由地"]],
    [
      "避け方と倍率を両方変えても、詳しい条件は1つ",
      {
        roadAvoidance: { "layer.row_a": "exclude", "layer.row_b": "pass" },
        costPreference: { ...STANDARD_COST_PREFERENCE, multipliers: { ascent: 2 } },
      },
      {},
      ["詳しい条件"],
    ],
    [
      "避け方・倍率の項目の並びが違うだけなら、変えていない",
      {
        roadAvoidance: { "layer.row_b": "pass", "layer.row_a": "avoid" },
        costPreference: { ...STANDARD_COST_PREFERENCE, multipliers: { vibration: 2, ascent: 0.5 } },
      },
      { costPreference: { ...STANDARD_COST_PREFERENCE, multipliers: { ascent: 0.5, vibration: 2 } } },
      [],
    ],
  ])("%s", (_, after, before, expected) => {
    expect(changes(after, before)).toEqual(expected);
  });

  it("出発時刻は、利用者が選んだときだけ比べる", () => {
    const later = new Date(START.getTime() + 5 * 60 * 1000);
    expect(changes({ startTime: later })).toEqual([]);
    expect(changes({ startTime: later, startTimePinned: true }, { startTimePinned: true })).toEqual(["出発の時刻"]);
  });
});

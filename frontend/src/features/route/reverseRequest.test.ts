// @vitest-environment node
/**
 * `features/route/reverseRequest.ts`——周回を逆の向きに回る1本を頼む要求。
 *
 * ここで見ないもの: 返ったルートを候補に並べること・足した経由地を外すこと → `useRouteEdit.test.ts`。
 */
import { expect, it } from "vitest";

import { STANDARD_COST_PREFERENCE } from "@/lib/costPreference";
import { makeRouteCandidate, routeThrough, type Places } from "@/testing/routeFixtures";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";

import { reverseRequest } from "./reverseRequest";

// 1辺1kmの10区間で始まりへ戻る周回。
const NAMES = [..."ABCDEFGHIJA"];
const PLACES: Places = Object.fromEntries([..."ABCDEFGHIJ"].map((name, i) => [name, [139 + i * 0.01, 35]]));
const at = (name: string) => ({ longitude: PLACES[name][0], latitude: PLACES[name][1] });
const loop = (waypoint_distances_km: number[]) =>
  makeRouteCandidate({ ...routeThrough(PLACES, NAMES, Array(10).fill(1)), waypoint_distances_km });

const BASIS = {
  origin: at("A"),
  distanceKm: 10,
  maxRoutes: 8,
  assumedSpeedKmh: 20,
  startTime: new Date("2026-10-01T00:00:00Z"),
  roadAvoidance: {},
  costPreference: STANDARD_COST_PREFERENCE,
  waypoints: [at("D")],
  destination: null,
  rideBands: [],
  startTimePinned: false,
};

it("元の道の全体を逆の向きの走りたい所にし、元からある経由地と、等間隔に足した点を、逆に回って通る順に送る", () => {
  const route = loop([3]);
  const { request, placed } = reverseRequest(BASIS, route);

  expect(request).toMatchObject({ ...at("A"), max_routes: 1, waypoints: ["I", "G", "E", "D", "C"].map(at) });
  expect(placed).toEqual([false, false, false, true, false]);
  expect(request).not.toHaveProperty("distance_km");
  const [band] = request.map_marks!;
  expect(band.path).toEqual(
    route.geometry.coordinates.map(([longitude, latitude]) => ({ longitude, latitude })).reverse(),
  );
});

it("経由地が多いルートでは、送れる数に収まる分だけ点を足す", () => {
  const own = Array.from({ length: routeGenerateConfig.max_waypoints - 1 }, (_, i) => i + 1);
  const { request, placed } = reverseRequest(BASIS, loop(own));
  expect(request.waypoints).toHaveLength(routeGenerateConfig.max_waypoints);
  expect(placed.filter((kept) => kept)).toHaveLength(own.length);
});

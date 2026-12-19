import { afterEach, describe, expect, it } from "vitest";

import { makeRouteCandidate } from "@/testing/routeFixtures";

import { RIDE_SESSION_TTL_MS, readRideSession, saveRideProgress, saveRideRoute } from "./rideSession";

const SAVED_AT = Date.UTC(2026, 9, 13, 6, 0);
const SESSION = { route: makeRouteCandidate({ id: "r1" }), km: 3.5, resting: true };

afterEach(() => {
  window.localStorage.clear();
});

describe("rideSession: 走行中のルートの一時保存", () => {
  it("期限の内に読むと保存したルートと距離と休んでいたかが返り、期限を過ぎると使わない", () => {
    saveRideRoute(SESSION.route);
    saveRideProgress(SESSION, SAVED_AT);

    expect(readRideSession(SAVED_AT + RIDE_SESSION_TTL_MS)).toEqual(SESSION);
    expect(readRideSession(SAVED_AT + RIDE_SESSION_TTL_MS + 1)).toBeNull();
  });

  it("形の版を持たない前の版の保存（今の候補にある欄が欠けたもの）は、期限の内でも補わずに読まない", () => {
    const route = JSON.parse(JSON.stringify(SESSION.route)) as Record<string, unknown> & {
      penalty: Record<string, unknown>;
    };
    delete route.ride_band_km;
    delete route.penalty.burden_seconds;
    window.localStorage.setItem("ridecompass:riding-session", JSON.stringify(route));
    saveRideProgress(SESSION, SAVED_AT);

    expect(readRideSession(SAVED_AT)).toBeNull();
  });
});

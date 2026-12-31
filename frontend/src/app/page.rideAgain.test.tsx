/**
 * `app/page.tsx`——走行ログの「地図で開く」から来たとき、そのルートを同じ道のまま評価し直した候補1本を、何も押さずに出すこと。
 * 出したルートの端と形が条件に入るので、条件を変えたことにはならない。
 *
 * ここで見ないもの: 走行ログのボタン → `app/ride-log/page.test.tsx`、同じ道のまま評価すること・道が無いときの理由 → backend の
 * `tests/test_routes_generate.py`。
 *
 * 差し替えたもの: backend の応答（網の層）、位置情報の取得、地図の描画（`maplibre-gl`）。
 */
import { screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { saveRideProgress, saveRideRoute } from "@/features/ride/rideSession";
import { translate } from "@/i18n/config";
import type { RideDetail } from "@/services/accountApi";
import { onBackend } from "@/testing/backendServer";
import {
  chooseShape,
  DESTINATION,
  ELSEWHERE,
  FIRST,
  LOOP_CONDITIONS,
  RIDDEN,
  candidateCards,
  renderHome,
  serveHome,
} from "@/testing/homePage";

vi.mock("maplibre-gl", () => import("@/testing/maplibre"));

let jobs: ReturnType<typeof serveHome>;

beforeEach(() => {
  jobs = serveHome();
});

const ROADS = ["way-1-seg0-fwd", "way-2-seg0-fwd"];

function openRide(answer: () => Response) {
  onBackend("GET", "/api/me/rides/:id", answer);
  window.history.replaceState(null, "", "/?ride=ride-1");
  return renderHome();
}

const ridden = (destination: NonNullable<RideDetail["route"]>["destination"]) => () =>
  Response.json({
    id: "ride-1",
    started_at: "2026-11-20T23:30:00Z",
    distance_m: 1000,
    duration_s: 600,
    track: { type: "MultiLineString", coordinates: [] },
    route: { edge_ids: ROADS, origin: ELSEWHERE, destination },
  } satisfies RideDetail);

describe("走行ログのルートを地図で開く", () => {
  it.each([
    { name: "目的地へ向かったルート", destination: DESTINATION, before: "loop" as const },
    { name: "出発地へ戻ったルート", destination: null, before: "destination" as const },
  ])("$name を、同じ道のまま候補1本で出す。読み直しても、もう一度は出さない", async ({ destination, before }) => {
    const { user, unmount } = renderHome();
    await chooseShape(user, before);
    unmount();
    jobs.respond([FIRST], LOOP_CONDITIONS);
    openRide(ridden(destination));

    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    const body = jobs.submitted[0].body as Record<string, unknown>;
    expect(body).toMatchObject({
      ...ELSEWHERE,
      edit: { edge_ids: ROADS, base_edge_ids: ROADS, change: { kind: "keep" } },
    });
    expect(body.destination ?? null).toEqual(destination);
    // 1本だけで比べる相手が無いので、目標距離で並べさせない。
    expect(body).not.toHaveProperty("distance_km");
    expect(screen.getByRole("button", { name: translate("route.generate.name") })).toBeInTheDocument();
    expect(window.location.search).toBe("");
  });

  it("案内している走りがあれば、案内しているルートを替えない", async () => {
    saveRideRoute(RIDDEN);
    saveRideProgress({ route: RIDDEN, km: null, resting: false }, Date.now());
    openRide(ridden(null));

    await screen.findByRole("group", { name: translate("ride.bar.label") });
    await waitFor(() => expect(window.location.search).toBe(""));
    expect(jobs.submitted).toHaveLength(0);
  });

  it("走行ログを読めなければ、生成を頼まずに読めなかったことを出す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    openRide(() => new Response(null, { status: 500 }));

    expect(await screen.findByText(translate("account.api.rides"), { exact: false })).toBeInTheDocument();
    expect(jobs.submitted).toHaveLength(0);
  });
});

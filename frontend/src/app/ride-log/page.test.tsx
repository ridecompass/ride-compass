/**
 * `app/ride-log/page.tsx`——走行ログのページ。ログインした人に自分の走りの一覧（日付・距離・かかった時間）を出し、1件を押すと走った線を
 * 地図に出し、1件ずつ消せること。ログアウトと同意の取り消し（同意をやめる）操作を持ち、ログインしていなければ Google でログインしてもらうこと。
 *
 * 差し替えたもの: backend の応答（網の層）、地図の描画（`maplibre-gl`）、Google のログインのスクリプト（`window.google`）。
 */
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { RideDetail, RideSummary } from "@/services/accountApi";
import { accountStatus } from "@/testing/accountStatus";
import { onBackend } from "@/testing/backendServer";
import { installGoogleSignIn } from "@/testing/googleSignIn";
import { mapOnScreen } from "@/testing/maplibre";

import RideLogPage from "./page";
import { translate } from "@/i18n/config";

vi.mock("maplibre-gl", () => import("@/testing/maplibre"));

afterEach(() => {
  delete window.google;
});

const MORNING: RideSummary = {
  id: "ride-morning",
  started_at: "2026-11-20T23:30:00Z",
  distance_m: 42_350,
  duration_s: 6_120,
};
const EVENING: RideSummary = {
  id: "ride-evening",
  started_at: "2026-11-18T08:05:00Z",
  distance_m: 820,
  duration_s: 900,
};
// 休んだ所で分かれた2本の線。
const MORNING_TRACK = [
  [
    [139.7, 35.68],
    [139.72, 35.69],
  ],
  [
    [139.73, 35.7],
    [139.75, 35.66],
  ],
];

function serveRides(rides: RideSummary[]) {
  onBackend("GET", "/api/me/rides", () => Response.json(rides));
}

/** 走りの詳しい中身を返し、消す要求は`settle`を呼ぶまで返さない。 */
function holdDelete() {
  onBackend("GET", "/api/me/rides/:id", () =>
    Response.json({ ...MORNING, track: { type: "MultiLineString", coordinates: [] } }),
  );
  let settle: (status: number) => void = () => {};
  const deleted = onBackend(
    "DELETE",
    "/api/me/rides/:id",
    () => new Promise<Response>((resolve) => (settle = (status) => resolve(new Response(null, { status })))),
  );
  return { deleted, settle: (status: number) => act(() => settle(status)) };
}

function renderPage() {
  const user = userEvent.setup();
  render(<RideLogPage />);
  return user;
}

const rideButtons = () =>
  within(screen.getByRole("list", { name: translate("ride.log.list") }))
    .getAllByRole("button")
    .map((button) => button.textContent);

describe("走行ログ", () => {
  it("自分の走りを新しい順に日付・距離・かかった時間で並べ、1件を押すと走った線を地図に出して線へ寄せ、確かめてから消すとその走りを一覧から除く", async () => {
    let rides = [MORNING, EVENING];
    onBackend("GET", "/api/me/rides", () => Response.json(rides));
    const detail: RideDetail = {
      ...MORNING,
      track: { type: "MultiLineString", coordinates: MORNING_TRACK },
      route: null,
    };
    onBackend("GET", "/api/me/rides/:id", () => Response.json(detail));
    const deleted = onBackend("DELETE", "/api/me/rides/:id", () => {
      rides = [EVENING];
      return new Response(null, { status: 204 });
    });
    const user = renderPage();

    await waitFor(() => expect(rideButtons()).toEqual(["2026/11/21 08:3042.4km102分", "2026/11/18 17:05820m15分"]));
    await user.click(screen.getByRole("button", { name: /2026\/11\/21/ }));
    await screen.findByRole("region", { name: translate("map.rideTrack") });
    act(() => {
      mapOnScreen().loadStyle([]);
      mapOnScreen().emit("load");
    });
    expect(
      mapOnScreen()
        .sourceFeatures("ride-track")
        .map((feature) => feature.geometry),
    ).toEqual(MORNING_TRACK.map((coordinates) => ({ type: "LineString", coordinates })));
    expect(
      mapOnScreen()
        .fits()
        .map(({ bounds }) => bounds),
    ).toEqual([
      [
        [139.7, 35.66],
        [139.75, 35.7],
      ],
    ]);

    await user.click(screen.getByRole("button", { name: translate("ride.log.delete") }));
    await user.click(screen.getByRole("button", { name: translate("common.cancel") }));
    expect(deleted).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: translate("ride.log.delete") }));
    await user.click(screen.getByRole("button", { name: translate("ride.log.deleteConfirm") }));

    await waitFor(() => expect(rideButtons()).toEqual(["2026/11/18 17:05820m15分"]));
    expect(screen.getByRole("button", { name: /2026\/11\/18/ })).toHaveFocus();
    expect(deleted.map(({ path }) => path)).toEqual(["/api/me/rides/ride-morning"]);
    expect(screen.queryByRole("region", { name: translate("map.rideTrack") })).not.toBeInTheDocument();
  });

  it("走ったルートが残っている1件にだけ、そのルートを地図の画面で開く「地図で開く」を出す", async () => {
    serveRides([MORNING, EVENING]);
    const route = { edge_ids: ["way-1-seg0-fwd"], origin: { latitude: 35.68, longitude: 139.7 }, destination: null };
    onBackend("GET", "/api/me/rides/:id", ({ path }) => {
      const ride = path.endsWith(MORNING.id) ? { ...MORNING, route } : { ...EVENING, route: null };
      return Response.json({ ...ride, track: { type: "MultiLineString", coordinates: [] } } satisfies RideDetail);
    });
    const user = renderPage();
    const openLink = () => screen.queryByRole("link", { name: translate("ride.log.showOnMap") });

    await user.click(await screen.findByRole("button", { name: /2026\/11\/21/ }));
    await screen.findByText(translate("ride.log.noTrack"));
    expect(openLink()).toHaveAttribute("href", "/?ride=ride-morning");

    await user.click(screen.getByRole("button", { name: /2026\/11\/18/ }));
    await screen.findByText(translate("ride.log.noTrack"));
    expect(openLink()).not.toBeInTheDocument();
  });

  it("確かめて消している間は、焦点を走りの行に置き、ほかの走りを開いてから戻っても消す操作を始められず、消せなければ走りを畳んでも誤りを出して走りを一覧に残す", async () => {
    serveRides([MORNING, EVENING]);
    const { deleted, settle } = holdDelete();
    const user = renderPage();
    const morning = () => screen.getByRole("button", { name: /2026\/11\/21/ });

    await user.click(await screen.findByRole("button", { name: /2026\/11\/21/ }));
    await user.click(await screen.findByRole("button", { name: translate("ride.log.delete") }));
    await user.click(screen.getByRole("button", { name: translate("ride.log.deleteConfirm") }));
    await waitFor(() => expect(morning()).toHaveFocus());
    await user.click(screen.getByRole("button", { name: /2026\/11\/18/ }));
    await user.click(morning());
    expect(await screen.findByRole("button", { name: translate("ride.log.delete") })).toBeDisabled();
    await user.click(morning());

    settle(500);
    await screen.findByRole("alert");
    expect(morning()).toHaveAttribute("aria-expanded", "false");
    await user.click(morning());
    expect(screen.getByRole("button", { name: translate("ride.log.delete") })).toBeEnabled();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(deleted).toHaveLength(1);
  });

  it("最後の1件を消すと、焦点を空の一覧の入口へ移す", async () => {
    let rides = [MORNING];
    onBackend("GET", "/api/me/rides", () => Response.json(rides));
    const { settle } = holdDelete();
    const user = renderPage();

    await user.click(await screen.findByRole("button", { name: /2026\/11\/21/ }));
    await user.click(await screen.findByRole("button", { name: translate("ride.log.delete") }));
    await user.click(screen.getByRole("button", { name: translate("ride.log.deleteConfirm") }));
    rides = [];
    settle(204);

    await waitFor(() => expect(screen.getByRole("link", { name: translate("ride.mode.label") })).toHaveFocus());
  });

  it("消している間にほかの走りを開くと、消し終えてもその走りは開いたまま", async () => {
    let rides = [MORNING, EVENING];
    onBackend("GET", "/api/me/rides", () => Response.json(rides));
    const { settle } = holdDelete();
    const user = renderPage();

    await user.click(await screen.findByRole("button", { name: /2026\/11\/21/ }));
    await user.click(await screen.findByRole("button", { name: translate("ride.log.delete") }));
    await user.click(screen.getByRole("button", { name: translate("ride.log.deleteConfirm") }));
    await user.click(screen.getByRole("button", { name: /2026\/11\/18/ }));

    rides = [EVENING];
    settle(204);
    await waitFor(() => expect(screen.queryByRole("button", { name: /2026\/11\/21/ })).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: /2026\/11\/18/ })).toHaveAttribute("aria-expanded", "true");
  });

  it("「同意の取り消し」で同意をやめ、走りの一覧は残したまま、記録をやめていることを出す", async () => {
    let status = accountStatus();
    onBackend("GET", "/api/me", () => Response.json(status));
    serveRides([MORNING]);
    const withdrawn = onBackend("DELETE", "/api/me/consent", () => {
      status = accountStatus({ consented: false });
      return new Response(null, { status: 204 });
    });
    const user = renderPage();

    await user.click(await screen.findByRole("button", { name: translate("ride.log.withdraw") }));
    expect(withdrawn).toHaveLength(1);
    expect(rideButtons()).toHaveLength(1);
  });

  it("「ログアウト」でログアウトし、ログインのボタンに戻る。Google でログインし直すと、その人の走りを出す", async () => {
    let status = accountStatus();
    onBackend("GET", "/api/me", () => Response.json(status));
    serveRides([MORNING]);
    const loggedOut = onBackend("POST", "/api/me/logout", () => {
      status = accountStatus({ signed_in: false, consented: false });
      return new Response(null, { status: 204 });
    });
    const login = onBackend("POST", "/api/me/google-login", () => Response.json(accountStatus()));
    const signIn = installGoogleSignIn();
    const user = renderPage();

    await user.click(await screen.findByRole("button", { name: translate("ride.log.signOut") }));
    await user.click(await screen.findByRole("button", { name: "Google のボタン" }));

    expect(loggedOut).toHaveLength(1);
    expect(signIn.clientId).toBe(accountStatus().google_client_id);
    await waitFor(() => expect(rideButtons()).toHaveLength(1));
    expect(login.map(({ body }) => body)).toEqual([{ credential: "id-token" }]);
  });
});

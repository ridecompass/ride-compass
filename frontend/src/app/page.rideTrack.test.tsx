/**
 * `app/page.tsx`——トップページの走行モードのうち、走りの記録。走行モードの間の位置・候補と生成の条件・見せた予報・休むが1つの走りとして
 * 溜まり、案内を終了と何も聞かず・知らせずに送られ、送れなければ端末に残して次に一緒に送ること。地図の画面はログインして同意した人にだけ開くので、
 * ログインして同意した人として開く（最初の画面は`app/page.account.test.tsx`が見る）。
 *
 * ここで見ないもの: 読み込み直したときに走りの記録が同じ走りを続けること——記録中の走りはモジュールが持ち、テストの中で描き直してもモジュールは
 * 読み直されないので、ここでは作れない。続け方は`lib/rideTrack.test.ts`がモジュールを読み直して見る。
 *
 * 差し替えたもの: backend の応答（網の層）、位置情報の取得、地図の描画（`maplibre-gl`）。子の部品は本物を描く。
 */
import { screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stopRideTrack } from "@/lib/rideTrack";
import { pendingRideUploads, type RideUploadBody } from "@/lib/rideTrackStore";
import { gunzippedJson, heldReplies, inTurn, onSameOrigin, onUrl } from "@/testing/backendServer";
import { installGeolocation } from "@/testing/geolocation";
import {
  HERE,
  LOOP_CONDITIONS,
  RIDDEN,
  RIDDEN_MIDDLE,
  candidateCards,
  generate,
  renderHome,
  serveHome,
} from "@/testing/homePage";
import { translate } from "@/i18n/config";

vi.mock("maplibre-gl", () => import("@/testing/maplibre"));

let jobs: ReturnType<typeof serveHome>;

beforeEach(() => {
  jobs = serveHome();
});

afterEach(() => {
  stopRideTrack(Date.now());
  localStorage.clear();
  vi.restoreAllMocks();
});

/** 端末の保存の口の属性を読む。関数は本物の保存に結んで返す。 */
function bindMethod(target: Storage, name: string | symbol): unknown {
  const value: unknown = Reflect.get(target, name);
  return typeof value === "function" ? value.bind(target) : value;
}

describe("走りの記録", () => {
  it("走行モードの間の位置・候補と生成の条件・見せた予報・休むを1つの走りとして溜め、案内を終了と何も聞かずにその走りを送る。送れなければ知らせずに端末に残して次に案内を終えたときに一緒に送り、送れたら端末から消す", async () => {
    onSameOrigin("GET", "/api/version", () => Response.json({ commit: "abc1234", started_at: "2026-11-16T00:00:00Z" }));
    const sent = onUrl(
      "*/api/rides",
      inTurn(
        new Response(null, { status: 503 }),
        new Response(null, { status: 204 }),
        new Response(null, { status: 204 }),
      ),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const geolocation = installGeolocation(HERE);
    const first = renderHome();
    jobs.respond([RIDDEN], LOOP_CONDITIONS);
    await generate(first.user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    const rideButton = () => screen.getByRole("button", { name: translate("ride.mode.label") });

    await first.user.click(rideButton());
    geolocation.deliver({ ...RIDDEN_MIDDLE, altitude: 12.4, speed: 4, heading: 90, timestamp: Date.now() + 1_000 });
    const { user } = first;
    await user.click(rideButton());
    await user.click(screen.getByRole("button", { name: translate("ride.mode.rest") }));
    await user.click(screen.getByRole("button", { name: translate("ride.resume") }));
    await user.click(rideButton());
    await user.click(screen.getByRole("button", { name: translate("ride.mode.end") }));

    await waitFor(() => expect(sent).toHaveLength(1));
    const ride = (await gunzippedJson(sent[0])) as RideUploadBody;
    expect(ride.points.map(([, lat, lon, ele, , speed, course]) => [lat, lon, ele, speed, course])).toEqual([
      [Math.round(RIDDEN_MIDDLE.latitude * 1e6), Math.round(RIDDEN_MIDDLE.longitude * 1e6), 124, 400, 90],
    ]);
    expect(ride.events.map(([, kind]) => kind)).toEqual(
      expect.arrayContaining(["start", "route", "rest", "resume", "end"]),
    );
    expect(Object.values(ride.routes)).toEqual([RIDDEN]);
    expect(Object.keys(ride.conditions)).toEqual(Object.keys(ride.routes));
    expect((ride.forecasts as { kind: string }[]).map(({ kind }) => kind)).toContain("gridPointHours");
    expect(ride.app_version).toBe("abc1234");
    expect(pendingRideUploads().length).toBe(1);

    await user.click(rideButton());
    await user.click(rideButton());
    await user.click(screen.getByRole("button", { name: translate("ride.mode.end") }));
    await waitFor(() => expect(pendingRideUploads().length).toBe(0));
    expect(await gunzippedJson(sent[1])).toEqual(ride);
  });
  it("案内を終えて走りを送っている間も送り終えても、初回の案内は出たまま", async () => {
    onSameOrigin("GET", "/api/version", () => Response.json({ commit: "abc1234", started_at: "2026-11-16T00:00:00Z" }));
    const upload = heldReplies();
    onUrl("*/api/rides", upload.reply);
    installGeolocation(HERE);
    const { user } = renderHome();
    jobs.respond([RIDDEN], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    const intro = () => screen.queryByRole("region", { name: translate("common.appName") });
    const rideButton = () => screen.getByRole("button", { name: translate("ride.mode.label") });
    expect(intro()).toBeInTheDocument();

    await user.click(rideButton());
    expect(intro()).toBeInTheDocument();

    await user.click(rideButton());
    await user.click(screen.getByRole("button", { name: translate("ride.mode.end") }));
    await waitFor(() => expect(upload.arrived()).toBe(1));
    expect(intro()).toBeInTheDocument();

    await upload.answer(0, new Response(null, { status: 204 }));
    await waitFor(() => expect(pendingRideUploads().length).toBe(0));
    expect(intro()).toBeInTheDocument();
  });

  it("走行の計測を端末に書けなくても、走りは案内の終わりまで記録して送る", async () => {
    onSameOrigin("GET", "/api/version", () => Response.json({ commit: "abc1234", started_at: "2026-11-16T00:00:00Z" }));
    const sent = onUrl("*/api/rides", () => new Response(null, { status: 204 }));
    const storage = window.localStorage;
    vi.spyOn(window, "localStorage", "get").mockReturnValue(
      new Proxy(storage, {
        get: (target, name) =>
          name === "setItem"
            ? (key: string, value: string) => {
                if (key === "ridecompass:ride-metrics") throw new DOMException("容量の上限", "QuotaExceededError");
                target.setItem(key, value);
              }
            : bindMethod(target, name),
      }),
    );
    const geolocation = installGeolocation(HERE);
    const { user } = renderHome();
    jobs.respond([RIDDEN], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    const rideButton = () => screen.getByRole("button", { name: translate("ride.mode.label") });

    await user.click(rideButton());
    geolocation.deliver({ ...RIDDEN_MIDDLE, timestamp: Date.now() + 1_000 });
    await user.click(rideButton());
    await user.click(screen.getByRole("button", { name: translate("ride.mode.end") }));

    await waitFor(() => expect(sent).toHaveLength(1));
    const ride = (await gunzippedJson(sent[0])) as RideUploadBody;
    expect(ride.points).toHaveLength(1);
    expect(ride.events.map(([, kind]) => kind)).toEqual(expect.arrayContaining(["start", "end"]));
  });
});

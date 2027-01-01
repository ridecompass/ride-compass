/**
 * `app/page.tsx`——トップページの走行モードのうち、走っている間の操作。
 *
 * 見ること: スマホで走行中は地図の下の板を下げること・休んでいる間は位置を受けずにルートと進み具合を残し、「再開」で続けること・地図を指で動かした間だけ
 * 「現在地へ戻る」を出すこと、「走行開始」でその候補で走り始めて板を下げ、地図の線をその1本だけにし、止めると走る前の板とほかの候補の線へ戻ること。
 * 走行中に区間を押すと小窓を出しても追い続け、小窓から寄せると追うのを休み、選びを外すと追い直すこと。
 *
 * ここで見ないもの: 走っている間に見えるもの（帯・プロファイル・進み具合）は`app/page.ride.test.tsx`、次に曲がる所の案内は
 * `app/page.rideGuidance.test.tsx`、走りの記録は`app/page.rideTrack.test.tsx`、ロックは`app/page.rideLock.test.tsx`が見る。
 *
 * 差し替えたもの: backend の応答（網の層）、位置情報の取得、地図の描画（`maplibre-gl`）。子の部品は本物を描く。
 */
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stopRideTrack } from "@/lib/rideTrack";
import { installGeolocation } from "@/testing/geolocation";
import {
  ELSEWHERE,
  FAR_VIEW,
  FIRST,
  HERE,
  LOOP_CONDITIONS,
  RIDDEN,
  RIDDEN_MIDDLE,
  SECOND,
  candidateCards,
  clickMap,
  clickSegment,
  generate,
  linesOn,
  renderHome,
  serveHome,
  useMobileLayout,
} from "@/testing/homePage";
import { mapOnScreen } from "@/testing/maplibre";
import { translate } from "@/i18n/config";

vi.mock("maplibre-gl", () => import("@/testing/maplibre"));

/** 地図の下の板の顔（条件・候補）のどちらか。 */
const ROUTE_SHEET = new RegExp(`^(${translate("route.settingsTabs.label")}|${translate("route.outcome.list")})$`);

let jobs: ReturnType<typeof serveHome>;

beforeEach(() => {
  jobs = serveHome();
});

afterEach(() => {
  stopRideTrack(Date.now());
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("走行モードの操作", () => {
  it("走行モードのボタンで休むと、位置を受けるのをやめてルートと進み具合を残し、読み込み直しても休んだまま戻り、地図の下の「再開」で休む前の進み具合から続ける。地図を指で動かすと「現在地へ戻る」を出し、ボタンで案内を終了と止める", async () => {
    const geolocation = installGeolocation(HERE);
    const first = renderHome();
    jobs.respond([RIDDEN], LOOP_CONDITIONS);
    await generate(first.user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    const backToHere = () => screen.queryByRole("button", { name: translate("ride.followAgain") });
    const moveMapByHand = () =>
      act(() => mapOnScreen().emit("movestart", { originalEvent: new MouseEvent("mousedown") }));
    const rideButton = () => screen.getByRole("button", { name: translate("ride.mode.label") });
    expect(rideButton()).toHaveAttribute("aria-pressed", "false");
    await first.user.click(rideButton());
    expect(rideButton()).toHaveAttribute("aria-pressed", "true");
    geolocation.deliver({ ...RIDDEN_MIDDLE, accuracy: 20 });
    expect(screen.getByRole("group", { name: translate("ride.bar.label") })).toHaveTextContent(
      `${translate("ride.bar.remaining")}0.5km`,
    );
    expect(backToHere()).toBeNull();

    // ボタンを押すと選ぶ所を出し、休むを選ぶと位置を受けるのをやめ、走行モードのまま（ルートと進み具合を残して）休む。
    // 休む長さは分からないので、到着予想は出さない。
    await first.user.click(rideButton());
    await first.user.click(screen.getByRole("button", { name: translate("ride.mode.rest") }));
    expect(rideButton()).toHaveAttribute("data-ride", "resting");
    expect(geolocation.watching()).toBe(0);
    expect(screen.getByRole("group", { name: translate("ride.bar.label") })).toHaveTextContent(
      `${translate("ride.bar.remaining")}0.5km`,
    );
    expect(screen.getByRole("group", { name: translate("ride.bar.label") })).toHaveTextContent(
      `${translate("ride.bar.arrival")}—`,
    );
    first.unmount();

    // 読み込み直しても、休んだまま戻る。
    const { user } = renderHome();
    const rideBar = await screen.findByRole("group", { name: translate("ride.bar.label") });
    expect(rideButton()).toHaveAttribute("data-ride", "resting");
    expect(geolocation.watching()).toBe(0);
    expect(rideBar).toHaveTextContent(`${translate("ride.bar.remaining")}0.5km`);

    // 再開と位置を受け直し、休む前の進み具合から続ける。
    await user.click(screen.getByRole("button", { name: translate("ride.resume") }));
    expect(geolocation.watching()).toBe(1);
    geolocation.deliver({ latitude: 35.7, longitude: 139.708, accuracy: 20 });
    expect(rideButton()).toHaveAttribute("data-ride", "following");
    expect(rideBar).toHaveTextContent(`${translate("ride.bar.remaining")}0.2km`);
    expect(screen.queryByRole("button", { name: translate("ride.resume") })).toBeNull();

    moveMapByHand();
    await user.click(backToHere()!);
    expect(backToHere()).toBeNull();
    expect(rideButton()).toHaveAttribute("data-ride", "following");

    await user.click(rideButton());
    await user.click(screen.getByRole("button", { name: translate("ride.mode.end") }));
    expect(screen.queryByRole("group", { name: translate("ride.bar.label") })).toBeNull();
    expect(geolocation.watching()).toBe(0);
    expect(rideButton()).toHaveAttribute("aria-pressed", "false");
  });

  it("走行中に区間を押すと、小窓を出しても追い続け、小窓からその区間へ寄せると追うのを休み、選びを外すと追い直す", async () => {
    const geolocation = installGeolocation(HERE);
    const { user } = renderHome();
    jobs.respond([RIDDEN], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    const rideButton = () => screen.getByRole("button", { name: translate("ride.mode.label") });
    await user.click(rideButton());
    geolocation.deliver({ ...RIDDEN_MIDDLE, accuracy: 20 });

    const [drawnSegment] = mapOnScreen().sourceFeatures("route-segments");
    act(() => mapOnScreen().moveTo(FAR_VIEW, 14));
    const fitsBefore = mapOnScreen().fits().length;
    clickSegment(drawnSegment, HERE);
    const popup = screen.getByRole("group", { name: translate("route.segment.header") });
    expect(rideButton()).toHaveAttribute("data-ride", "following");
    expect(mapOnScreen().fits()).toHaveLength(fitsBefore);

    await user.click(screen.getByRole("button", { name: translate("map.popup.focus") }));
    expect(popup).toBeInTheDocument();
    expect(rideButton()).toHaveAttribute("data-ride", "paused");

    // 何も無い所を押して選びを外すと、追い直す。
    clickMap(ELSEWHERE);
    expect(rideButton()).toHaveAttribute("data-ride", "following");
  });

  it("「走行開始」を押すと、その候補を選んで走行モードを始め、スマホは板を下げ、地図の線をその1本だけにする。止めると走る前の板とほかの候補の線へ戻る", async () => {
    useMobileLayout();
    const { user } = renderHome();
    jobs.respond([FIRST, SECOND], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(2));
    await user.click(candidateCards()[1]);

    await user.click(screen.getByRole("button", { name: translate("route.candidate.ride") }));
    expect(screen.getByRole("group", { name: translate("ride.bar.label") })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: ROUTE_SHEET })).toBeNull();
    expect(linesOn("route-selected")).toEqual([SECOND.geometry.coordinates]);
    expect(mapOnScreen().sourceFeatures("route-candidates")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: translate("ride.mode.label") }));
    await user.click(screen.getByRole("button", { name: translate("ride.mode.end") }));
    expect(screen.getByRole("region", { name: translate("route.outcome.list") })).toBeInTheDocument();
    expect(mapOnScreen().sourceFeatures("route-candidates")).toHaveLength(2);
  });
});

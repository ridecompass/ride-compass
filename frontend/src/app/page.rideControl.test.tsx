/**
 * `app/page.tsx`——トップページの走行モードのうち、走っている間の操作。
 *
 * 見ること: スマホで走行中は地図の下の板を下げること・休んでいる間は位置を受けずにルートと進み具合を残し、「再開」で続けること・地図を指で動かした間だけ
 * 「現在地へ戻る」を出すこと、走行中に帯の「ルート」で開いたパネルは「ルートの候補」が効き、そのパネルで選び直す・作り直すと走行モードが新しい候補を追い（地図をその候補へ収め直さない）、
 * パネルを出していない間は地図で何も変えも開きもしないこと、「走行開始」でその候補で走り始めて板を下げ、
 * 止めると走る前の板へ戻ること（帯の「ルート」で板を出したあとも、走り始めたときの顔と段へ戻る）。パネルの中で区間を選んでも追い続けて地図を動かさず、「区間を地図に表示」で追うのを休んでその区間へ寄せ、選びを外すと追い直すこと。
 *
 * ここで見ないもの: 走っている間に見えるもの（帯・プロファイル・進み具合）は`app/page.ride.test.tsx`、次に曲がる所の案内は
 * `app/page.rideGuidance.test.tsx`、走りの記録は`app/page.rideTrack.test.tsx`、ロックは`app/page.rideLock.test.tsx`が見る。
 *
 * 差し替えたもの: backend の応答（網の層）、位置情報の取得、地図の描画（`maplibre-gl`）。子の部品は本物を描く。
 */
import { act, screen, waitFor, within } from "@testing-library/react";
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
  marksAt,
  pointRowName,
  renderHome,
  route,
  serveHome,
  useMobileLayout,
} from "@/testing/homePage";
import { mapOnScreen } from "@/testing/maplibre";
import { makeRouteSegment } from "@/testing/routeFixtures";
import { translate } from "@/i18n/config";

/** 地点の呼び名。 */
const ORIGIN_NAME = translate("common.pin.origin");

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

  it("走行モードのまま帯の「ルート」で左のパネルを出し、候補を選び直す・作り直すと、走行モードはその候補を追い続け、地図をその候補へ収め直さない", async () => {
    const geolocation = installGeolocation(HERE);
    const { user } = renderHome();
    // 東へ2km進む区間1つのルート。現在地（東経139.705度）はその4分の1の所。
    const longer = route("longer", {
      segments: [
        makeRouteSegment({
          start_latitude: 35.7,
          start_longitude: 139.7,
          end_latitude: 35.7,
          end_longitude: 139.72,
          distance_km: 2,
        }),
      ],
      distance_km: 2,
      // 選び直したときに収める範囲を持つよう、線の形も持たせる。
      geometry: {
        type: "LineString",
        coordinates: [
          [139.7, 35.7],
          [139.72, 35.7],
        ],
      },
    });
    jobs.respond([RIDDEN, longer], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(2));
    await user.click(screen.getByRole("button", { name: translate("ride.mode.label") }));
    geolocation.deliver({ ...RIDDEN_MIDDLE, accuracy: 20 });
    const rideBar = screen.getByRole("group", { name: translate("ride.bar.label") });
    expect(rideBar).toHaveTextContent(`${translate("ride.bar.remaining")}0.5km`);
    expect(screen.queryByRole("button", { name: translate("route.outcome.list") })).toBeNull();

    const routePanel = screen.getByRole("button", { name: translate("ride.routePanels") });
    await user.click(routePanel);
    expect(routePanel).toHaveAttribute("aria-expanded", "true");
    // 追っている間は追う側が地図を動かすので、選び直しても作り直しても収め直さない。
    const fitted = mapOnScreen().fits().length;
    await user.click(candidateCards()[1]);
    geolocation.deliver({ ...RIDDEN_MIDDLE, accuracy: 20 });
    expect(rideBar).toHaveTextContent(`${translate("ride.bar.remaining")}1.5km`);

    jobs.respond([RIDDEN], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    geolocation.deliver({ ...RIDDEN_MIDDLE, accuracy: 20 });
    expect(screen.getByRole("group", { name: translate("ride.bar.label") })).toHaveTextContent(
      `${translate("ride.bar.remaining")}0.5km`,
    );
    expect(mapOnScreen().fits()).toHaveLength(fitted);

    await user.click(routePanel);
    expect(screen.queryByRole("button", { name: translate("route.outcome.list") })).toBeNull();
  });

  it("スマホでは、走行中に帯の「ルート」で候補の板を出し、「条件変更」で条件へ移れ、もう一度押すと地図だけに戻る", async () => {
    useMobileLayout();
    const { user } = renderHome();
    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    await screen.findByRole("region", { name: translate("route.outcome.list") });
    await user.click(screen.getByRole("button", { name: translate("ride.mode.label") }));
    expect(screen.queryByRole("region", { name: ROUTE_SHEET })).toBeNull();
    const routePanel = screen.getByRole("button", { name: translate("ride.routePanels") });

    await user.click(routePanel);
    await user.click(
      within(screen.getByRole("region", { name: translate("route.outcome.list") })).getByRole("button", {
        name: new RegExp(`^${translate("route.panels.changeConditions")}`),
      }),
    );
    expect(screen.getByRole("region", { name: translate("route.settingsTabs.label") })).toBeInTheDocument();

    await user.click(routePanel);
    expect(screen.queryByRole("region", { name: ROUTE_SHEET })).toBeNull();
    expect(screen.getByRole("group", { name: translate("ride.bar.label") })).toBeInTheDocument();
  });

  it("スマホで走行中に帯の「ルート」で候補の板を出してから走り終えると、走り始めたときの板の顔と段へ戻る", async () => {
    useMobileLayout();
    const { user } = renderHome();
    jobs.respond([FIRST], LOOP_CONDITIONS);
    await generate(user);
    const outcome = await screen.findByRole("region", { name: translate("route.outcome.list") });
    await user.click(
      within(outcome).getByRole("button", { name: new RegExp(`^${translate("route.panels.changeConditions")}`) }),
    );
    await user.click(screen.getByRole("button", { name: translate("common.bottomSheet.handle") }));
    const settings = () => screen.getByRole("region", { name: translate("route.settingsTabs.label") });
    expect(settings()).toHaveAttribute("data-level", "closed");
    const rideButton = () => screen.getByRole("button", { name: translate("ride.mode.label") });
    await user.click(rideButton());

    await user.click(screen.getByRole("button", { name: translate("ride.routePanels") }));
    expect(screen.getByRole("region", { name: translate("route.outcome.list") })).toHaveAttribute("data-level", "open");
    await user.click(rideButton());
    await user.click(screen.getByRole("button", { name: translate("ride.mode.end") }));

    expect(settings()).toHaveAttribute("data-level", "closed");
  });

  it("走行中も、地図を押しても地点を置かず、押した物は走っていない間と同じに扱い（線を押すとそのルートを選び、区間を押すと小窓を出す）、ピンは押せる物に数えない。PC で帯の「ルート」でパネルを出すと、前に「ルート設定」を触っていても「ルートの候補」が効く", async () => {
    const { user } = renderHome();
    jobs.respond([FIRST, SECOND], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(2));
    const [secondLine] = mapOnScreen()
      .sourceFeatures("route-candidates")
      .filter((line) => line.properties?.routeId === SECOND.id);
    const clickSecondLine = () =>
      clickMap(ELSEWHERE, [
        {
          layer: "route-candidates-candidateHit",
          properties: secondLine.properties ?? {},
          geometry: secondLine.geometry,
        },
      ]);
    const [drawnSegment] = mapOnScreen().sourceFeatures("route-segments");
    await user.click(screen.getByRole("button", { name: translate("ride.mode.label") }));

    clickMap(ELSEWHERE);
    expect(marksAt(ELSEWHERE)).toEqual([]);
    clickSegment(drawnSegment, HERE);
    expect(screen.getByRole("group", { name: translate("route.segment.header") })).toBeInTheDocument();
    const [originPin] = marksAt(HERE);
    expect(originPin.draggable).toBe(false);
    expect(originPin.element.style.cursor).toBe("default");
    clickSecondLine();
    expect(linesOn("route-selected")).toEqual([SECOND.geometry.coordinates]);

    const routePanel = screen.getByRole("button", { name: translate("ride.routePanels") });
    await user.click(routePanel);
    await user.click(screen.getByRole("button", { name: pointRowName(ORIGIN_NAME, translate("common.here")) }));
    await user.keyboard("{Escape}");
    await user.click(routePanel);
    await user.click(routePanel);
    clickMap(ELSEWHERE);
    expect(marksAt(ELSEWHERE)).toEqual([]);
  });

  it("走行中に帯の「ルート」で開いたパネルの中で区間を選んでも追い続け、「区間を地図に表示」を押すと追うのを休んでその区間へ寄せ、選びを外すと追い直す", async () => {
    const geolocation = installGeolocation(HERE);
    const { user } = renderHome();
    jobs.respond([RIDDEN], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    const rideButton = () => screen.getByRole("button", { name: translate("ride.mode.label") });
    await user.click(rideButton());
    geolocation.deliver({ ...RIDDEN_MIDDLE, accuracy: 20 });
    expect(rideButton()).toHaveAttribute("data-ride", "following");
    await user.click(screen.getByRole("button", { name: translate("ride.routePanels") }));

    const [drawnSegment] = mapOnScreen().sourceFeatures("route-segments");
    act(() => mapOnScreen().moveTo(FAR_VIEW, 14));
    const fitsBefore = mapOnScreen().fits().length;
    clickSegment(drawnSegment, HERE);
    expect(rideButton()).toHaveAttribute("data-ride", "following");
    expect(mapOnScreen().fits()).toHaveLength(fitsBefore);

    await user.click(screen.getAllByRole("button", { name: translate("route.segment.showOnMap") })[0]);
    expect(rideButton()).toHaveAttribute("data-ride", "paused");
    expect(mapOnScreen().fits().at(-1)?.bounds).toEqual([
      [139.7, 35.7],
      [139.71, 35.7],
    ]);

    // 何も無い所を押して選びを外すと、追い直す。
    clickMap(ELSEWHERE);
    expect(rideButton()).toHaveAttribute("data-ride", "following");
  });

  it("「走行開始」を押すと、その候補を選んで走行モードを始め、スマホは板を下げる。止めると走る前の板へ戻る", async () => {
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

    await user.click(screen.getByRole("button", { name: translate("ride.mode.label") }));
    await user.click(screen.getByRole("button", { name: translate("ride.mode.end") }));
    expect(screen.getByRole("region", { name: translate("route.outcome.list") })).toBeInTheDocument();
  });
});

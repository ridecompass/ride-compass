/**
 * `app/page.tsx`——トップページの右の列の、Street View の矢印。
 *
 * 見ること: 右の列のボタンで画面の真ん中に矢印を出し、向きは真ん中の近くを通るルートの進む向き、通らなければ画面の上にすること。
 * 点をつまんで地点を、つまみを回して（鍵盤でも）向きを変えると、帯の「ストリートビューを開く」がその地点と向きを開くこと（Android では
 * アプリへ向きが届く`intent:`）。離すと近くの道へ寄り、寄せた道を地図に太く出すこと。帯の閉じる印（×）とボタンの押し直しと Esc でしまうこと。
 *
 * 差し替えたもの: backend の応答（網の層）、位置情報の取得、地図の描画（`maplibre-gl`）。子の部品は本物を描く。
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { onBackend } from "@/testing/backendServer";
import { LOOP_CONDITIONS, candidateCards, generate, renderHome, route, serveHome } from "@/testing/homePage";
import { mapOnScreen } from "@/testing/maplibre";
import { routeThrough } from "@/testing/routeFixtures";
import { translate } from "@/i18n/config";

vi.mock("maplibre-gl", () => import("@/testing/maplibre"));

let jobs: ReturnType<typeof serveHome>;

beforeEach(() => {
  jobs = serveHome();
});

/** 描画面（窓いっぱい）に映す範囲。真ん中は北緯35.70・東経139.70。 */
const VIEW = { west: 139.69, south: 35.69, east: 139.71, north: 35.71 };

describe("Street View の矢印", () => {
  const aimButton = () => screen.getByRole("button", { name: translate("map.streetView.button") });
  const bar = () => screen.queryByRole("group", { name: translate("map.streetView.bar") });
  const handle = () => screen.getByRole("slider", { name: translate("map.streetView.heading") });
  const aimMark = () => {
    const marks = mapOnScreen()
      .markers()
      .filter((mark) => mark.element.querySelector('[role="slider"]') !== null);
    return marks.length === 0 ? null : marks[0];
  };
  const openLink = () => within(bar()!).getByRole("link", { name: translate("map.streetView.open") });
  /** 要素を描画面の上の位置`from`（px）でつまみ、`[x, y]`へ動かす。 */
  const drag = (element: Element, from: [number, number], [x, y]: [number, number]) => {
    fireEvent.pointerDown(element, { pointerId: 1, clientX: from[0], clientY: from[1] });
    fireEvent.pointerMove(element, { pointerId: 1, clientX: x, clientY: y });
    fireEvent.pointerUp(element, { pointerId: 1 });
  };

  it("真ん中をルートが通れば進む向きで矢印を出し、点で地点を、つまみで向きを変えると帯のリンクがそこを開き、Android では intent: で開き、やめるとしまう", async () => {
    const { user } = renderHome();
    act(() => mapOnScreen().moveTo(VIEW, 15));
    // 真ん中を東へ通るルート。
    jobs.respond(
      [route("east", routeThrough({ a: [139.69, 35.7], b: [139.71, 35.7] }, ["a", "b"], [1]))],
      LOOP_CONDITIONS,
    );
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));

    await user.click(aimButton());
    expect(aimButton()).toHaveAttribute("aria-pressed", "true");
    expect(aimMark()).toMatchObject({ coordinates: { latitude: 35.7, longitude: 139.7 }, screenRotationDeg: 90 });

    // 点を、真ん中から右下へ10px外れた所でつまんで動かし、点を描画面の右上の4分の1の所へ置く（点は掴んだ所からの隔たりを保つ）。
    // つまみは点の真下へ回す。
    const [width, height] = [window.innerWidth, window.innerHeight];
    drag(
      screen.getByLabelText(translate("map.streetView.point")),
      [width / 2 + 10, height / 2 + 10],
      [width * 0.75 + 10, height * 0.25 + 10],
    );
    drag(handle(), [0, 0], [width * 0.75, height * 0.25 + 100]);
    // 換算の行き来で最下位の桁がずれるので、地点と向きは小数6桁で比べる。
    expect(aimMark()).toMatchObject({
      coordinates: { latitude: expect.closeTo(35.705, 6), longitude: expect.closeTo(139.705, 6) },
      screenRotationDeg: expect.closeTo(180, 6),
    });
    const mapsUrl = "https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=35.705000%2C139.705000&heading=180";
    expect(openLink()).toHaveAttribute("href", mapsUrl);

    // Android では、鍵盤の矢印で15度回した向きを、アプリへの intent で渡す（開けなければ同じ地点の Maps URLs）。
    const android = vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Linux; Android 14; Pixel 8)");
    onTestFinished(() => android.mockRestore());
    handle().focus();
    await user.keyboard("{ArrowRight}");
    expect(openLink()).toHaveAttribute(
      "href",
      "intent:cbll=35.705000,139.705000&cbp=0,195,0,0,0#Intent;scheme=google.streetview;package=com.google.android.apps.maps;" +
        `S.browser_fallback_url=${encodeURIComponent(mapsUrl.replace("heading=180", "heading=195"))};end`,
    );

    await user.click(within(bar()!).getByRole("button", { name: translate("common.close") }));
    expect(aimMark()).toBeNull();
    expect(bar()).toBeNull();
  });

  it("離すと、近くの道のうち向きに合う辿れる向きの線へ点と向きを寄せて太く出し、道の向きから大きく回した向きは寄せない", async () => {
    // 上下線が分かれた道: 真ん中の約2m北に西へだけ走る線、約4m南に東へだけ走る線（どちらも線は西から東へ描く）。
    const westbound = [
      [139.699, 35.70002],
      [139.701, 35.70002],
    ];
    const eastbound = [
      [139.699, 35.69996],
      [139.701, 35.69996],
    ];
    // backend のとおり、問うた所から近い順に返す。
    const roads = [
      {
        properties: { feature_key: "1-0" },
        layers: {},
        shape: westbound,
        travel_along: false,
        travel_against: true,
      },
      {
        properties: { feature_key: "2-0" },
        layers: {},
        shape: eastbound,
        travel_along: true,
        travel_against: false,
      },
    ];
    onBackend("POST", "/api/region/roads-at", ({ body }) => {
      const { latitude } = body as { latitude: number };
      const away = (road: (typeof roads)[number]) => Math.abs(road.shape[0][1] - latitude);
      return Response.json([...roads].sort((a, b) => away(a) - away(b)));
    });
    const { user } = renderHome();
    act(() => mapOnScreen().moveTo(VIEW, 15));
    await user.click(aimButton());
    const [width, height] = [window.innerWidth, window.innerHeight];
    const inspected = () =>
      mapOnScreen()
        .sourceFeatures("road-inspected")
        .map((feature) => feature.geometry);

    // 東へ回して離すと、近い西行きの線ではなく東行きの線の上へ、その線の向きで寄る。
    drag(handle(), [0, 0], [width / 2 + 100, height / 2]);
    await waitFor(() =>
      expect(aimMark()).toMatchObject({
        coordinates: { latitude: expect.closeTo(35.69996, 6), longitude: expect.closeTo(139.7, 6) },
        screenRotationDeg: expect.closeTo(90, 6),
      }),
    );
    expect(inspected()).toEqual([{ type: "LineString", coordinates: eastbound }]);

    // 北へ回すと（どちらの線の向きからも90度）、向きは回したまま、点だけが一番近い線の上に残る。
    drag(handle(), [0, 0], [width / 2, height / 2 - 100]);
    expect(inspected()).toEqual([]);
    await waitFor(() => expect(inspected()).toEqual([{ type: "LineString", coordinates: eastbound }]));
    expect(aimMark()).toMatchObject({ screenRotationDeg: expect.closeTo(0, 6) });
  });

  it("真ん中の近くをルートが通らなければ、回した地図の画面の上へ向けて出し、ボタンを押し直すか Esc でしまう", async () => {
    const { user } = renderHome();
    act(() => mapOnScreen().rotateByHand(30));
    act(() => mapOnScreen().moveTo(VIEW, 15));

    await user.click(aimButton());
    expect(aimMark()).toMatchObject({ screenRotationDeg: 0 });
    expect(openLink()).toHaveAttribute(
      "href",
      "https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=35.700000%2C139.700000&heading=30",
    );

    await user.click(aimButton());
    expect(aimMark()).toBeNull();
    expect(bar()).toBeNull();

    await user.click(aimButton());
    await user.keyboard("{Escape}");
    expect(aimMark()).toBeNull();
    expect(bar()).toBeNull();
  });
});

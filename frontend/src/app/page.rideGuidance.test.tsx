/**
 * `app/page.tsx`——トップページの走行モードのうち、次に曲がる所の案内。
 *
 * 見ること: 次に曲がる所がカードと地図の札に出ること（曲がった先が押して歩く道なら、カード・札・黒の画面・読み上げがそれを告げること）、音声案内を入れると次に曲がる所を初めて知ったときと手前の段ごとに読み、
 * ルートを外れた・戻ったことを読むこと（読み上げを持たない端末ではボタンを出さないこと）、音声案内を入れている間に入れる黒の画面が
 * 次に曲がる所（外れている間は外れたこと、曲がる所が無ければ残り）と音声案内の入り切りだけを出し、その間も読み上げが続き、触れるか Esc で地図に戻ること。
 *
 * ここで見ないもの: 走っている間の配置・現在地の当て方・ルートを外れたことの帯は`app/page.ride.test.tsx`が見る。
 * 次に曲がる所の選び方・読み上げの段と言葉は`features/ride/`の各テストが見る。
 *
 * 差し替えたもの: backend の応答（網の層）、位置情報の取得、読み上げ（`speechSynthesis`）、地図の描画（`maplibre-gl`）。子の部品は本物を描く。
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { installGeolocation } from "@/testing/geolocation";
import { installSpeechSynthesis } from "@/testing/speechSynthesis";
import { makeRouteSegment } from "@/testing/routeFixtures";
import {
  HERE,
  LOOP_CONDITIONS,
  RIDDEN,
  RIDDEN_MIDDLE,
  candidateCards,
  generate,
  marksAt,
  renderHome,
  serveHome,
} from "@/testing/homePage";
import { mapOnScreen } from "@/testing/maplibre";
import { VIEW } from "@/components/TurnArrow/turnArrowLayout";
import { translate } from "@/i18n/config";

/** 案内が告げる曲がり方。 */
const RIGHT = translate("common.turn.right");

vi.mock("maplibre-gl", () => import("@/testing/maplibre"));

let jobs: ReturnType<typeof serveHome>;

beforeEach(() => {
  jobs = serveHome();
});

/** 要素の中に描いた矢印の線。 */
function arrowPaths(element: Element) {
  return [...element.querySelectorAll("path")].map((path) => path.getAttribute("d"));
}

/** 絵の線`path`の端の点（絵の単位。`y`は下が正）。 */
function endsOf(path: Element) {
  const points = [...path.getAttribute("d")!.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(([, x, y]) => ({
    x: Number(x),
    y: Number(y),
  }));
  return { first: points[0], last: points.at(-1)! };
}

describe("走行モードの案内", () => {
  it("走行中は、現在地より先でいちばん近い曲がる所の絵と距離を地図の上のカードに出し、その地点にカードと同じ絵の札を出す。絵は交差点へ入る向きを上にし、その交差点のほかの道を薄く描く", async () => {
    const geolocation = installGeolocation(HERE);
    const { user } = renderHome();
    const turnPoint = { latitude: 35.7, longitude: 139.708 };
    jobs.respond(
      [
        {
          ...RIDDEN,
          turns: [
            { distance_km: 0.8, direction: "right", other_road_bearings_deg: [0, 180], on_foot: false, ...turnPoint },
          ],
        },
      ],
      LOOP_CONDITIONS,
    );
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: translate("ride.mode.label") }));

    geolocation.deliver({ ...RIDDEN_MIDDLE, accuracy: 20 });
    const card = screen.getByRole("status", {
      name: translate("ride.turnCard", { distance: "300m", label: RIGHT, onFoot: "false" }),
    });
    // カードは距離だけを文字で出し、向きの言葉は読み上げの名前にだけ出す。
    expect(card).toHaveTextContent("300m");
    expect(card).not.toHaveTextContent(translate("common.turn.right"));
    const [placed] = marksAt(turnPoint);
    const mark = placed.element;
    expect(mark).toHaveAccessibleName(translate("map.turnMark", { label: RIGHT, onFoot: "false" }));
    expect(arrowPaths(mark)).toEqual(arrowPaths(card));
    // 東へ進むルートなので、ルートの線は交差点（枠の真ん中）より下から入って上へ抜け、北と南の道は左と右へ出る。
    const [route] = [...card.querySelectorAll("svg > path")].map(endsOf);
    expect(route.first.y).toBeGreaterThan(VIEW / 2);
    expect(route.last.y).toBeLessThan(VIEW / 2);
    // ほかの道は交差点から枠の左右の縁まで、水平に伸びる。
    const otherRoads = [...card.querySelectorAll("g[opacity] path")]
      .map(endsOf)
      .map(({ first, last }) => ({ x: last.x, rise: last.y - first.y }));
    expect(otherRoads).toEqual([
      { x: expect.closeTo(0, 0), rise: expect.closeTo(0, 0) },
      { x: expect.closeTo(VIEW, 0), rise: expect.closeTo(0, 0) },
    ]);
    // 札の絵は入る向き（東）を上に描くので、北を上にした地図では東を上から右へ回し、札の中の道を真下の地図の道とそろえる。
    // 地図を回しても、回した分だけ戻して地図の道とそろったままにする。
    expect(placed.screenRotationDeg).toBeCloseTo(90, 0);
    act(() => mapOnScreen().rotateByHand(90));
    expect(marksAt(turnPoint)[0].screenRotationDeg).toBeCloseTo(0, 0);

    // 曲がる所を過ぎたら出さない。
    geolocation.deliver({ latitude: 35.7, longitude: 139.709, accuracy: 20 });
    expect(
      screen.queryByRole("status", {
        name: new RegExp(`${translate("ride.turnCard", { distance: "", label: RIGHT, onFoot: "false" })}$`),
      }),
    ).toBeNull();
    expect(marksAt(turnPoint)).toEqual([]);
  });

  it("音声案内を入れると、入れたことを読み、次に曲がる所を初めて知ったときと手前の段に入るたびに向きを日本語で1回ずつ読み、ルートを外れた・戻ったことを読む。案内を終了と読み上げを捨てて切に戻す", async () => {
    const geolocation = installGeolocation(HERE);
    const speech = installSpeechSynthesis();
    const { user } = renderHome();
    // 東へ2km進むルートで、経度0.001度が約0.1km。0.6kmで右折し、1.9kmで左折する。
    const along = (km: number) => ({ latitude: 35.7, longitude: 139.7 + km / 100, accuracy: 20 });
    const segment = makeRouteSegment({
      start_latitude: 35.7,
      start_longitude: 139.7,
      end_latitude: 35.7,
      end_longitude: 139.72,
      distance_km: 2,
      estimated_arrival_time: "2026-10-13T09:00:00+09:00",
    });
    const turns = [
      { distance_km: 0.6, direction: "right" as const, other_road_bearings_deg: [], on_foot: false, ...along(0.6) },
      { distance_km: 1.9, direction: "left" as const, other_road_bearings_deg: [], on_foot: false, ...along(1.9) },
    ];
    jobs.respond([{ ...RIDDEN, segments: [segment], distance_km: 2, turns }], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: translate("ride.mode.label") }));
    const voice = screen.getByRole("button", { name: translate("ride.voice.label") });
    expect(voice).toHaveAttribute("aria-pressed", "false");

    // 切っている間は、曲がる所に近づいても、ルートを外れても読まない。
    geolocation.deliver(along(0));
    geolocation.deliver({ ...along(0), latitude: 35.702 });
    geolocation.deliver(along(0));
    expect(speech.texts()).toEqual([]);

    // 入れると、その操作の中で入れたことを読み、次に曲がる所を読む。
    await user.click(voice);
    expect(voice).toHaveAttribute("aria-pressed", "true");
    const heard = [
      translate("ride.voice.turnedOn"),
      translate("ride.voice.callFirst", { distance: translate("ride.voice.meters", { meters: "600" }), label: RIGHT }),
    ];
    expect(speech.texts()).toEqual(heard);
    // 手前の段に入るたびに1回ずつ読み、同じ段の中を進んでも読み直さない。
    geolocation.deliver(along(0.1));
    geolocation.deliver(along(0.15));
    geolocation.deliver(along(0.45));
    geolocation.deliver(along(0.56));
    heard.push(
      translate("ride.voice.call", { distance: translate("ride.voice.meters", { meters: "500" }), label: RIGHT }),
      translate("ride.voice.call", { distance: translate("ride.voice.meters", { meters: "150" }), label: RIGHT }),
      translate("ride.voice.callNear", { label: RIGHT }),
    );
    expect(speech.texts()).toEqual(heard);
    // 曲がり終えたら、次の曲がる所までを読む。
    geolocation.deliver(along(0.7));
    heard.push("次は1.2キロ先、左折です");
    expect(speech.texts()).toEqual(heard);
    // 外れた・戻ったことを読み、戻っても同じ曲がる所を読み直さない。
    geolocation.deliver({ ...along(0.8), latitude: 35.702 });
    geolocation.deliver(along(0.8));
    heard.push("ルートを外れました", "ルートに戻りました");
    expect(speech.texts()).toEqual(heard);

    await user.click(screen.getByRole("button", { name: translate("ride.mode.label") }));
    await user.click(screen.getByRole("button", { name: translate("ride.mode.end") }));
    expect(speech.cancels()).toBe(1);
    await user.click(screen.getByRole("button", { name: translate("ride.mode.label") }));
    expect(screen.getByRole("button", { name: translate("ride.voice.label") })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    vi.unstubAllGlobals();
  });

  it("音声案内を入れている間は黒の画面へ入れ、黒の画面は次に曲がる所の絵（カードと同じ）と距離と向き（外れている間は外れたこと、曲がる所が無ければ残り）と音声案内の入り切りだけを出し、その間も位置を受けて読み上げ、触れるか Esc で地図に戻る", async () => {
    const geolocation = installGeolocation(HERE);
    const speech = installSpeechSynthesis();
    const { user } = renderHome();
    // 東へ2km進むルートで、経度0.001度が約0.1km。0.6kmで右折する。
    const along = (km: number) => ({ latitude: 35.7, longitude: 139.7 + km / 100, accuracy: 20 });
    const segment = makeRouteSegment({
      start_latitude: 35.7,
      start_longitude: 139.7,
      end_latitude: 35.7,
      end_longitude: 139.72,
      distance_km: 2,
      estimated_arrival_time: "2026-10-13T09:00:00+09:00",
    });
    const turns = [
      { distance_km: 0.6, direction: "right" as const, other_road_bearings_deg: [0], on_foot: false, ...along(0.6) },
    ];
    jobs.respond([{ ...RIDDEN, segments: [segment], distance_km: 2, turns }], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: translate("ride.mode.label") }));
    geolocation.deliver(along(0));
    expect(screen.queryByRole("button", { name: translate("ride.darkScreen.label") })).toBeNull();

    await user.click(screen.getByRole("button", { name: translate("ride.voice.label") }));
    await user.click(screen.getByRole("button", { name: translate("ride.darkScreen.label") }));
    const dark = screen.getByRole("dialog", { name: translate("ride.darkScreen.label") });
    expect(dark).toHaveTextContent(`600m ${RIGHT}`);
    expect(arrowPaths(dark.querySelector("svg")!)).toEqual(
      arrowPaths(
        screen.getByRole("status", {
          name: translate("ride.turnCard", { distance: "600m", label: RIGHT, onFoot: "false" }),
        }),
      ),
    );

    // 黒の画面の間も位置を受け、距離を出し直して手前の段で読む。
    geolocation.deliver(along(0.1));
    expect(dark).toHaveTextContent(`500m ${RIGHT}`);
    expect(speech.texts().at(-1)).toBe(
      translate("ride.voice.call", { distance: translate("ride.voice.meters", { meters: "500" }), label: RIGHT }),
    );

    // 黒の画面のまま音声案内を切り・入れできる。
    const voice = within(dark).getByRole("button", { name: translate("ride.voice.label") });
    await user.click(voice);
    expect(voice).toHaveAttribute("aria-pressed", "false");
    await user.click(voice);
    expect(voice).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("dialog", { name: translate("ride.darkScreen.label") })).toBe(dark);

    // 外れている間は外れたことを、曲がる所を全部過ぎたら残りを出す。
    geolocation.deliver({ ...along(0.1), latitude: 35.702 });
    expect(dark).not.toHaveTextContent(translate("common.turn.right"));
    geolocation.deliver(along(0.8));
    expect(dark).toHaveTextContent(translate("ride.darkScreen.remaining", { distance: "1.2km" }));

    await user.click(within(dark).getByRole("button", { name: translate("ride.darkScreen.exit") }));
    expect(screen.queryByRole("dialog", { name: translate("ride.darkScreen.label") })).toBeNull();
    // Esc でも地図に戻る。
    await user.click(screen.getByRole("button", { name: translate("ride.darkScreen.label") }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: translate("ride.darkScreen.label") })).toBeNull();
    await user.click(screen.getByRole("button", { name: translate("ride.voice.label") }));
    vi.unstubAllGlobals();
  });

  it("曲がった先が押して歩く道なら、カード・地図の札・黒の画面に足あとの印を添え、読み上げでも押して歩く道だと告げる", async () => {
    const geolocation = installGeolocation(HERE);
    const speech = installSpeechSynthesis();
    const { user } = renderHome();
    const along = (km: number) => ({ latitude: 35.7, longitude: 139.7 + km / 100, accuracy: 20 });
    const segment = makeRouteSegment({
      start_latitude: 35.7,
      start_longitude: 139.7,
      end_latitude: 35.7,
      end_longitude: 139.72,
      distance_km: 2,
      estimated_arrival_time: "2026-10-13T09:00:00+09:00",
    });
    const turnPoint = { latitude: 35.7, longitude: 139.706 };
    const turns = [
      { distance_km: 0.6, direction: "right" as const, other_road_bearings_deg: [0], on_foot: true, ...turnPoint },
    ];
    jobs.respond([{ ...RIDDEN, segments: [segment], distance_km: 2, turns }], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: translate("ride.mode.label") }));
    geolocation.deliver(along(0));

    const onFoot = translate("ride.onFoot");
    const card = screen.getByRole("status", {
      name: translate("ride.turnCard", { distance: "600m", label: RIGHT, onFoot: "true" }),
    });
    expect(within(card).getByRole("img", { name: onFoot })).toBeInTheDocument();
    const [mark, badge] = marksAt(turnPoint);
    expect(mark.element).toHaveAccessibleName(translate("map.turnMark", { label: RIGHT, onFoot: "true" }));
    // 札は入る向きに回るが、足あとの印は回さずに札の右上へずらし、地図を回しても正立のまま右上に出す。
    expect(badge.element.querySelector("svg")).not.toBeNull();
    expect(mark.screenRotationDeg).toBeCloseTo(90, 0);
    expect(badge.screenRotationDeg).toBe(0);
    expect(badge.offset[0]).toBeGreaterThan(0);
    expect(badge.offset[1]).toBeLessThan(0);
    act(() => mapOnScreen().rotateByHand(90));
    expect(marksAt(turnPoint)[1].screenRotationDeg).toBe(0);

    await user.click(screen.getByRole("button", { name: translate("ride.voice.label") }));
    expect(speech.texts().at(-1)).toBe(
      translate("ride.voice.withOnFoot", {
        call: translate("ride.voice.callFirst", {
          distance: translate("ride.voice.meters", { meters: "600" }),
          label: RIGHT,
        }),
      }),
    );
    await user.click(screen.getByRole("button", { name: translate("ride.darkScreen.label") }));
    const dark = screen.getByRole("dialog", { name: translate("ride.darkScreen.label") });
    expect(within(dark).getByRole("img", { name: onFoot })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: translate("ride.voice.label") }));
    vi.unstubAllGlobals();
  });

  it("読み上げを持たない端末では、走行中に音声案内のボタンを出さない", async () => {
    installGeolocation(HERE);
    const { user } = renderHome();
    jobs.respond([RIDDEN], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: translate("ride.mode.label") }));
    expect(screen.getByRole("button", { name: translate("ride.lock.label") })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: translate("ride.voice.label") })).toBeNull();
  });
});

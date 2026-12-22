/**
 * `app/page.tsx`——トップページの走行モードのうち、ロック。鍵のボタンでロックすると追い直して地図の手ぶりと押しを受けず（地図の小窓は
 * 吹き出しを開いても閉じない）、
 * 2か所を順に押すと外れ（外す選びは鍵の押し直しで閉じる）。
 *
 * 差し替えたもの: backend の応答（網の層）、位置情報の取得、地図の描画（`maplibre-gl`）。子の部品は本物を描く。
 */
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stopRideTrack } from "@/lib/rideTrack";
import { installGeolocation } from "@/testing/geolocation";
import {
  ELSEWHERE,
  HERE,
  LOOP_CONDITIONS,
  RIDDEN,
  RIDDEN_MIDDLE,
  candidateCards,
  clickMap,
  clickSegment,
  generate,
  renderHome,
  serveHome,
} from "@/testing/homePage";
import { UNLOCK_CHOICE_MS } from "@/features/ride/RideLockButton/RideLockButton";
import { pressAt } from "@/testing/hitTest";
import { mapOnScreen } from "@/testing/maplibre";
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

describe("走行中のロック", () => {
  it("走行中に鍵のボタンでロックすると、地図を指で動かして休んでいれば追い直し、地図の手ぶりの操作を止め、地図を押しても吹き出しを開いても地図の小窓は開かず閉じない。鍵を押して横に出る「ロックを解除」を押すと外れ、選ばずにいると時間で閉じ、鍵を押し直しても閉じ、案内を終了とロックも外れる", async () => {
    const geolocation = installGeolocation(HERE);
    const { user } = renderHome();
    jobs.respond([RIDDEN], LOOP_CONDITIONS);
    await generate(user);
    await waitFor(() => expect(candidateCards()).toHaveLength(1));
    const [drawnSegment] = mapOnScreen().sourceFeatures("route-segments");
    const rideButton = () => screen.getByRole("button", { name: translate("ride.mode.label") });
    const lockButton = () => screen.getByRole("button", { name: translate("ride.lock.label") });
    const backToHere = () => screen.queryByRole("button", { name: translate("ride.followAgain") });
    const unlockChoice = () => screen.queryByRole("button", { name: translate("ride.lock.unlock") });
    const segmentPopup = () => screen.queryByRole("group", { name: translate("route.segment.header") });
    // 走っていない間は鍵を出さない。
    expect(screen.queryByRole("button", { name: translate("ride.lock.label") })).toBeNull();
    await user.click(rideButton());
    geolocation.deliver({ ...RIDDEN_MIDDLE, accuracy: 20 });
    clickSegment(drawnSegment, HERE);
    expect(segmentPopup()).toBeInTheDocument();
    act(() => mapOnScreen().emit("movestart", { originalEvent: new MouseEvent("mousedown") }));
    expect(backToHere()).toBeInTheDocument();

    await user.click(lockButton());
    expect(lockButton()).toHaveAttribute("aria-pressed", "true");
    expect(rideButton()).toHaveAttribute("data-ride", "following");
    expect(backToHere()).toBeNull();
    // 指の操作が地図を動かさないかは実ブラウザの MapLibre でしか出ないので、e2e/ride-mode-touch.spec.ts が指を送って見る。
    expect(mapOnScreen().stoppedGestures()).toEqual(
      expect.arrayContaining(["dragPan", "touchZoomRotate", "doubleClickZoom"]),
    );
    // 開いていた小窓は、地図の外れを押しても閉じず、ほかの物を押しても開かない。
    clickMap(ELSEWHERE);
    expect(segmentPopup()).toBeInTheDocument();
    // 小窓の中の部品も使えない（押せず、フォーカスも移らない。押しを止めるのは実ブラウザの inert で、テスト環境はフォーカスだけを止める）。
    // 地図の上の部品は、走りながら重ねる情報を替える「地図に表示する情報」だけが使え、「負荷の色分け」は使えない。
    for (const [name, usable] of [
      [translate("map.overlay.listName"), true],
      [new RegExp(`${translate("map.lens.pill", { name: "" })}$`), false],
    ] as const) {
      const control = screen.getByRole("button", { name });
      act(() => control.focus());
      expect(control === document.activeElement).toBe(usable);
    }
    const [inPopup] = within(segmentPopup()!).getAllByRole("button");
    act(() => inPopup.focus());
    expect(inPopup).not.toHaveFocus();

    // 鍵を押すと外す選びを出し（地図の小窓は閉じない）、選ばずにいると時間で閉じてロックのまま。
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.click(lockButton());
      expect(unlockChoice()).toBeInTheDocument();
      // 外す選びを開いている間、ほかは読み上げから隠れる（`modal`）ので、隠れた物も引く。
      expect(screen.getByRole("group", { name: translate("route.segment.header"), hidden: true })).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(UNLOCK_CHOICE_MS));
      expect(unlockChoice()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
    expect(lockButton()).toHaveAttribute("aria-pressed", "true");
    // 選びを開いている間に鍵を押し直すと、ロックのまま閉じる（開いている間、鍵は押せない部品で、押しは外の押しになる）。
    await user.click(lockButton());
    await pressAt(user, screen.getByRole("button", { name: translate("ride.lock.label"), hidden: true }));
    expect(unlockChoice()).toBeNull();
    expect(lockButton()).toHaveAttribute("aria-pressed", "true");

    await user.click(lockButton());
    await user.click(unlockChoice()!);
    expect(lockButton()).toHaveAttribute("aria-pressed", "false");
    expect(mapOnScreen().stoppedGestures()).toEqual([]);

    // ロックして案内を終え、また始めるとロックしていない。
    await user.click(lockButton());
    await user.click(rideButton());
    await user.click(screen.getByRole("button", { name: translate("ride.mode.end") }));
    expect(mapOnScreen().stoppedGestures()).toEqual([]);
    await user.click(rideButton());
    expect(lockButton()).toHaveAttribute("aria-pressed", "false");
    // 走り出しても、押したボタンから見る所（キーボード・読み上げ）は外れない。
    expect(rideButton()).toHaveFocus();
  });
});

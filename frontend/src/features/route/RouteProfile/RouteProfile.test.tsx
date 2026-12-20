/**
 * `features/route/RouteProfile/RouteProfile.tsx`——標高と負荷のグラフ: 負荷の札の行と「ほか」、標高の図に塗る坂と坂の札、登坂以外の
 * 軸の濃淡の帯、地点を選んでいる間の「区間を地図に表示」、横軸を広げる操作（2本指・Ctrl とホイール・全体の帯・「全体を表示」）。
 *
 * 差し替えたもの: グラフの実寸（`getBoundingClientRect`。テスト環境は実寸を返さない）。札の幅と目盛りの段の幅はテスト環境では0で、
 * 札はみな1行に入り、刻みの札は出ない（札の振り分けは`burdenProfile.test.ts`、刻みの置き方は`distanceTicks.test.ts`）。
 *
 * ここで見ないもの: なぞって地点を選ぶ操作の位置の計算・経由地の線と時刻の札の置き方 → `ProfileChart.test.tsx`。
 * 折れ線の点・地点の値の計算 → `profileLayers.test.ts`。札の並び・坂のつなぎ方・段の濃さ → `burdenProfile.test.ts`。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { pinMarkName } from "@/components/PinMark/PinMark";
import { translate } from "@/i18n/config";
import { costAxisColor } from "@/lib/routePenalty";
import { makeRouteSegment } from "@/testing/routeFixtures";
import { PROFILE_COST_CATALOG, PROFILE_PENALTY, eastSegment, profileElement } from "@/testing/routeProfile";
import type { SelectedRouteSegment } from "@/types/route";

import { levelShade } from "./burdenProfile";

const CHART = translate("route.profile.chart");
const labelOf = (axisId: string) => PROFILE_COST_CATALOG.axes.find((axis) => axis.axisId === axisId)!.label;
/** 軸の札（名前の先頭が軸の名前）。 */
const chip = (axisId: string) => screen.queryByRole("button", { name: new RegExp(`^${labelOf(axisId)}`) });
const band = (container: HTMLElement, axisId: string) => container.querySelector(`[data-burden-band="${axisId}"]`);

describe("RouteProfile", () => {
  it("札は1分以上の軸を出して並べ、1分未満の軸は「ほか」に入れる。札を押すと出す・消し、「ほか」を開くと入れた札を選べる。別の候補では選び直す", async () => {
    const { container, rerender } = render(profileElement());
    expect(chip("ascent")).toHaveAttribute("aria-pressed", "true");
    expect(chip("vibration")).toHaveAttribute("aria-pressed", "true");
    expect(chip("headwind")).toBeNull();
    // 登坂は標高の図に塗り、帯は登坂以外の軸に出す。
    expect(band(container, "ascent")).toBeNull();
    expect(band(container, "vibration")).not.toBeNull();

    const other = screen.getByRole("button", { expanded: false });
    await userEvent.click(other);
    expect(other).toHaveAttribute("aria-expanded", "true");
    expect(chip("headwind")).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(chip("headwind")!);
    expect(chip("headwind")).toHaveAttribute("aria-pressed", "true");
    expect(band(container, "headwind")).not.toBeNull();

    await userEvent.click(chip("vibration")!);
    expect(chip("vibration")).toHaveAttribute("aria-pressed", "false");
    expect(band(container, "vibration")).toBeNull();

    rerender(profileElement({ penalty: { ...PROFILE_PENALTY } }));
    expect(chip("vibration")).toHaveAttribute("aria-pressed", "true");
    expect(band(container, "headwind")).toBeNull();
  });

  it("登坂を出している間は、標高の面の坂を登坂の色で塗り、坂の地点を選ぶと坂の札を出す。登坂の札を消すと塗らない", async () => {
    // 前の2区間（40秒・30秒）が1つの坂（合計70秒）。4区間目は1区間の下限に届かない。
    const segments = [
      eastSegment(0, { ascent: 40 }, [10, 30]),
      eastSegment(1, { ascent: 30 }, [30, 50]),
      eastSegment(2, { ascent: 5 }, [50, 50]),
      eastSegment(3, { ascent: 10 }, [50, 52]),
    ];
    const at = (index: number): SelectedRouteSegment => ({
      segment: segments[index],
      latitude: 35,
      longitude: 139.005 + index * 0.01,
    });
    const { container, rerender } = render(profileElement({ segments, selected: at(0) }));
    const slopes = () => [...container.querySelectorAll("[data-climb-slopes] rect")];
    // 4kmの横軸のうち0〜2km。
    expect(slopes().map((rect) => [rect.getAttribute("x"), rect.getAttribute("width")])).toEqual([["0", "500"]]);
    expect(slopes()[0]).toHaveAttribute("fill", costAxisColor(PROFILE_COST_CATALOG, "ascent"));
    expect(container.querySelector("[data-climb-slope]")).not.toBeNull();

    rerender(profileElement({ segments, selected: at(3) }));
    expect(container.querySelector("[data-climb-slope]")).toBeNull();

    await userEvent.click(chip("ascent")!);
    expect(slopes()).toHaveLength(0);
  });

  it("登坂以外の出している軸の帯は、区間の1kmあたりの値の段の濃さでその軸の色に塗り、いちばん下の段は塗らない", () => {
    // 境目10・30秒に対して、上の段・真ん中の段・いちばん下の段。
    const segments = [
      eastSegment(0, { vibration: 40 }),
      eastSegment(1, { vibration: 15 }),
      eastSegment(2, { vibration: 5 }),
    ];
    const { container } = render(profileElement({ segments }));
    const rects = [...band(container, "vibration")!.querySelectorAll("rect")];
    expect(rects.map((rect) => [rect.getAttribute("x"), rect.getAttribute("opacity")])).toEqual([
      ["0", String(levelShade(2, 3))],
      ["333.33", String(levelShade(1, 3))],
    ]);
    expect(new Set(rects.map((rect) => rect.getAttribute("fill")))).toEqual(
      new Set([costAxisColor(PROFILE_COST_CATALOG, "vibration")]),
    );
  });

  it("標高の図は線と最高・最低の目盛りを出す", () => {
    render(profileElement());
    expect(screen.getByRole("img", { name: CHART }).querySelectorAll("polyline")).toHaveLength(1);
    // 標高12〜31.6mの最高・最低を、線の上下の余白（12と92）の高さに置く。
    expect(screen.getByText("32m").style.top).toBe("12%");
    expect(screen.getByText("12m").style.top).toBe("92%");
  });

  it("走行中の現在地の印は、標高の線のその地点の高さに置き、その地点に標高が無ければ出さない", () => {
    const { rerender } = render(profileElement({ riding: true, progressKm: 0.25 }));
    const mark = () => screen.queryByRole("img", { name: translate("common.here") });
    // 標高12〜31.6mの1/4の高さ（線の上下の余白12・92の間の80の1/4だけ下端から上がる）。
    expect(mark()!.style.top).toBe("72%");

    rerender(profileElement({ riding: true, progressKm: 1.5 }));
    expect(mark()).toBeNull();
  });

  it("置いた経由地を、標高の図の番号の印に出す", () => {
    render(profileElement({ waypointKms: [0.5, 1.5] }));
    expect(
      screen.getAllByRole("img", { name: new RegExp(`^${pinMarkName("waypoint")}`) }).map((mark) => mark.textContent),
    ).toEqual(["1", "2"]);
  });

  it("走行中の図をなぞって地点を選ぶと、見出しの右に「区間を地図に表示」を出す", () => {
    // 選択はページが持つので、選んだ地点を図へ戻す。
    function Profile() {
      const [selected, setSelected] = useState<SelectedRouteSegment | null>(null);
      return profileElement({
        selected,
        onSelect: setSelected,
        segmentOnMap: { outside: false, onShow: vi.fn() },
        progressKm: 1.5,
        riding: true,
      });
    }
    render(<Profile />);
    expect(screen.queryByRole("button", { name: translate("route.segment.showOnMap") })).toBeNull();
    const slider = screen.getByRole("slider");
    vi.spyOn(slider, "getBoundingClientRect").mockReturnValue({ left: 0, width: 200 } as DOMRect);
    // 横幅200pxのうち25px＝2kmの物差しで0.25km地点。
    fireEvent.pointerDown(slider, { pointerId: 1, clientX: 25, buttons: 1 });
    fireEvent.pointerUp(slider, { pointerId: 1, clientX: 25 });

    expect(screen.getByRole("button", { name: translate("route.segment.showOnMap") })).toBeInTheDocument();
  });
});

describe("RouteProfile の横軸を広げる操作", () => {
  // 東へ1kmずつ進む10区間（10km）。グラフも全体の帯も横幅200pxで、1pxが全体の表示で50m。
  const TEN = Array.from({ length: 10 }, (_, index) =>
    makeRouteSegment({
      distance_km: 1,
      start_latitude: 35,
      start_longitude: 139 + index * 0.01,
      end_latitude: 35,
      end_longitude: 139 + (index + 1) * 0.01,
    }),
  );
  const SHOW_WHOLE = translate("route.profile.showWhole");

  beforeEach(() => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 200, 50));
  });
  afterEach(() => vi.restoreAllMocks());

  /** 距離の目盛りの左端と右端の札。 */
  const axisEnds = (container: HTMLElement) => {
    const labels = [...container.querySelector("[data-profile-axis]")!.children].map((label) => label.textContent);
    return [labels[0], labels[labels.length - 1]];
  };
  const overview = (container: HTMLElement) => container.querySelector<SVGSVGElement>("[data-profile-overview]");

  /** 図の上で、2本の指を`from`の位置に置いて`to`まで動かし、離す。 */
  function pinch(target: Element, from: [number, number], to: [number, number]) {
    from.forEach((clientX, index) =>
      fireEvent.pointerDown(target, { pointerId: index + 1, pointerType: "touch", clientX, buttons: 1 }),
    );
    to.forEach((clientX, index) =>
      fireEvent.pointerMove(target, { pointerId: index + 1, pointerType: "touch", clientX, buttons: 1 }),
    );
    to.forEach((clientX, index) =>
      fireEvent.pointerUp(target, { pointerId: index + 1, pointerType: "touch", clientX }),
    );
  }

  it("図の上の2本指で広げると、指の下の距離を保って範囲を広げ、範囲の外の経由地を出さず、地点は選ばない。「全体を表示」を1回押すと全体へ戻す", async () => {
    const onSelect = vi.fn();
    const { container } = render(profileElement({ segments: TEN, waypointKms: [1, 5], onSelect }));
    expect(axisEnds(container)).toEqual(["0", "10.0km"]);
    expect(overview(container)).toBeNull();

    // 4km（80px）と6km（120px）に置いた指を、図の両端まで開く。
    pinch(screen.getByRole("slider"), [80, 120], [0, 200]);
    expect(axisEnds(container)).toEqual(["4.0", "6.0km"]);
    expect(overview(container)).not.toBeNull();
    expect(
      screen.getAllByRole("img", { name: new RegExp(`^${pinMarkName("waypoint")}`) }).map((mark) => mark.textContent),
    ).toEqual(["2"]);
    expect(onSelect).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: SHOW_WHOLE }));
    expect(axisEnds(container)).toEqual(["0", "10.0km"]);
    expect(overview(container)).toBeNull();
  });

  it.each([
    { name: "現在地が範囲より手前", progressKm: 1, travelled: [0, 0], ahead: [0, 1000] },
    { name: "現在地が範囲より先", progressKm: 9, travelled: [0, 1000], ahead: [1000, 1000] },
  ])(
    "走行中に広げても、走り終えた所と残りの切り抜きで見ている範囲の全体を描く（$name）",
    ({ progressKm, travelled, ahead }) => {
      const { container } = render(profileElement({ segments: TEN, progressKm, riding: true, onSelect: vi.fn() }));
      pinch(screen.getByRole("slider"), [80, 120], [0, 200]);
      expect(axisEnds(container)).toEqual(["4.0", "6.0km"]);

      // 図ごとの、切り抜きの横の範囲（描画の横座標 0〜1000 の中）。
      const clipSpan = (group: Element) => {
        const id = group.getAttribute("clip-path")!.match(/#([^)]+)/)![1];
        const rect = container.querySelector(`[id="${id}"] rect`)!;
        const x = Number(rect.getAttribute("x"));
        return [x, x + Number(rect.getAttribute("width"))];
      };
      const charts = [...container.querySelectorAll("svg[data-pickable]")];
      expect(charts.length).toBeGreaterThan(0);
      for (const chart of charts) {
        expect(clipSpan(chart.querySelector('[data-progress="travelled"]')!)).toEqual(travelled);
        expect(clipSpan(chart.querySelector('[data-progress="ahead"]')!)).toEqual(ahead);
      }
    },
  );

  it("広げた図を押して離すと、広げた範囲の中の距離の地点を選ぶ", () => {
    const onSelect = vi.fn();
    render(profileElement({ segments: TEN, onSelect }));
    const slider = screen.getByRole("slider");
    pinch(slider, [80, 120], [0, 200]);

    // 4〜6kmの範囲の左から1/4（50px）は4.5km。
    fireEvent.pointerDown(slider, { pointerId: 9, clientX: 50, buttons: 1 });
    fireEvent.pointerUp(slider, { pointerId: 9, clientX: 50 });
    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ segment: TEN[4] }));
  });

  it("地図で選んだ地点が広げた範囲の外なら、範囲の長さを変えずにその地点を真ん中へ送る", () => {
    const { container, rerender } = render(profileElement({ segments: TEN, onSelect: vi.fn() }));
    pinch(screen.getByRole("slider"), [80, 120], [0, 200]);

    // 9区間目の真ん中（8.5km）。
    rerender(
      profileElement({
        segments: TEN,
        onSelect: vi.fn(),
        selected: { segment: TEN[8], latitude: 35, longitude: 139.085 },
      }),
    );
    expect(axisEnds(container)).toEqual(["7.5", "9.5km"]);
  });

  it("Ctrl を押しながらホイールを回すとその位置を中心に広げ、全体の帯をなぞると範囲の長さを変えずに送る", () => {
    const { container } = render(profileElement({ segments: TEN }));
    // 縮める向きのホイールで範囲の長さを約1/5（`Math.exp(-805 × 0.002)`）にする。
    // happy-dom の`WheelEvent`は`ctrlKey`・`clientX`の初期値を受けないので、作った出来事に値を据える。
    const wheel = new WheelEvent("wheel", { deltaY: -805, bubbles: true, cancelable: true });
    Object.defineProperties(wheel, { ctrlKey: { value: true }, clientX: { value: 100 } });
    fireEvent(container.firstElementChild!, wheel);
    expect(axisEnds(container)).toEqual(["4.0", "6.0km"]);

    // 全体の帯の5km（100px。枠の中）をつかんで7km（140px）まで動かす。
    const band = overview(container)!;
    fireEvent.pointerDown(band, { pointerId: 1, clientX: 100, buttons: 1 });
    fireEvent.pointerMove(band, { pointerId: 1, clientX: 140, buttons: 1 });
    fireEvent.pointerUp(band, { pointerId: 1, clientX: 140 });
    expect(axisEnds(container)).toEqual(["6.0", "8.0km"]);
  });
});

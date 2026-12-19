/**
 * `features/route/RouteProfile/RouteProfile.tsx`——道のりのグラフの段（標高・負荷・選んだ道の区分）と、「情報」の一覧、
 * 地点を選んでいる間の「区間を地図に表示」、横軸を広げる操作（2本指・Ctrl とホイール・全体の帯・「全体を表示」）。
 *
 * 差し替えたもの: グラフの実寸（`getBoundingClientRect`。テスト環境は実寸を返さない）。目盛りの段の幅はテスト環境では0で、刻みの札は
 * 出ない（置き方は`distanceTicks.test.ts`）。道の区分の層は画面の設定の応答としてテストが組む
 * （本番の層は管理DBが持つ）。
 *
 * ここで見ないもの: なぞって地点を選ぶ操作の位置の計算・経由地の線と時刻の札の置き方 → `ProfileChart.test.tsx`。
 * 折れ線の点・帯の切れ目・地点の値・凡例の行の計算 → `profileLayers.test.ts`。選んだ情報を覚えること → `useProfileLayers.test.ts`。
 * レンズの段の色そのもの → `lib/mapDisplay/valueScale.test.ts`。
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { pinMarkName } from "@/components/PinMark/PinMark";
import { translate } from "@/i18n/config";
import { costLensColorOf } from "@/lib/mapDisplay/costLensPaint";
import { makeRouteSegment } from "@/testing/routeFixtures";
import {
  CLIMB,
  PAVED,
  PROFILE_COST_CATALOG,
  UNKNOWN,
  openLayers,
  profileElement,
  renderProfile,
  serveProfileCatalog,
  surfaceColor,
} from "@/testing/routeProfile";
import type { SelectedRouteSegment } from "@/types/route";

beforeEach(serveProfileCatalog);

const ELEVATION = translate("route.profile.elevation");
const CHART = translate("route.profile.chart");
const lenses = PROFILE_COST_CATALOG.lenses!;
const ascentLens = PROFILE_COST_CATALOG.axes.find((axis) => axis.axisId === "ascent")!;

/** 負荷の段の帯の塗り（区間の順）。 */
const burdenFills = (container: HTMLElement) => {
  const chart = [...container.querySelectorAll("svg")].find((svg) =>
    svg.parentElement?.previousElementSibling?.textContent?.startsWith(translate("route.figures.burden")),
  )!;
  return [...chart.querySelectorAll("rect")].map((rect) => rect.getAttribute("fill"));
};

describe("RouteProfile", () => {
  it.each([
    { lens: "unselected" as const, name: lenses.totalLens.label, paint: lenses.totalLens, key: "total" },
    { lens: "ascent", name: ascentLens.label, paint: ascentLens, key: "ascent" },
  ])(
    "負荷の段は、地図で選んだ色分け（$lens）の名前を見出しに出し、区間ごとに地図と同じ段の色で塗る（値の無い区間は値なしの色）",
    ({ lens, name, paint, key }) => {
      const { container } = render(profileElement({ lens }));
      expect(screen.getByText(name)).toBeInTheDocument();
      const colorOf = costLensColorOf(paint, "light");
      expect(burdenFills(container)).toEqual([colorOf(CLIMB.lens_seconds_per_km![key]), colorOf(null)]);
      // 段の境目を挟む2つの区間は別の色になる（同じ色なら塗り分けを見ていない）。
      expect(new Set(burdenFills(container)).size).toBe(2);
    },
  );

  it("標高の段は線と最高・最低の目盛りを出し、「情報」の一覧で標高を外すと、標高の図を消して負荷の帯を名前のある図にする", async () => {
    const { toggle, rerender } = renderProfile();
    expect(screen.getByRole("img", { name: CHART }).querySelectorAll("polyline")).toHaveLength(1);
    // 標高12〜31.6mの最高・最低を、線の上下の余白（12と92）の高さに置く。
    expect(screen.getByText("32m").style.top).toBe("12%");
    expect(screen.getByText("12m").style.top).toBe("92%");

    await openLayers();
    const elevation = within(screen.getByRole("dialog")).getByRole("checkbox", { name: ELEVATION });
    expect(elevation).toBeChecked();
    await userEvent.click(elevation);
    expect(toggle).toHaveBeenCalledWith("elevation");
    await userEvent.keyboard("{Escape}");

    rerender(profileElement({ layers: { ids: [], avoidance: { levels: [], rows: [] }, toggle } }));
    const chart = screen.getByRole("img", { name: CHART });
    expect(chart.querySelector("polyline")).toBeNull();
    expect(chart.querySelectorAll("rect")).toHaveLength(2);
    expect(screen.queryByText("32m")).toBeNull();
  });

  it("選んだ道の区分は1つにつき1段の帯を地図と同じ色で出し、帯に現れた区分の凡例を「情報」の一覧の行に出す", async () => {
    const paved = {
      ...CLIMB,
      road_classes: { surface: [{ distance_km: 1, value: "paved" }], tunnel: [{ distance_km: 1, value: "tunnel" }] },
    };
    const gravel = {
      ...UNKNOWN,
      road_classes: { surface: [{ distance_km: 1, value: "gravel" }], tunnel: [{ distance_km: 1, value: null }] },
    };
    const { container } = render(
      profileElement({
        segments: [paved, gravel],
        layers: { ids: ["surface", "tunnel"], avoidance: { levels: [], rows: [] }, toggle: vi.fn() },
      }),
    );
    // 道の層は画面の設定が届いてから出る。
    const surfaceBand = await waitFor(() => {
      const band = container.querySelector('[data-layer="surface"]');
      expect(band).not.toBeNull();
      return band!;
    });
    expect([...surfaceBand.querySelectorAll("rect")].map((rect) => rect.getAttribute("fill"))).toEqual([
      surfaceColor("paved"),
      surfaceColor("gravel"),
    ]);
    expect(container.querySelectorAll('[data-layer="tunnel"] rect')).toHaveLength(2);

    await openLayers();
    expect(
      within(screen.getByRole("list", { name: translate("route.profile.legend", { layer: "路面の種類" }) }))
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["舗装", "砂利・未舗装"]);
  });

  it("走行中の現在地の印は、標高の線のその地点の高さに置き、その地点に標高が無ければ出さない", () => {
    const { rerender } = renderProfile({ riding: true, progressKm: 0.25 });
    const mark = () => screen.queryByRole("img", { name: translate("common.here") });
    // 標高12〜31.6mの1/4の高さ（線の上下の余白12・92の間の80の1/4だけ下端から上がる）。
    expect(mark()!.style.top).toBe("72%");

    rerender(profileElement({ riding: true, progressKm: 1.5 }));
    expect(mark()).toBeNull();
  });

  it("置いた経由地を、標高の図の番号の印に出す", () => {
    renderProfile({ waypointKms: [0.5, 1.5] });
    expect(
      screen.getAllByRole("img", { name: new RegExp(`^${pinMarkName("waypoint")}`) }).map((mark) => mark.textContent),
    ).toEqual(["1", "2"]);
  });

  it.each([{ riding: false }, { riding: true }])(
    "走行中（$riding）の図をなぞって地点を選ぶと、標高の見出しの右に「区間を地図に表示」を出す",
    ({ riding }) => {
      // 選択はページが持つので、選んだ地点を図へ戻す。
      function Profile() {
        const [selected, setSelected] = useState<SelectedRouteSegment | null>(null);
        return profileElement({
          segments: [PAVED, UNKNOWN],
          selected,
          onSelect: setSelected,
          segmentOnMap: { outside: false, onShow: vi.fn() },
          progressKm: riding ? 1.5 : null,
          riding,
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
    },
  );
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
    const { container } = render(profileElement({ segments: TEN, scaleKm: 10, waypointKms: [1, 5], onSelect }));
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
      const { container } = render(
        profileElement({ segments: TEN, scaleKm: 10, progressKm, riding: true, onSelect: vi.fn() }),
      );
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
    render(profileElement({ segments: TEN, scaleKm: 10, onSelect }));
    const slider = screen.getByRole("slider");
    pinch(slider, [80, 120], [0, 200]);

    // 4〜6kmの範囲の左から1/4（50px）は4.5km。
    fireEvent.pointerDown(slider, { pointerId: 9, clientX: 50, buttons: 1 });
    fireEvent.pointerUp(slider, { pointerId: 9, clientX: 50 });
    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ segment: TEN[4] }));
  });

  it("地図で選んだ地点が広げた範囲の外なら、範囲の長さを変えずにその地点を真ん中へ送る", () => {
    const { container, rerender } = render(profileElement({ segments: TEN, scaleKm: 10, onSelect: vi.fn() }));
    pinch(screen.getByRole("slider"), [80, 120], [0, 200]);

    // 9区間目の真ん中（8.5km）。
    rerender(
      profileElement({
        segments: TEN,
        scaleKm: 10,
        onSelect: vi.fn(),
        selected: { segment: TEN[8], latitude: 35, longitude: 139.085 },
      }),
    );
    expect(axisEnds(container)).toEqual(["7.5", "9.5km"]);
  });

  it("Ctrl を押しながらホイールを回すとその位置を中心に広げ、全体の帯をなぞると範囲の長さを変えずに送る", () => {
    const { container } = render(profileElement({ segments: TEN, scaleKm: 10 }));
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

/**
 * `features/route/ProfileChart/ProfileChart.tsx`——道のりに沿った図の枠（道のりのグラフの段ごとの図が中身を差し込む）。
 *
 * 見るもの: 長さのある区間が無ければ何も描かないこと、走行中の現在地の印（縦の位置を渡したときの横の位置）と、始点からそこまで中身の色を抜いた薄め（候補の終わりより先は
 * 終わりに寄せる）、経由地の縦の線と番号の印（走り終えた経由地は薄める）、選ばれた区間の帯とスライダーとしての値、キーボード（矢印・Home・End）と1本の指（マウス）で横になぞる・
 * 押して離す操作で選ぶ区間と地点、押しただけ・ボタンを押していない動き・縦に動き出した操作・2本目の指が加わった操作では
 * 選ばないこと、選んだ地点の線（図で選んでも地図で押しても、選んだ地点を区間の道なりに当てた所）、選ぶ受け口が無ければ見るだけの図にすること、読み上げない図（下の段の帯）は名前も役割も持たずに、なぞる操作で選ぶこと。
 *
 * ここで見ないもの: 図の中身（標高の線・帯の塗り・現在地の印の高さ） → `RouteProfile.test.tsx`。
 * 区間の中の割合から地点を引く計算（道なりの形の上） → `lib/routeDistance.ts`。
 *
 * 差し替えたもの: グラフの実寸（`getBoundingClientRect`。テスト環境は実寸を返さない）。
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { translate } from "@/i18n/config";
import { pinMarkName } from "@/components/PinMark/PinMark";
import { makeRouteSegment } from "@/testing/routeFixtures";
import { mapDisplay } from "@/types/generated/mapDisplay";
import palette from "@/types/generated/palette.json";
import type { RouteSegmentDetail, SelectedRouteSegment } from "@/types/route";
import ProfileChart from "./ProfileChart";
import type { ProfileWaypoint } from "./ProfileMarks";
import { useProfileScale } from "./profileScale";

/** 選んだ区間の帯（調べている所の色で塗る）。 */
const selectedBand = (slider: Element | null) =>
  slider?.querySelector(`rect[fill="${palette.semantic.inspected}"]`) ?? null;

// 北緯35度の上を東へ1kmずつ進む2区間（道なりの形は持たず、始点と終点を結ぶ直線の上で地点を引く）。
const FIRST = makeRouteSegment({
  distance_km: 1,
  start_latitude: 35,
  start_longitude: 139,
  end_latitude: 35,
  end_longitude: 139.01,
});
const MISSING = makeRouteSegment({
  distance_km: 1,
  start_latitude: 35,
  start_longitude: 139.01,
  end_latitude: 35,
  end_longitude: 139.02,
});
const LABEL = "道のりの図";

type Props = {
  segments: RouteSegmentDetail[];
  scaleKm: number;
  selected: SelectedRouteSegment | null;
  onSelect?: (selection: SelectedRouteSegment) => void;
  riding?: boolean;
  progressKm?: number | null;
  waypoints?: readonly ProfileWaypoint[];
  decorative?: boolean;
  children?: ReactNode;
};

/** 物差しを`useProfileScale`で組んで、枠を描く（中身は渡したものだけ）。 */
function Chart({
  segments,
  scaleKm,
  selected,
  onSelect,
  riding,
  progressKm = null,
  waypoints = [],
  decorative,
  children = null,
}: Props) {
  const scale = useProfileScale(segments, scaleKm, null);
  return (
    <ProfileChart
      scale={scale}
      label={LABEL}
      height="4rem"
      decorative={decorative}
      usage="なぞると地点を選ぶ"
      selected={selected}
      onSelect={onSelect}
      progressKm={progressKm}
      progressMarkY={50}
      waypoints={waypoints}
      riding={riding}
    >
      {children}
    </ProfileChart>
  );
}

function chartProps(props: Partial<Props> = {}): Props {
  return { segments: [FIRST, MISSING], scaleKm: 2, selected: null, onSelect: vi.fn(), ...props };
}

function renderProfile(props: Partial<Props> = {}) {
  const all = chartProps(props);
  const view = render(<Chart {...all} />);
  return {
    ...view,
    onSelect: all.onSelect as ReturnType<typeof vi.fn>,
    slider: within(view.container).queryByRole("slider"),
  };
}

function selection(segment: RouteSegmentDetail): SelectedRouteSegment {
  return { segment, latitude: segment.start_latitude, longitude: segment.start_longitude };
}

/** 地点を選んだ操作で上がった区間と、その地点の経度。 */
function lastSelection(onSelect: ReturnType<typeof vi.fn>): { segment: RouteSegmentDetail; longitude: number } {
  const [selected] = onSelect.mock.lastCall as [SelectedRouteSegment];
  expect(selected.latitude).toBeCloseTo(35, 9);
  return { segment: selected.segment, longitude: selected.longitude };
}

/** グラフの実寸を、左端100px・幅200pxにする。 */
function layOut(slider: Element) {
  vi.spyOn(slider, "getBoundingClientRect").mockReturnValue({ left: 100, width: 200 } as DOMRect);
}

describe("ProfileChart", () => {
  it("長さのある区間が無ければ何も描かない", () => {
    expect(renderProfile({ segments: [] }).container).toBeEmptyDOMElement();
  });

  it("走行中は、始点から現在地まで中身の色を抜いて薄め、残りは元の色で描き、現在地の距離に印を置く。候補の終わりより先は終わりに寄せ、無ければ描かない", () => {
    const content = <path d="M0 0H1000V100H0Z" />;
    const { container, rerender } = renderProfile({ scaleKm: 4, progressKm: 0.5, children: content });
    const progress = () => {
      const travelled = container.querySelector('[data-progress="travelled"]');
      const ahead = container.querySelector('[data-progress="ahead"]');
      const clipWidth = (group: Element | null) => {
        const id = group?.getAttribute("clip-path")?.match(/#([^)]+)/)?.[1];
        return id === undefined ? null : container.querySelector(`[id="${id}"] rect`)?.getAttribute("width");
      };
      const filterId = travelled?.getAttribute("filter")?.match(/#([^)]+)/)?.[1];
      const mark = screen.queryByRole("img", { name: translate("common.here") });
      return {
        travelledWidth: clipWidth(travelled),
        travelledOpacity: travelled?.getAttribute("opacity") ?? null,
        travelledSaturate:
          filterId === undefined
            ? null
            : (container.querySelector(`[id="${filterId}"] feColorMatrix`)?.getAttribute("values") ?? null),
        travelledPaths: travelled?.querySelectorAll("path").length ?? 0,
        aheadPaths: ahead?.querySelectorAll("path").length ?? 0,
        aheadFilter: ahead?.getAttribute("filter") ?? null,
        markLeft: mark === null ? null : mark.style.getPropertyValue("--at"),
      };
    };
    expect(progress()).toEqual({
      travelledWidth: "125",
      travelledOpacity: String(mapDisplay.route.opacities.travelled),
      travelledSaturate: "0",
      travelledPaths: 1,
      aheadPaths: 1,
      aheadFilter: null,
      markLeft: "12.5%",
    });

    rerender(<Chart {...chartProps({ scaleKm: 4, progressKm: 3, children: content })} />);
    expect(progress()).toMatchObject({ travelledWidth: "500", markLeft: "50%" });

    rerender(<Chart {...chartProps({ scaleKm: 4, progressKm: null, children: content })} />);
    expect(progress()).toMatchObject({ travelledWidth: null, aheadPaths: 0, markLeft: null });
    expect(container.querySelectorAll("path")).toHaveLength(1);
  });

  it("経由地を通る所に縦の線と地図のピンと同じ番号の印を出し、走行中は走り終えた経由地を薄める", () => {
    const { container } = renderProfile({
      waypoints: [
        { km: 0.5, arrivalAt: null },
        { km: 1.5, arrivalAt: null },
      ],
      progressKm: 1,
    });
    const marks = screen.getAllByRole("img", { name: new RegExp(`^${pinMarkName("waypoint")}`) }).map((mark) => ({
      name: mark.getAttribute("aria-label"),
      number: mark.textContent,
      left: mark.style.getPropertyValue("--at"),
      opacity: mark.style.opacity,
    }));

    expect(marks).toEqual([
      {
        name: translate("route.profileChart.waypoint", { name: pinMarkName("waypoint", "1"), km: "0.5" }),
        number: "1",
        left: "25%",
        opacity: String(mapDisplay.route.opacities.travelled),
      },
      {
        name: translate("route.profileChart.waypoint", { name: pinMarkName("waypoint", "2"), km: "1.5" }),
        number: "2",
        left: "75%",
        opacity: "",
      },
    ]);
    expect([...container.querySelectorAll("[data-waypoint]")].map((line) => line.getAttribute("x1"))).toEqual([
      "250",
      "750",
    ]);
  });

  it("読み上げない図は名前も役割も持たないが、押して離すとその地点を選ぶ", () => {
    const { container, onSelect } = renderProfile({ decorative: true });
    expect(within(container).queryByRole("slider")).toBeNull();
    expect(within(container).queryByRole("img", { name: LABEL })).toBeNull();
    const chart = container.querySelector("svg")!;
    layOut(chart);
    fireEvent.pointerDown(chart, { pointerId: 1, clientX: 250, buttons: 1 });
    fireEvent.pointerUp(chart, { pointerId: 1, clientX: 250 });
    expect(lastSelection(onSelect).segment).toBe(MISSING);
  });

  it("スライダーの値は、選ばれた区間の始まりの距離（選ばれていなければ0）", () => {
    const { slider, rerender } = renderProfile();
    expect(slider).toHaveAttribute("aria-valuemin", "0");
    expect(slider).toHaveAttribute("aria-valuemax", "2");
    expect(slider).toHaveAttribute("aria-valuenow", "0");
    expect(slider).toHaveAttribute("aria-valuetext", translate("route.profileChart.position", { km: "0.0" }));
    expect(selectedBand(slider)).toBeNull();

    rerender(<Chart {...chartProps({ selected: selection(MISSING) })} />);
    expect(slider).toHaveAttribute("aria-valuenow", "1");
    expect(slider).toHaveAttribute("aria-valuetext", translate("route.profileChart.position", { km: "1.0" }));
    expect(selectedBand(slider)).toHaveAttribute("x", "500");
    expect(selectedBand(slider)).toHaveAttribute("width", "500");
  });

  it("Home・Endで道のりの始点・終点を選び、矢印・Home・End以外のキーでは選ばない", () => {
    const { slider, onSelect } = renderProfile();
    fireEvent.keyDown(slider!, { key: "Enter" });
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.keyDown(slider!, { key: "End" });
    expect(lastSelection(onSelect)).toEqual({ segment: MISSING, longitude: 139.02 });
    fireEvent.keyDown(slider!, { key: "Home" });
    expect(lastSelection(onSelect)).toEqual({ segment: FIRST, longitude: 139 });
  });

  it("矢印は選ばれた区間の始まりから全長の1%ずつ動き、始点より手前へは出ない", () => {
    const { slider, onSelect } = renderProfile({ selected: selection(MISSING) });
    fireEvent.keyDown(slider!, { key: "ArrowRight" });
    const right = lastSelection(onSelect);
    expect(right.segment).toBe(MISSING);
    // 1km地点から0.02km進む = 2つ目の区間の2%。
    expect(right.longitude).toBeCloseTo(139.0102, 9);

    const fresh = renderProfile();
    fireEvent.keyDown(fresh.slider!, { key: "ArrowLeft" });
    expect(lastSelection(fresh.onSelect)).toEqual({ segment: FIRST, longitude: 139 });
  });

  it("選ばれた区間が短くても、帯は見える幅で描く", () => {
    const short = makeRouteSegment({ ...FIRST, distance_km: 0.001 });
    const { slider } = renderProfile({ segments: [short, MISSING], selected: selection(short) });
    expect(slider?.querySelector(`rect[fill="${palette.semantic.inspected}"]`)).toHaveAttribute("width", "2");
  });

  it("横軸が候補より長いとき、候補の終わりより右を押すと終点を選び、線も終点に引く", () => {
    const { slider, onSelect, rerender } = renderProfile({ scaleKm: 4 });
    layOut(slider!);
    // 横幅200pxのうち150px＝4kmの物差しで3km地点（候補は2kmで終わる）。
    fireEvent.pointerDown(slider!, { pointerId: 1, clientX: 250, buttons: 1 });
    fireEvent.pointerUp(slider!, { pointerId: 1, clientX: 250 });
    expect(lastSelection(onSelect)).toEqual({ segment: MISSING, longitude: 139.02 });

    const [chosen] = onSelect.mock.lastCall as [SelectedRouteSegment];
    rerender(<Chart {...chartProps({ scaleKm: 4, selected: chosen })} />);
    expect(slider?.querySelector("line")).toHaveAttribute("x1", "500");
    expect(slider).toHaveAttribute("aria-valuenow", "2");
  });

  it("図で動かしていない地点（地図で押した所）でも、選ばれた区間の選んだ地点に線を引く", () => {
    const { slider, rerender } = renderProfile();
    fireEvent.keyDown(slider!, { key: "End" });
    // 地図で前の区間の始まりから0.3km東を押した。
    rerender(<Chart {...chartProps({ selected: { segment: FIRST, latitude: 35, longitude: 139.003 } })} />);
    expect(slider?.querySelector("line")).not.toBeNull();
    expect(slider).toHaveAttribute("aria-valuenow", "0.3");
  });

  it("選ぶ受け口が無ければ、押せない（選べると読み上げず、キーでも移れない）見るだけの図として描く", () => {
    const { container } = render(<Chart {...chartProps({ onSelect: undefined })} />);
    expect(within(container).queryByRole("slider")).toBeNull();
    expect(within(container).getByRole("img", { name: LABEL })).not.toHaveAttribute("tabindex");
  });

  it("押したまま横へ動かすとその地点を選び、離した地点も選ぶ。ボタンを押していない動きでは選ばない", () => {
    const { slider, onSelect } = renderProfile();
    layOut(slider!);
    fireEvent.pointerMove(slider!, { pointerId: 1, clientX: 150, buttons: 0 });
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.pointerDown(slider!, { pointerId: 1, clientX: 140, clientY: 10, buttons: 1 });
    fireEvent.pointerMove(slider!, { pointerId: 1, clientX: 150, clientY: 12, buttons: 1 });
    expect(lastSelection(onSelect).segment).toBe(FIRST);
    expect(lastSelection(onSelect).longitude).toBeCloseTo(139.005, 9);

    fireEvent.pointerUp(slider!, { pointerId: 1, clientX: 250 });
    expect(lastSelection(onSelect).segment).toBe(MISSING);
    expect(lastSelection(onSelect).longitude).toBeCloseTo(139.015, 9);
  });

  it("縦に動き出した操作（板のスクロール）は、そのあと横へ動かしても離しても選ばない", () => {
    const { slider, onSelect } = renderProfile();
    layOut(slider!);
    fireEvent.pointerDown(slider!, { pointerId: 1, clientX: 150, clientY: 10, buttons: 1 });
    fireEvent.pointerMove(slider!, { pointerId: 1, clientX: 152, clientY: 30, buttons: 1 });
    fireEvent.pointerMove(slider!, { pointerId: 1, clientX: 250, clientY: 30, buttons: 1 });
    fireEvent.pointerUp(slider!, { pointerId: 1, clientX: 250, clientY: 30 });
    expect(onSelect).not.toHaveBeenCalled();

    // 指が離れたあとの操作は、また向きを決め直す。
    fireEvent.pointerDown(slider!, { pointerId: 2, clientX: 150, clientY: 10, buttons: 1 });
    fireEvent.pointerUp(slider!, { pointerId: 2, clientX: 150, clientY: 10 });
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("グラフの上で2本目の指が加わった操作は、全部の指が離れるまで選ばない", () => {
    const { slider, onSelect } = renderProfile();
    layOut(slider!);
    fireEvent.pointerDown(slider!, { pointerId: 1, clientX: 150, buttons: 1 });
    fireEvent.pointerDown(slider!, { pointerId: 2, clientX: 200, buttons: 1 });
    fireEvent.pointerMove(slider!, { pointerId: 1, clientX: 160, buttons: 1 });
    fireEvent.pointerUp(slider!, { pointerId: 1, clientX: 160 });
    fireEvent.pointerUp(slider!, { pointerId: 2, clientX: 200 });
    expect(onSelect).not.toHaveBeenCalled();

    // 指が全部離れたあとの1本の指の操作は、また選べる。
    fireEvent.pointerDown(slider!, { pointerId: 3, clientX: 150, buttons: 1 });
    fireEvent.pointerUp(slider!, { pointerId: 3, clientX: 150 });
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("2本目の指がグラフの外に触れても、その操作では選ばない", () => {
    const { slider, onSelect } = renderProfile();
    layOut(slider!);
    fireEvent.pointerDown(slider!, { pointerId: 1, clientX: 150, buttons: 1 });
    fireEvent.pointerDown(document.body, { pointerId: 2, buttons: 1 });
    fireEvent.pointerMove(slider!, { pointerId: 1, clientX: 160, buttons: 1 });
    fireEvent.pointerUp(slider!, { pointerId: 1, clientX: 160 });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("取り消された指は数えず、そのあとの1本の指の操作で選べる", () => {
    const { slider, onSelect } = renderProfile();
    layOut(slider!);
    fireEvent.pointerDown(slider!, { pointerId: 1, clientX: 150, buttons: 1 });
    fireEvent.pointerDown(slider!, { pointerId: 2, clientX: 200, buttons: 1 });
    fireEvent.pointerCancel(slider!, { pointerId: 1 });
    fireEvent.pointerCancel(slider!, { pointerId: 2 });
    fireEvent.pointerDown(slider!, { pointerId: 3, clientX: 150, buttons: 1 });
    fireEvent.pointerUp(slider!, { pointerId: 3, clientX: 150 });
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});

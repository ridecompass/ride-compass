/**
 * `features/route/RouteProfile/RouteProfile.tsx`——道のりのグラフの段（標高・負荷・選んだ道の区分）と、「情報」の一覧、
 * 地点を選んでいる間の「区間を地図に表示」。
 *
 * 差し替えたもの: グラフの実寸（`getBoundingClientRect`。テスト環境は実寸を返さない）。道の区分の層は画面の設定の応答としてテストが組む
 * （本番の層は管理DBが持つ）。
 *
 * ここで見ないもの: なぞって地点を選ぶ操作の位置の計算・経由地の線と時刻の札の置き方 → `ProfileChart.test.tsx`。
 * 折れ線の点・帯の切れ目・地点の値・凡例の行の計算 → `profileLayers.test.ts`。選んだ情報を覚えること → `useProfileLayers.test.ts`。
 * レンズの段の色そのもの → `lib/mapDisplay/valueScale.test.ts`。
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { pinMarkName } from "@/components/PinMark/PinMark";
import { translate } from "@/i18n/config";
import { costLensColorOf } from "@/lib/mapDisplay/costLensPaint";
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

    rerender(profileElement({ layers: { ids: [], toggle } }));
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
      profileElement({ segments: [paved, gravel], layers: { ids: ["surface", "tunnel"], toggle: vi.fn() } }),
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

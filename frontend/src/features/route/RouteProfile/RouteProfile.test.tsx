/**
 * `features/route/RouteProfile/RouteProfile.tsx`——道のりのグラフの「重ねる情報」「負荷の色分け」のタブと、
 * 地点を選んでいる間の「区間を地図に表示」。
 *
 * 差し替えたもの: グラフの実寸（`getBoundingClientRect`。テスト環境は実寸を返さない）。道の区分の層は画面の設定の応答としてテストが組む
 * （本番の層は管理DBが持つ）。
 *
 * ここで見ないもの: 「重ねる情報」の図の折れ線・帯・現在地の印・値の目盛りと、出す情報の一覧 → `RouteProfile.layers.test.tsx`。
 * 負荷の塗り → `DifficultyProfile.test.tsx`。なぞって地点を選ぶ操作・経由地の線と印の置き方 → `ProfileChart.test.tsx`。
 * タブの絵と読み上げの名前——分かれ目の無いマークアップ。走行中の文字の大きさ——クラスの宣言で、テスト環境は Tailwind の規則を作らない。地点・選んだ区間の値と行の計算 → `profileLayers.test.ts`。
 */
import { translate } from "@/i18n/config";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { makeRouteSegment, penaltyFields } from "@/testing/routeFixtures";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  PAVED,
  PROFILE_COST_CATALOG,
  UNKNOWN,
  openLayers,
  profileElement,
  renderProfile,
  serveProfileCatalog,
} from "@/testing/routeProfile";
import { pinMarkName } from "@/components/PinMark/PinMark";
import type { SelectedRouteSegment } from "@/types/route";

beforeEach(serveProfileCatalog);

const LENS_CHART = translate("route.difficulty.chart");

describe("RouteProfile", () => {
  it.each([{ riding: false }, { riding: true }])(
    "結果も走行中（$riding）も、はじめは「負荷の色分け」で、負荷の大きい2つを積む。「グラフに表示する負荷」の一覧は軸ごとに負荷の分と事実を並べ、チェックで積む軸を足し・外して端末に覚え、避ける道で上乗せした分は行に出さない",
    async ({ riding }) => {
      window.localStorage.clear();
      const catalog = {
        ...PROFILE_COST_CATALOG,
        axes: [
          ...PROFILE_COST_CATALOG.axes,
          { axisId: "stopping", label: "停止", iconId: "" },
          { axisId: "friction", label: "路面の抵抗", iconId: "" },
        ],
        axisColors: { ...PROFILE_COST_CATALOG.axisColors, stopping: "rgb(1, 2, 3)", friction: "rgb(4, 5, 6)" },
      };
      const segment = makeRouteSegment({
        distance_km: 1,
        ...penaltyFields({ ascent: 40, vibration: 10, stopping: 25 }, 1),
      });
      const element = () =>
        profileElement({
          segments: [segment],
          scaleKm: 1,
          catalog,
          penalty: {
            axis_seconds: { ascent: 300, vibration: 60, stopping: 120 },
            preferred_seconds: 0,
            avoided_seconds: 120,
            turn_penalty_seconds: 0,
            total_seconds: 600,
          },
          // 区分の事実は値を持たず、区分の名前だけを出す。
          facts: {
            ascent: { label: "登り", value: 240, unit: "m" },
            vibration: { label: "砂利", value: null, unit: "" },
          },
          riding,
        });
      const { unmount } = render(element());
      expect(screen.getByRole("tab", { name: translate("common.burdenPaint") })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      // 結果の図は選んでいる「負荷で色分け」のタブをもう一度押して、走行中の図は右上のボタンで一覧を開く。
      const openList = () =>
        userEvent.click(
          riding
            ? screen.getByRole("button", { name: translate("route.profile.lensPicker") })
            : screen.getByRole("tab", { name: translate("common.burdenPaint") }),
        );
      const rows = () =>
        within(within(screen.getByRole("dialog")).getByRole("list", { name: translate("route.profile.lensPicker") }))
          .getAllByRole("listitem")
          .map((row) => [row.textContent, within(row).queryByRole("checkbox")?.getAttribute("aria-checked") ?? null]);
      const fills = () =>
        [...screen.getByRole("img", { name: LENS_CHART }).querySelectorAll("path[fill]")].map((path) =>
          path.getAttribute("fill"),
        );

      await openList();
      expect(rows()).toEqual([
        ["登坂+5分登り 240m", "true"],
        ["振動+1分砂利", "false"],
        ["停止+2分", "true"],
      ]);
      expect(fills()).toEqual([catalog.axisColors.ascent, catalog.axisColors.stopping]);

      await userEvent.click(screen.getByRole("checkbox", { name: "振動" }));
      await userEvent.click(screen.getByRole("checkbox", { name: "登坂" }));
      expect(fills()).toEqual([catalog.axisColors.vibration, catalog.axisColors.stopping]);

      unmount();
      render(element());
      await openList();
      expect(rows().map(([, checked]) => checked)).toEqual(["false", "true", "true"]);
    },
  );

  it("両方のタブで、置いた経由地を図の番号の印に出す", async () => {
    renderProfile({ waypointKms: [0.5, 1.5] });
    const numbers = () =>
      screen.getAllByRole("img", { name: new RegExp(`^${pinMarkName("waypoint")}`) }).map((mark) => mark.textContent);

    expect(numbers()).toEqual(["1", "2"]);
    await openLayers();
    expect(numbers()).toEqual(["1", "2"]);
  });

  it.each([
    { riding: true, tab: translate("common.burdenPaint") },
    { riding: false, tab: translate("route.profile.layerPicker") },
  ])(
    "走行中（$riding）の「$tab」の図をなぞって地点を選ぶと、右上に「区間を地図に表示」を出す",
    async ({ riding, tab }) => {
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
      await userEvent.click(screen.getByRole("tab", { name: tab }));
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

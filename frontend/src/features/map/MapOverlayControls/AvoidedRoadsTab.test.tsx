/**
 * `MapOverlayControls/AvoidedRoadsTab.tsx`——「地図に表示する情報」の「避ける道」のタブ。
 *
 * 見るもの: 塗れる行（選べる行で、段が色を持つ）だけがチェックを持ち、見出しのチェックがその見出しの塗れる行をまとめて入れ外しすること。
 * 塗っている行は、段を変えて避ける段でなくなっても並べ続けること。
 * 拡大が足りず塗れない間は、チェックを拡大の印にすること。
 *
 * ここで見ないもの: 避ける段だけを並べる絞り込み・チェックした道を地図に塗ること・道路タブとの行き来 → `app/page.test.tsx`。
 * どの段が避ける段か → `lib/roadAvoidance.ts: avoidsRoad`（ページのテストで通す）。
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { translate } from "@/i18n/config";
import { AVOIDANCE_LEVELS, avoidanceRow } from "@/testing/clientConfig";
import { ZOOM_TO_SHOW } from "@/testing/zoomToShow";

import AvoidedRoadsTab, { type AvoidedRoads } from "./AvoidedRoadsTab";

const AVOIDANCE: AvoidedRoads["avoidance"] = {
  levels: AVOIDANCE_LEVELS,
  sections: [{ key: "surface", label: "路面" }],
  rows: [
    avoidanceRow("surface.gravel", "surface", { label: "砂利", default: "avoid" }),
    avoidanceRow("surface.dirt", "surface", { label: "土", default: "slight_avoid" }),
    avoidanceRow("surface.closed", "surface", { label: "通行止め", default: "exclude", selectable: false }),
  ],
};

function renderTab(overrides: Partial<AvoidedRoads> = {}) {
  const onShownRowsChange = vi.fn();
  render(
    <AvoidedRoadsTab
      avoidance={AVOIDANCE}
      roadAvoidance={{}}
      shownRows={[]}
      painted={false}
      onShownRowsChange={onShownRowsChange}
      notice={null}
      onZoomToMap={vi.fn()}
      onOpenRoadTab={vi.fn()}
      mapTheme="light"
      {...overrides}
    />,
  );
  return { onShownRowsChange };
}

const toggleAll = () =>
  screen.getByRole("checkbox", { name: translate("map.legend.toggleAllOf", { heading: "路面" }) });

describe("AvoidedRoadsTab", () => {
  it("見出しのチェックは塗れる行をまとめて入れ外しし、選べない行はチェックを持たない", async () => {
    const user = userEvent.setup();
    const { onShownRowsChange } = renderTab({ shownRows: ["surface.gravel"] });
    await user.click(screen.getByRole("button", { name: /^路面/ }));

    expect(screen.getAllByRole("checkbox").map((box) => box.getAttribute("aria-label"))).toEqual([
      translate("map.legend.toggleAllOf", { heading: "路面" }),
      "砂利",
      "土",
    ]);
    expect(toggleAll()).not.toBeChecked();
    await user.click(toggleAll());
    expect(onShownRowsChange).toHaveBeenLastCalledWith(["surface.gravel", "surface.dirt"]);
  });

  it("全部塗っている見出しのチェックを押すと、その見出しの行を全部外す", async () => {
    const user = userEvent.setup();
    const { onShownRowsChange } = renderTab({ shownRows: ["surface.gravel", "surface.dirt", "other"] });

    await user.click(toggleAll());

    expect(onShownRowsChange).toHaveBeenLastCalledWith(["other"]);
  });

  it("塗っている行は、段を変えて避ける段でなくなっても並べ続ける（隠すと外せない）", async () => {
    const user = userEvent.setup();
    renderTab({
      roadAvoidance: { "surface.gravel": "prefer", "surface.dirt": "prefer" },
      shownRows: ["surface.gravel"],
    });
    await user.click(screen.getByRole("button", { name: /^路面/ }));

    expect(screen.getByRole("checkbox", { name: "砂利" })).toBeChecked();
    expect(screen.queryByRole("checkbox", { name: "土" })).toBeNull();
  });

  it("拡大が足りず塗れない間は、見出しと行のチェックを拡大の印にする", async () => {
    const user = userEvent.setup();
    renderTab({ notice: "拡大が足りない" });
    await user.click(screen.getByRole("button", { name: /^路面/ }));

    expect(screen.queryAllByRole("checkbox")).toEqual([]);
    expect(screen.getAllByRole("button", { name: ZOOM_TO_SHOW })).toHaveLength(3);
  });
});

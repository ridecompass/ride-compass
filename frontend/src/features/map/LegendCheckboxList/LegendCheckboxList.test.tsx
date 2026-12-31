import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { roadClass } from "@/testing/clientConfig";
import { ZOOM_TO_SHOW } from "@/testing/zoomToShow";

import LegendCheckboxList from "./LegendCheckboxList";
import { translate } from "@/i18n/config";

const LEGEND = [
  roadClass("a", { label: "舗装", color: "#111111", description: "アスファルトの道" }),
  { key: "b", label: "砂利", color: "#222222", filter: [] },
];

function renderList() {
  const onToggle = vi.fn();
  render(
    <LegendCheckboxList
      legend={LEGEND}
      hiddenKeys={[]}
      onToggle={onToggle}
      onSetHidden={vi.fn()}
      renderSwatch={() => null}
    />,
  );
  return onToggle;
}

describe("LegendCheckboxList（凡例のチェック一覧）", () => {
  it("説明のある行にだけ（i）を出し、押すと行の下に説明が開き、絞り込みは切り替えない", async () => {
    const onToggle = renderList();
    expect(
      screen.queryByRole("button", {
        name: translate("map.legend.descriptionToggle", { label: "砂利", open: "false" }),
      }),
    ).toBeNull();
    expect(screen.queryByText("アスファルトの道")).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: translate("map.legend.descriptionToggle", { label: "舗装", open: "false" }) }),
    );
    expect(screen.getByText("アスファルトの道")).toBeVisible();
    expect(
      screen.getByRole("button", { name: translate("map.legend.descriptionToggle", { label: "舗装", open: "true" }) }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(onToggle).not.toHaveBeenCalled();
    await userEvent.click(
      screen.getByRole("button", { name: translate("map.legend.descriptionToggle", { label: "舗装", open: "true" }) }),
    );
    expect(screen.queryByText("アスファルトの道")).toBeNull();
  });

  const zoomMarkOf = (target: string) =>
    screen
      .getAllByRole("button", { name: ZOOM_TO_SHOW })
      .find((button) => button.getAttribute("aria-description") === target)!;
  const descriptionToggle = () =>
    screen.getByRole("button", { name: translate("map.legend.descriptionToggle", { label: "舗装", open: "false" }) });
  it.each([
    {
      name: "拡大の印にあれば、替わったチェックへ移る",
      zoomBefore: true,
      before: () => zoomMarkOf("砂利"),
      after: () => screen.getByRole("checkbox", { name: "砂利" }),
    },
    {
      name: "チェックにあれば、替わった拡大の印へ移る",
      zoomBefore: false,
      before: () => screen.getByRole("checkbox", { name: "砂利" }),
      after: () => zoomMarkOf("砂利"),
    },
    { name: "ほかにあれば動かない", zoomBefore: true, before: descriptionToggle, after: descriptionToggle },
  ])("拡大率が変わって印とチェックが入れ替わると、焦点は$name", ({ zoomBefore, before, after }) => {
    const props = {
      legend: LEGEND,
      hiddenKeys: [],
      onToggle: vi.fn(),
      onSetHidden: vi.fn(),
      renderSwatch: () => null,
    };
    const zoom = (on: boolean) => <LegendCheckboxList {...props} onZoomToShow={on ? vi.fn() : undefined} />;
    const { rerender } = render(zoom(zoomBefore));
    const focused = before();
    act(() => focused.focus());
    rerender(zoom(!zoomBefore));
    expect(after()).toHaveFocus();
  });
});

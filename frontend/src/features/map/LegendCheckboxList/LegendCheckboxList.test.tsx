import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { roadClass } from "@/testing/clientConfig";

import LegendCheckboxList from "./LegendCheckboxList";
import { translate } from "@/i18n/config";

const LEGEND = [
  roadClass("a", { label: "舗装", color: "#111111", description: "アスファルトの道" }),
  { key: "b", label: "大きい点", color: "#222222", filter: [] },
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
        name: translate("map.legend.descriptionToggle", { label: "大きい点", open: "false" }),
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
});

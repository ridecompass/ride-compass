/**
 * `RouteSettingsPanel/RouteSettingsPanel.tsx`——詳細設定の「負荷」。一番上の総合の行ですべての要因の負荷を数える割合を、その下で費用の軸ごとに
 * 割合の段か無効を選ぶ。
 *
 * 見るもの: 一覧を取れないときの告知と再試行で軸が出ること、総合の行が軸の行より上に割合の段で出て、選ぶと総合の割合を上げること、
 * 書いていない軸は標準を選んだ状態で出し、無効と段を選ぶと、その軸を無効と倍率の片方にだけ置いて上げること、「標準に戻す」が
 * 標準の間は押せず、押すと軸の割合と無効を標準に戻すこと、総合が無効の間は軸の割合が効かないと添えること。選んだ段の丸の色
 * （軸の行は標準より小さい段が通りやすくする向き・大きい段が避ける向きの色、総合の行は小さい段が灰色）。
 *
 * ここで見ないもの: 選んだ割合が生成の要求に載ること → `app/page.test.tsx`。軸の名前・(i)の奥の説明（一覧の値をそのまま描く）。
 * 目盛りの印の形（`RouteSettingsPanel/LevelRow.tsx`が描き、詳細設定の道路と同じ）。
 *
 * 差し替えたもの: 費用の軸の一覧の応答（網の層）。つまみと倍率は親が持つので、テストの包みが上がった値を持ち直して渡す。
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { translate } from "@/i18n/config";
import { inTurn, onBackend, serveCostAxisCatalog } from "@/testing/backendServer";
import { costLevelLabel, TWO_COST_AXES } from "@/testing/costAxes";
import { COST_MULTIPLIER_LEVELS, COST_STRENGTH_LEVELS } from "@/features/route/costPreference";
import type { CostPreference } from "@/types/route";

import RouteSettingsPanel from "./RouteSettingsPanel";
import { DISABLED_LABEL, STANDARD_COST_PREFERENCE } from "@/lib/costPreference";

/** 親の代わりに、上がった値を持ち直して渡す包み。 */
function renderPanel(initial: CostPreference = STANDARD_COST_PREFERENCE) {
  const onCostPreferenceChange = vi.fn<(next: CostPreference) => void>();
  function Parent() {
    const [preference, setPreference] = useState(initial);
    return (
      <RouteSettingsPanel
        costPreference={preference}
        onCostPreferenceChange={(next) => {
          onCostPreferenceChange(next);
          setPreference(next);
        }}
      />
    );
  }
  render(<Parent />);
  return { onCostPreferenceChange };
}

const levelsOf = async (name: string) => within(await screen.findByRole("radiogroup", { name }));
const VIBRATION = translate("route.settings.axisScale", {
  axis: TWO_COST_AXES.axes.find(({ axis_id }) => axis_id === "vibration")!.label,
});
const OVERALL = translate("route.settings.totalScale", { total: TWO_COST_AXES.total_lens.label });
const DISABLED = { name: DISABLED_LABEL };
const RESET = { name: translate("route.settings.reset") };
const axisLevel = (value: number) => ({ name: costLevelLabel(COST_MULTIPLIER_LEVELS, value) });
const strengthLevel = (value: number) => ({ name: costLevelLabel(COST_STRENGTH_LEVELS, value) });

describe("費用の軸の一覧", () => {
  it("取れなければ倍率を変えられないことを知らせ、再試行で取れたら軸ごとの倍率を出す", async () => {
    onBackend("GET", "/api/cost-axes", inTurn(new Response(null, { status: 503 }), Response.json(TWO_COST_AXES)));
    renderPanel();
    await screen.findByRole("status");

    await userEvent.click(screen.getByRole("button", { name: translate("common.retry") }));

    expect(await screen.findByRole("radiogroup", { name: VIBRATION })).toBeInTheDocument();
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("倍率", () => {
  it("書いていない軸は標準を選んだ状態で出し、無効と段を選ぶとその軸を片方にだけ置いて上げる。「標準に戻す」は標準の間は押せず、押すと倍率と無効を戻す", async () => {
    serveCostAxisCatalog();
    const { onCostPreferenceChange } = renderPanel({
      ...STANDARD_COST_PREFERENCE,
      strength: 1.5,
      multipliers: { ascent: 1 },
    });
    const vibration = await levelsOf(VIBRATION);
    expect(vibration.getByRole("radio", axisLevel(1))).toBeChecked();
    expect(screen.getByRole("button", RESET)).toBeDisabled();

    await userEvent.click(vibration.getByRole("radio", DISABLED));
    expect(onCostPreferenceChange).toHaveBeenLastCalledWith({
      ...STANDARD_COST_PREFERENCE,
      strength: 1.5,
      multipliers: { ascent: 1 },
      disabled_axes: ["vibration"],
    });
    await userEvent.click(vibration.getByRole("radio", axisLevel(2)));
    expect(onCostPreferenceChange).toHaveBeenLastCalledWith({
      ...STANDARD_COST_PREFERENCE,
      strength: 1.5,
      multipliers: { ascent: 1, vibration: 2 },
    });
    await userEvent.click(vibration.getByRole("radio", DISABLED));

    await userEvent.click(screen.getByRole("button", RESET));
    expect(onCostPreferenceChange).toHaveBeenLastCalledWith({ ...STANDARD_COST_PREFERENCE, strength: 1.5 });
  });

  it("総合が無効の間は、軸の割合が効かないと添える（軸の割合は選べるまま）", async () => {
    serveCostAxisCatalog();
    renderPanel({ ...STANDARD_COST_PREFERENCE, strength: 0 });
    const vibration = await levelsOf(VIBRATION);
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(vibration.getByRole("radio", DISABLED)).toBeEnabled();
    // どの軸も標準なら、つまみが無効でも戻すものは無い。
    expect(screen.getByRole("button", RESET)).toBeDisabled();
  });

  it("総合の行は軸の行より上に割合の段で出て、選ぶと総合の割合を上げる。軸の行も割合の段で出る", async () => {
    serveCostAxisCatalog();
    const { onCostPreferenceChange } = renderPanel();
    const vibration = await levelsOf(VIBRATION);
    const overall = await levelsOf(OVERALL);
    const names = (group: typeof overall) =>
      group.getAllByRole("radio").map((radio) => radio.getAttribute("aria-label"));
    expect(names(overall)).toEqual(COST_STRENGTH_LEVELS.map(({ label }) => label));
    expect(names(vibration)).toEqual([DISABLED_LABEL, ...COST_MULTIPLIER_LEVELS.map(({ label }) => label)]);
    const [overallGroup, firstAxisGroup] = screen.getAllByRole("radiogroup");
    expect(overallGroup).toHaveAccessibleName(OVERALL);
    expect(firstAxisGroup).not.toHaveAccessibleName(OVERALL);

    await userEvent.click(overall.getByRole("radio", strengthLevel(1.5)));
    expect(onCostPreferenceChange).toHaveBeenLastCalledWith({ ...STANDARD_COST_PREFERENCE, strength: 1.5 });
  });
});

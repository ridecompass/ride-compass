/**
 * `RouteSettingsPanel/HardFilterPanel.tsx`——「道路」タブ。道の区分の行ごとの避け方の選びと、自転車が通れない道の固定の行。
 *
 * 見るもの: 「地図で見る」の下の段の凡例が、地図に塗る段（色を持つ段）だけを並べること。選べない行を既定の段に鍵を付けて並びの先頭に出し、選ぶ操作を持たないこと。行の避け方を
 * 節ごとに畳んで並べ（行の無い節は出さない）、目盛りに行の選べる段だけを置き、選ぶとその行だけを変えた値を上げ、既定から変えた行の数を
 * 畳んだ見出しに出すこと。
 * 見出しの行と全部を既定へ戻す操作を持たないこと。
 *
 * ここで見ないもの: 保存値を読むこと → `features/route/useGenerationConditions.test.ts`。生成の要求へ載せること →
 * `features/route/useRouteGeneration.test.ts`。
 * (i)の奥の文（配られた説明を写すだけ）。
 *
 * 行・段・節は画面の設定が配る（本番の値は管理DBと0次ハードフィルタの宣言が持つ）ので、テストが組む。
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { AVOIDANCE_LEVELS, avoidanceRow } from "@/testing/clientConfig";
import type { RoadAvoidanceOverride, RoadAvoidanceView } from "@/types/route";

import HardFilterPanel from "./HardFilterPanel";

const AVOIDANCE: RoadAvoidanceView = {
  levels: AVOIDANCE_LEVELS,
  sections: [
    { key: "legal", label: "決まり" },
    { key: "surface", label: "路面" },
    { key: "empty", label: "行の無い節" },
    { key: "access", label: "通行" },
  ],
  rows: [
    avoidanceRow("fixed.motorway", "fixed", {
      heading: "legal",
      label: "高速道路",
      default: "exclude",
      selectable: false,
    }),
    avoidanceRow("fixed.closed", "fixed", {
      heading: "legal",
      label: "自転車禁止",
      default: "exclude",
      selectable: false,
    }),
    avoidanceRow("slow.walk", "slow", { heading: "legal", label: "徐行の道", default: "avoid" }),
    avoidanceRow("gravel", "surface", { label: "砂利" }),
    avoidanceRow("unpaved", "surface", { label: "未舗装", default: "avoid" }),
    avoidanceRow("private", "access", { label: "私道", default: "exclude" }),
  ],
};

function renderPanel(roadAvoidance: RoadAvoidanceOverride = {}, avoidance: RoadAvoidanceView = AVOIDANCE) {
  const onRoadAvoidanceChange = vi.fn();
  const view = render(
    <HardFilterPanel
      avoidance={avoidance}
      roadAvoidance={roadAvoidance}
      onRoadAvoidanceChange={onRoadAvoidanceChange}
      roadTabMap={{ on: true, onChange: vi.fn(), notice: null }}
    />,
  );
  return { ...view, onRoadAvoidanceChange };
}

const sectionTrigger = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });
const checkedLevel = (row: string) =>
  within(screen.getByRole("radiogroup", { name: `${row}の避け方` })).getByRole("radio", { checked: true });

describe("HardFilterPanel", () => {
  it("段の凡例は、地図に塗る段（色を持つ段）だけを並べる", () => {
    renderPanel();

    const painted = AVOIDANCE_LEVELS.filter(({ color }) => color !== null);
    expect(screen.getByRole("group", { name: "段の凡例" }).childElementCount).toBe(painted.length);
  });

  it("選べない行は、見出しの中に鍵と既定の段の名前で出し、選び直す操作を持たず、見出しの変更の数と段の件数に数えない", async () => {
    renderPanel({ "fixed.motorway": "pass" });

    // 見出しの要約は、同じ見出しの選べる行（既定の「避ける」）だけを数える。
    expect(sectionTrigger("決まり")).toHaveTextContent(/^決まり×2 1件$/);
    await userEvent.click(sectionTrigger("決まり"));
    for (const label of ["高速道路", "自転車禁止"]) {
      expect(screen.getByRole("img", { name: `${label}はいつも経路から外れます（変えられません）` })).toHaveTextContent(
        "×∞",
      );
      expect(screen.queryByRole("radiogroup", { name: `${label}の避け方` })).toBeNull();
    }
  });

  it("行の避け方は行のある節ごとに畳んで並べ、開いて選ぶとその行だけを変えた値を上げる", async () => {
    const { onRoadAvoidanceChange } = renderPanel({ private: "avoid" });
    expect(sectionTrigger("路面")).toHaveAttribute("aria-expanded", "false");
    expect(sectionTrigger("通行")).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: /^行の無い節/ })).toBeNull();

    await userEvent.click(sectionTrigger("路面"));
    expect(checkedLevel("砂利")).toHaveAccessibleName("×1");
    await userEvent.click(
      within(screen.getByRole("radiogroup", { name: "砂利の避け方" })).getByRole("radio", { name: "×∞" }),
    );

    expect(onRoadAvoidanceChange).toHaveBeenCalledExactlyOnceWith({ private: "avoid", gravel: "exclude" });
  });

  it("行の目盛りは行の選べる段だけを置き、選べない段を選んだ保存値は既定の段で出す", async () => {
    const closure = avoidanceRow("regulation.closure", "regulation", {
      heading: "legal",
      label: "通行止め",
      default: "exclude",
      levels: ["pass", "slight_avoid", "avoid", "exclude"],
    });
    // 好む側の段は、この行では選べない（端末に残った値でも効かせない）。
    renderPanel({ "regulation.closure": "prefer" }, { ...AVOIDANCE, rows: [closure] });

    await userEvent.click(sectionTrigger("決まり"));
    const scale = screen.getByRole("radiogroup", { name: "通行止めの避け方" });
    expect(
      within(scale)
        .getAllByRole("radio")
        .map((radio) => radio.getAttribute("aria-label")),
    ).toEqual(["×1", "×1.4", "×2", "×∞"]);
    expect(checkedLevel("通行止め")).toHaveAccessibleName("×∞");
  });

  it("既定から変えた行がある節は、畳んだ見出しに変えた行の数を出す", () => {
    renderPanel({ gravel: "avoid", unpaved: "exclude", private: "exclude" });

    expect(sectionTrigger("路面")).toHaveTextContent("既定から2件変更");
    expect(sectionTrigger("通行")).not.toHaveTextContent("既定から");
  });
});

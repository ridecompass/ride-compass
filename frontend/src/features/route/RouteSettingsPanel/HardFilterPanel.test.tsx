/**
 * `RouteSettingsPanel/HardFilterPanel.tsx`——詳細設定の「道路」。道の区分の行ごとの避け方の選びと、自転車が通れない道の固定の行。
 *
 * 見るもの: 選べない行を配られた見出しの節に名前だけで並べ、選ぶ操作を持たないこと。行の避け方を
 * 節ごとに畳んで並べ（行の無い節は出さない）、節の中は行の小見出しの下にまとめ、目盛りに段を置き、選ぶとその行だけを変えた値を上げること。
 * 選んだプリセットから変えた行の数を畳んだ見出しに出すこと。見出しの行の「標準に戻す」が標準の間は押せず、押すと標準の値を上げること。
 *
 * ここで見ないもの: 保存値を読むこと → `features/route/useGenerationConditions.test.ts`。生成の要求へ載せること →
 * `features/route/useRouteGeneration.test.ts`。見出しの行の「避け方の色で表示」で避け方の色を地図に表示すること → `app/page.test.tsx`。
 * (i)の奥の文（配られた説明を写すだけ）。
 *
 * 行・段・節は画面の設定が配る（本番の値は管理DBと0次ハードフィルタの宣言が持つ）ので、テストが組む。
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { translate } from "@/i18n/config";
import { AVOIDANCE_LEVELS, avoidanceLevelName, avoidanceRow } from "@/testing/clientConfig";
import type { RoadAvoidanceOverride, RoadAvoidanceView } from "@/types/route";

import HardFilterPanel from "./HardFilterPanel";

const AVOIDANCE: RoadAvoidanceView = {
  levels: AVOIDANCE_LEVELS,
  sections: [
    { key: "legal", label: "決まり", short_label: null },
    { key: "surface", label: "路面", short_label: null },
    { key: "empty", label: "行の無い節", short_label: null },
    { key: "access", label: "通行", short_label: null },
  ],
  rows: [
    avoidanceRow("fixed", "motorway", {
      heading: "legal",
      label: "高速道路",
      default: "exclude",
      selectable: false,
    }),
    avoidanceRow("fixed", "closed", {
      heading: "legal",
      label: "自転車禁止",
      default: "exclude",
      selectable: false,
    }),
    avoidanceRow("surface", "gravel", { label: "砂利" }),
    avoidanceRow("surface", "unpaved", { label: "未舗装", default: "avoid" }),
    avoidanceRow("access", "private", { label: "私道", default: "exclude" }),
  ],
};

function renderPanel(
  roadAvoidance: RoadAvoidanceOverride = {},
  avoidance: RoadAvoidanceView = AVOIDANCE,
  base: RoadAvoidanceOverride = {},
) {
  const onRoadAvoidanceChange = vi.fn();
  const view = render(
    <HardFilterPanel
      avoidance={avoidance}
      roadAvoidance={roadAvoidance}
      onRoadAvoidanceChange={onRoadAvoidanceChange}
      base={base}
      onMap={{ pressed: false, onPressedChange: vi.fn() }}
    />,
  );
  return { ...view, onRoadAvoidanceChange };
}

const sectionTrigger = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name}`) });
const checkedLevel = (row: string) =>
  within(screen.getByRole("radiogroup", { name: translate("route.hardFilter.scale", { label: row }) })).getByRole(
    "radio",
    { checked: true },
  );

describe("HardFilterPanel", () => {
  it("選べない行は、配られた見出しの節に名前と説明だけを並べ、選び直す操作を持たず、標準から変えたことに数えない", async () => {
    renderPanel({ "fixed.motorway": "pass" });

    expect(screen.getByRole("button", { name: translate("route.settings.reset") })).toBeDisabled();
    expect(sectionTrigger("決まり")).not.toHaveTextContent(translate("route.hardFilter.changed", { count: "1" }));
    await userEvent.click(sectionTrigger("決まり"));
    for (const label of ["高速道路", "自転車禁止"]) {
      expect(
        screen.getByRole("button", {
          name: translate("common.info.show", { name: translate("common.infoOf", { name: label }) }),
        }),
      ).toBeInTheDocument();
      expect(screen.queryByRole("radiogroup", { name: translate("route.hardFilter.scale", { label }) })).toBeNull();
    }
  });

  it("行の避け方は行のある節ごとに畳んで並べ、開いて選ぶとその行だけを変えた値を上げる", async () => {
    const { onRoadAvoidanceChange } = renderPanel({ "access.private": "avoid" });
    expect(sectionTrigger("路面")).toHaveAttribute("aria-expanded", "false");
    expect(sectionTrigger("通行")).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: /^行の無い節/ })).toBeNull();

    await userEvent.click(sectionTrigger("路面"));
    expect(checkedLevel("砂利")).toHaveAccessibleName(avoidanceLevelName("pass"));
    await userEvent.click(
      within(
        screen.getByRole("radiogroup", { name: translate("route.hardFilter.scale", { label: "砂利" }) }),
      ).getByRole("radio", { name: avoidanceLevelName("exclude") }),
    );

    expect(onRoadAvoidanceChange).toHaveBeenCalledExactlyOnceWith({
      "access.private": "avoid",
      "surface.gravel": "exclude",
    });
  });

  it("節の中の行は、配られた小見出しの下に並び、小見出しの無い行は小見出しを付けずに並ぶ", async () => {
    renderPanel(
      {},
      {
        ...AVOIDANCE,
        rows: [
          avoidanceRow("surface", "loose", { label: "小見出しの無い行" }),
          avoidanceRow("surface", "asphalt", { label: "アスファルト", group: "舗装" }),
          avoidanceRow("surface", "concrete", { label: "コンクリート", group: "舗装" }),
          avoidanceRow("surface", "gravel", { label: "砂利", group: "未舗装" }),
        ],
      },
    );
    await userEvent.click(sectionTrigger("路面"));

    expect(screen.getAllByRole("heading", { level: 5 }).map((heading) => heading.textContent)).toEqual([
      "舗装",
      "未舗装",
    ]);
    const under = (group: string) =>
      within(screen.getByRole("heading", { name: group }).closest("section")!)
        .getAllByRole("radiogroup")
        .map((scale) => scale.getAttribute("aria-label"));
    expect(under("舗装")).toEqual(
      ["アスファルト", "コンクリート"].map((label) => translate("route.hardFilter.scale", { label })),
    );
    expect(under("未舗装")).toEqual([translate("route.hardFilter.scale", { label: "砂利" })]);
  });

  it("選んだプリセットから変えた行がある節は、畳んだ見出しに変えた行の数を出す（既定の段へ変えた行も数える）", () => {
    renderPanel({ "surface.gravel": "avoid", "access.private": "exclude" }, AVOIDANCE, {
      "surface.unpaved": "exclude",
    });

    expect(sectionTrigger("路面")).toHaveTextContent(translate("route.hardFilter.changed", { count: "2" }));
    expect(sectionTrigger("通行")).not.toHaveTextContent(translate("route.hardFilter.changed", { count: "1" }));
  });

  it("「標準に戻す」は、どの行も既定の段の間は押せず、既定から変えた行があれば押すと標準の値を上げる", async () => {
    const reset = () => screen.getByRole("button", { name: translate("route.settings.reset") });
    const standard = renderPanel({ "access.private": "exclude" });
    expect(reset()).toBeDisabled();
    standard.unmount();

    const { onRoadAvoidanceChange } = renderPanel({ "surface.gravel": "avoid" });
    await userEvent.click(reset());

    expect(onRoadAvoidanceChange).toHaveBeenCalledExactlyOnceWith({});
  });
});

/**
 * `RouteSettingsPanel/HardFilterPanel.tsx`——「道路」タブ。道の区分の行ごとの避け方の選びと、自転車が通れない道の固定の行。
 *
 * 見るもの: 「地図に表示」の横の段の凡例が、地図に塗る段（色を持つ段）だけを並べ、名前は両端の段だけを見せ、読み上げには全部の段の名前を届けること。
 * 選べない行を配られた見出しの節に名前だけで並べ、選ぶ操作を持たないこと。行の避け方を
 * 節ごとに畳んで並べ（行の無い節は出さない）、目盛りに段を置き、選ぶとその行だけを変えた値を上げ、既定から変えた行の数を
 * 畳んだ見出しに出すこと。
 * 見出しの行を持たないこと。末尾の「標準に戻す」が標準の間は押せず、押すと標準の値を上げること。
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

import { translate } from "@/i18n/config";
import { AVOIDANCE_LEVELS, avoidanceLevelName, avoidanceRow } from "@/testing/clientConfig";
import type { RoadTabMap } from "@/lib/roadAvoidance";
import { MAP_OVERLAY_GROUP_LABELS } from "@/lib/mapDisplay/overlayGroups";
import { answerZoomConfirm, ZOOM_TO_SHOW } from "@/testing/zoomToShow";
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
    avoidanceRow("gravel", "surface", { label: "砂利", detail: true }),
    avoidanceRow("unpaved", "surface", { label: "未舗装", default: "avoid" }),
    avoidanceRow("private", "access", { label: "私道", default: "exclude" }),
  ],
};

function renderPanel(
  roadAvoidance: RoadAvoidanceOverride = {},
  avoidance: RoadAvoidanceView = AVOIDANCE,
  map: Partial<RoadTabMap> = {},
) {
  const onRoadAvoidanceChange = vi.fn();
  const view = render(
    <HardFilterPanel
      avoidance={avoidance}
      roadAvoidance={roadAvoidance}
      onRoadAvoidanceChange={onRoadAvoidanceChange}
      roadTabMap={{
        on: true,
        onChange: vi.fn(),
        notice: null,
        detailRowsNotice: null,
        onZoomToMap: vi.fn(),
        onZoomToDetailRows: vi.fn(),
        ...map,
      }}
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
  it("段の凡例は、地図に塗る段（色を持つ段）を並べ、名前は両端の段だけを見せて、読み上げには全部の段の名前を届ける", () => {
    renderPanel();

    const painted = AVOIDANCE_LEVELS.filter(({ color }) => color !== null).map(({ name }) => name);
    const legend = screen.getByRole("group", { name: translate("route.hardFilter.legend") });
    expect(legend).toHaveTextContent(painted.join(""));
    const shown = [...legend.querySelectorAll("span:not(.sr-only)")]
      .filter((span) => span.childElementCount === 0)
      .map((span) => span.textContent)
      .filter(Boolean);
    expect(shown).toEqual([painted[0], painted.at(-1)]);
  });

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
    const { onRoadAvoidanceChange } = renderPanel({ private: "avoid" });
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

    expect(onRoadAvoidanceChange).toHaveBeenCalledExactlyOnceWith({ private: "avoid", gravel: "exclude" });
  });

  it("引いた地図で描かない区分の行に色を付けない間は、その行の名前の前に押すと拡大する印を出し、目盛りにだけ理由を読み上げの説明として渡し、目盛りは選べるままにする", async () => {
    const notice = "細い道は塗らない";
    const onZoomToDetailRows = vi.fn();
    const { onRoadAvoidanceChange } = renderPanel({}, AVOIDANCE, { detailRowsNotice: notice, onZoomToDetailRows });
    await userEvent.click(sectionTrigger("路面"));
    const scale = (label: string) =>
      screen.getByRole("radiogroup", { name: translate("route.hardFilter.scale", { label }) });

    expect(scale("砂利")).toHaveAccessibleDescription(notice);
    expect(scale("未舗装")).not.toHaveAccessibleDescription();
    await userEvent.click(within(scale("砂利")).getByRole("radio", { name: avoidanceLevelName("exclude") }));
    expect(onRoadAvoidanceChange).toHaveBeenCalledExactlyOnceWith({ gravel: "exclude" });
    const zoomTo = screen.getByRole("button", { name: ZOOM_TO_SHOW });
    expect(zoomTo).toHaveAccessibleDescription("砂利");
    await userEvent.click(zoomTo);
    await answerZoomConfirm(userEvent, "砂利", true);
    expect(onZoomToDetailRows).toHaveBeenCalledOnce();
  });

  it("拡大が足りず塗れない間は、「地図に表示」のチェックを、押すと道の線を塗れる拡大率へ寄せる拡大の印にする", async () => {
    const onZoomToMap = vi.fn();
    const onChange = vi.fn();
    renderPanel({}, AVOIDANCE, { notice: "拡大が足りない", onZoomToMap, onChange });

    expect(screen.queryByRole("checkbox", { name: translate("route.hardFilter.map") })).not.toBeInTheDocument();
    const zoomTo = screen.getByRole("button", { name: ZOOM_TO_SHOW });
    expect(zoomTo).toHaveAccessibleDescription(MAP_OVERLAY_GROUP_LABELS.road);
    await userEvent.click(zoomTo);
    await answerZoomConfirm(userEvent, MAP_OVERLAY_GROUP_LABELS.road, true);
    expect(onZoomToMap).toHaveBeenCalledOnce();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("既定から変えた行がある節は、畳んだ見出しに変えた行の数を出す", () => {
    renderPanel({ gravel: "avoid", unpaved: "exclude", private: "exclude" });

    expect(sectionTrigger("路面")).toHaveTextContent(translate("route.hardFilter.changed", { count: "2" }));
    expect(sectionTrigger("通行")).not.toHaveTextContent(translate("route.hardFilter.changed", { count: "1" }));
  });

  it("「標準に戻す」は、どの行も既定の段の間は押せず、既定から変えた行があれば押すと標準の値を上げる", async () => {
    const reset = () => screen.getByRole("button", { name: translate("route.settings.reset") });
    const standard = renderPanel({ private: "exclude" });
    expect(reset()).toBeDisabled();
    standard.unmount();

    const { onRoadAvoidanceChange } = renderPanel({ gravel: "avoid" });
    await userEvent.click(reset());

    expect(onRoadAvoidanceChange).toHaveBeenCalledExactlyOnceWith({});
  });
});

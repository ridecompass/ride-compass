/**
 * `MapOverlayControls.tsx`——「地図に表示する情報」のボタンが開く一覧が、先頭のルートの行で選んだ候補の線を出し入れし、行のチェックでON/OFFし、
 * 行の（i）で説明を、▾で内訳・案内・取得状態を行のすぐ下に開いて読ませ、内訳から凡例を絞り込めること。末尾のまとめての操作が、押せるときだけ押せること。
 *
 * ここで見ないもの:
 * - 浮かせた一覧の位置取り・画面端での縮み・外を押すと閉じること → Radix Popover
 * - チェックボックスの一覧の描き方 → `LegendCheckboxList`
 * - 保存の読み書きの失敗の扱い → `useStoredState`
 * - 群への束ね方・群のたたみ・一覧に並べる項目の選び方 → `MapOverlayControls.groups.test.tsx`
 */
import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { categoriesOf, chip, LIST_NAME, propsOf, ROAD, setup } from "@/testing/mapOverlayControls";
import { MAP_OVERLAY_GROUP_LABELS } from "@/lib/mapDisplay/overlayGroups";
import MapOverlayControls from "./MapOverlayControls";
import type { LegendFilterSummaryAxis } from "./LegendDetails";
import type { OverlayLayerChip } from "./OverlayLayerRow";
import { LAYER_DATA_STATUS_LABELS } from "@/features/map/layers/mapLayers";
import { translate } from "@/i18n/config";
import { answerZoomConfirm, ZOOM_TO_SHOW } from "@/testing/zoomToShow";

function legend(axisId: string | undefined, keys: string[], hiddenKeys: string[] = []): LegendFilterSummaryAxis {
  return {
    label: `軸${axisId ?? ""}`,
    axisId,
    hiddenKeys,
    legend: keys.map((key) => ({ key, label: `項目${key}`, color: `#${key}${key}${key}` })),
  };
}

/** 行のtitle（行の名前のチェックボックスを包むラベルが持つ）。 */
const rowTitle = (name: string) => screen.getByText(name).closest("label")?.getAttribute("title");

afterEach(() => {
  window.localStorage.clear();
});

describe("一覧の行", () => {
  it("ONをチェックで表し、押すとレイヤーidと反転した値で知らせる", async () => {
    const { user, props } = await setup([chip("shown", { on: true }), chip("other")]);

    expect(screen.getByRole("checkbox", { name: "shown" })).toBeChecked();
    await user.click(screen.getByRole("checkbox", { name: "shown" }));
    await user.click(screen.getByRole("checkbox", { name: "other" }));
    expect(props.onToggle.mock.calls).toEqual([
      ["shown", false],
      ["other", true],
    ]);
  });

  it("▾は、凡例があればOFFでも出し（ONにすると何が出るかを先に確かめられる）、説明も凡例も無ければ出さない。押すと内訳を一覧の中の行の下に開き、もう一度押すと閉じる", async () => {
    const { user, list } = await setup([
      chip("member", { legendDetails: [legend("a", ["1"])] }),
      chip("empty", { on: true }),
    ]);
    expect(
      screen.queryByRole("button", { name: translate("map.legend.rowDetails", { label: "empty" }) }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: translate("map.legend.rowDetails", { label: "member" }) }));
    expect(
      within(list).getByRole("region", { name: translate("map.legend.rowDetails", { label: "member" }) }),
    ).toHaveTextContent("項目1");
    await user.click(screen.getByRole("button", { name: translate("map.legend.rowDetails", { label: "member" }) }));
    expect(
      screen.queryByRole("region", { name: translate("map.legend.rowDetails", { label: "member" }) }),
    ).not.toBeInTheDocument();
  });

  it("説明は▾でなく（i）が行のすぐ下に開き、凡例の無い行は▾を出さない", async () => {
    const { user, list } = await setup([chip("with_hint", { panelHint: "説明文" })]);
    expect(
      within(list).queryByRole("button", { name: translate("map.legend.rowDetails", { label: "with_hint" }) }),
    ).not.toBeInTheDocument();
    await user.click(
      within(list).getByRole("button", {
        name: translate("map.legend.descriptionToggle", { label: "with_hint", open: "false" }),
      }),
    );
    expect(within(list).getByText("説明文")).toBeVisible();
  });
});

describe("▾の凡例", () => {
  async function openDetails(layer: OverlayLayerChip) {
    const view = await setup([layer]);
    await view.user.click(
      screen.getByRole("button", { name: translate("map.legend.rowDetails", { label: layer.label }) }),
    );
    return {
      ...view,
      panel: screen.getByRole("region", { name: translate("map.legend.rowDetails", { label: layer.label }) }),
    };
  }

  it("絞り込める軸は、軸の名前の見出しを持ち、1行ずつと見出しでまとめて切り替えられる", async () => {
    const { user, props, panel } = await openDetails(
      chip("layer", { on: true, legendDetails: [legend("a", ["1", "2"])] }),
    );
    expect(within(panel).getByText("軸a")).toBeInTheDocument();
    await user.click(within(panel).getByRole("checkbox", { name: /項目1/ }));
    await user.click(
      within(panel).getByRole("checkbox", { name: translate("map.legend.toggleAllOf", { heading: "軸a" }) }),
    );

    expect(props.onLegendEntryToggle).toHaveBeenCalledWith("a", "1");
    expect(props.onLegendAxisSetHidden).toHaveBeenCalledWith("a", ["1", "2"]);
  });

  it("絞り込めない軸（axisIdが無い）はチェックボックスを出さず、非表示の行に印を付ける", async () => {
    const { panel } = await openDetails(
      chip("layer", { on: true, legendDetails: [legend(undefined, ["1", "2"], ["2"])] }),
    );
    expect(within(panel).queryByRole("checkbox")).not.toBeInTheDocument();
    const [shown, hidden] = within(panel).getAllByRole("listitem");
    expect(shown).not.toHaveTextContent(translate("map.legend.hidden"));
    expect(hidden).toHaveTextContent(translate("map.legend.hidden"));
  });

  it("今は地図に描かない層（案内文がある）は、行と凡例のチェックを押すとその層を描ける拡大率へ寄せる拡大の印にし、取得状態の丸を出さず、▾の中に凡例だけを出し、案内文を出さない", async () => {
    const notice = "拡大すると表示します";
    const { user, props, panel } = await openDetails(
      chip("layer", { on: true, notice, dataStatus: "empty", legendDetails: [legend("a", ["1"])] }),
    );
    expect(within(panel).getByText("項目1")).toBeInTheDocument();
    expect(within(panel).queryByText(notice)).not.toBeInTheDocument();
    expect(within(panel).queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    const zoomTo = { name: ZOOM_TO_SHOW };
    const [row, ...legendRows] = screen.getAllByRole("button", zoomTo);
    expect(row).toHaveAccessibleDescription("layer");
    expect(legendRows).toEqual(within(panel).getAllByRole("button", zoomTo));
    for (const button of [row, ...legendRows]) {
      await user.click(button);
      await answerZoomConfirm(user, button.getAttribute("aria-description")!, true);
    }
    expect(props.onZoomToLayer.mock.calls).toEqual([row, ...legendRows].map(() => ["layer"]));
    expect(rowTitle("layer") ?? "").not.toContain(LAYER_DATA_STATUS_LABELS.empty);
  });

  it("取得状態があれば、凡例の上へ同じ文言を出す（凡例が無くても▾を出す）", async () => {
    const { panel, unmount } = await openDetails(
      chip("layer", { on: true, dataStatus: "error", legendDetails: [legend("a", ["1"])] }),
    );
    expect(within(panel).getByRole("status")).toHaveTextContent(LAYER_DATA_STATUS_LABELS.error);
    expect(within(panel).getByText("項目1")).toBeInTheDocument();
    unmount();

    await setup([chip("status_only", { on: true, dataStatus: "empty" })]);
    expect(
      screen.getByRole("button", { name: translate("map.legend.rowDetails", { label: "status_only" }) }),
    ).toBeInTheDocument();
  });

  it("値の但し書きは、ONの間だけ凡例と並べて出す（OFFでは出さない）", async () => {
    const { panel, unmount } = await openDetails(
      chip("layer", { on: true, caveat: "但し書きの文", legendDetails: [legend("a", ["1"])] }),
    );
    expect(panel).toHaveTextContent("但し書きの文");
    expect(within(panel).getByText("項目1")).toBeInTheDocument();
    unmount();

    const off = await openDetails(chip("layer", { caveat: "但し書きの文", legendDetails: [legend("a", ["1"])] }));
    expect(off.panel).not.toHaveTextContent("但し書きの文");
  });
});

describe("行の印", () => {
  it("取得状態は、ONの間だけtitleへ添える（OFF・状態なしは添えない）", async () => {
    await setup([
      chip("on", { on: true, dataStatus: "empty", title: "説明" }),
      chip("off", { dataStatus: "error", title: "説明" }),
      chip("normal", { on: true, title: "説明" }),
    ]);
    expect(rowTitle("on")).toBe(`説明[${LAYER_DATA_STATUS_LABELS.empty}]`);
    expect(rowTitle("off")).toBe("説明");
    expect(rowTitle("normal")).toBe("説明");
  });

  it("凡例の一部を隠しているONの行だけ、titleに「絞り込み中」を添える（今の拡大率で描かない行には添えない）", async () => {
    await setup([
      chip("filtered", { on: true, legendDetails: [legend("a", ["1"], ["1"])] }),
      chip("filtered_but_off", { legendDetails: [legend("a", ["1"], ["1"])] }),
      chip("filtered_but_not_drawn", {
        on: true,
        notice: "拡大すると表示します",
        legendDetails: [legend("a", ["1"], ["1"])],
      }),
      chip("unfiltered", { on: true, legendDetails: [legend("a", ["1"])] }),
    ]);
    expect(rowTitle("filtered")).toBe(translate("map.overlay.filtered"));
    expect(rowTitle("filtered_but_off")).toBeNull();
    expect(rowTitle("filtered_but_not_drawn")).toBeNull();
    expect(rowTitle("unfiltered")).toBeNull();
  });

  it("地図に表示する情報のボタンは、地図に出している件数と、どれかの行が凡例を絞り込んでいれば「絞り込み中」を説明に添える", () => {
    const { rerender } = render(<MapOverlayControls {...propsOf([chip("on", { on: true }), chip("off")])} />);
    const unfiltered = translate("map.overlay.buttonDescription", {
      list: LIST_NAME,
      count: "1",
    });
    expect(screen.getByRole("button", { name: LIST_NAME })).toHaveAccessibleDescription(unfiltered);

    rerender(
      <MapOverlayControls {...propsOf([chip("filtered", { on: true, legendDetails: [legend("a", ["1"], ["1"])] })])} />,
    );
    expect(screen.getByRole("button", { name: LIST_NAME })).toHaveAccessibleDescription(
      [unfiltered, translate("map.overlay.filtered")].join(translate("common.listSeparator")),
    );
  });
});

describe("道路の色", () => {
  const BY_CLASS = translate("map.overlay.roadColoringByClass");
  const BY_AVOIDANCE = translate("map.overlay.roadColoringByAvoidance");
  const OPEN_ROAD_TAB = translate("map.overlay.openRoadTab");
  const layers = [chip("highway"), chip("elevation", { category: categoriesOf("environment")[0] })];
  const group = (list: HTMLElement, key: string) =>
    within(list).getByRole("region", { name: MAP_OVERLAY_GROUP_LABELS[key] });

  it("避け方の行のある層を持つまとまりにだけ切り替えを置き、選ぶと知らせ、避け方ごとの間だけ「避け方を変える」で道路タブを開く", async () => {
    const byClass = await setup(layers, { roadColoring: { value: "class", layerIds: ["highway"] } });
    expect(within(group(byClass.list, ROAD)).getByRole("radio", { name: BY_CLASS })).toBeChecked();
    expect(within(group(byClass.list, "environment")).queryByRole("radio", { name: BY_CLASS })).toBeNull();
    expect(within(byClass.list).queryByRole("button", { name: OPEN_ROAD_TAB })).toBeNull();
    await byClass.user.click(within(byClass.list).getByRole("radio", { name: BY_AVOIDANCE }));
    expect(byClass.props.roadColoring.onChange).toHaveBeenCalledWith("avoidance");
    byClass.unmount();

    const byAvoidance = await setup(layers, { roadColoring: { value: "avoidance", layerIds: ["highway"] } });
    await byAvoidance.user.click(within(group(byAvoidance.list, ROAD)).getByRole("button", { name: OPEN_ROAD_TAB }));
    expect(byAvoidance.props.roadColoring.onOpenRoadTab).toHaveBeenCalledOnce();
  });
});

describe("見た目のタブ", () => {
  it.each([
    { routeOnly: false, choose: translate("map.look.routeOnly"), routeOnlyAfter: true },
    { routeOnly: true, choose: translate("map.look.wholeMap"), routeOnlyAfter: false },
  ])(
    "表示する範囲で「$choose」を選ぶと、ルート沿いだけにするかを知らせる",
    async ({ routeOnly, choose, routeOnlyAfter }) => {
      const { user, props, list } = await setup([], { range: { routeOnly, selectable: true } });
      await user.click(within(list).getByRole("tab", { name: translate("map.overlay.lookTab") }));
      await user.click(within(list).getByRole("radio", { name: choose }));
      expect(props.range.onChange).toHaveBeenCalledWith(routeOnlyAfter);
    },
  );

  it("地図の色で「暗い」を選ぶと知らせる", async () => {
    const { user, props, list } = await setup([]);
    await user.click(within(list).getByRole("tab", { name: translate("map.overlay.lookTab") }));
    await user.click(within(list).getByRole("radio", { name: translate("map.look.dark") }));
    expect(props.mapTheme.onChange).toHaveBeenCalledWith("dark");
  });
});

describe("まとめての操作", () => {
  it("「表示中の情報をすべて非表示」は出している行があるときだけ、「絞り込みをすべて解除」は凡例で隠している間だけ押せる", async () => {
    const shown = await setup([chip("on", { on: true })], { anyLegendHidden: false });
    expect(screen.getByRole("button", { name: translate("map.overlay.clearFilters") })).toBeDisabled();
    await shown.user.click(screen.getByRole("button", { name: translate("map.overlay.hideAll") }));
    expect(shown.props.onHideAllLayers).toHaveBeenCalledOnce();
    shown.unmount();

    const filtered = await setup([chip("off")], { anyLegendHidden: true });
    expect(screen.getByRole("button", { name: translate("map.overlay.hideAll") })).toBeDisabled();
    await filtered.user.click(screen.getByRole("button", { name: translate("map.overlay.clearFilters") }));
    expect(filtered.props.onShowAllLegendRows).toHaveBeenCalledOnce();
  });
});

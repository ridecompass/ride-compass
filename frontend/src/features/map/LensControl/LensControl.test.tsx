/**
 * `LensControl.tsx`——「負荷の色分け」のピルが今のレンズと色の物差しを示し、開いた一覧でレンズを1つ選び・外すこと。
 *
 * ここで見ないもの:
 * - 選択肢・凡例の中身を費用の軸の一覧から組むこと → `features/map/view/lens.test.ts`
 * - 浮かせた一覧の位置取り・外を押すと閉じること → Radix Popover
 * - 選んでいない間のピルの名前（ルートの前と後） → `app/page.test.tsx`
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LAYER_DATA_STATUS_LABELS } from "@/features/map/layers/mapLayers";
import { UNSELECTED_LENS_ID } from "@/lib/mapDisplay/routeStyleModes";

import LensControl from "./LensControl";
import type { LensOption } from "./LensRow";
import { translate } from "@/i18n/config";

const option = (id: string, overrides: Partial<LensOption> = {}): LensOption => ({
  id,
  label: `${id}の軸`,
  description: `${id}の説明`,
  ...overrides,
});
const OPTIONS = [option("idle"), option("used")];
const TOTAL = { id: "total", label: "すべて" };
const LEGEND = [
  { key: "step-0", label: "低い", color: "#00ff00" },
  { key: "step-1", label: "高い", color: "#ff0000" },
];
const SAMPLE = [
  { key: "step-0", label: "少ない", color: "#0000ff" },
  { key: "step-1", label: "多い", color: "#ffff00" },
];

function renderLens(props: Partial<Parameters<typeof LensControl>[0]> = {}) {
  const handlers = { onLensChange: vi.fn() };
  render(
    <LensControl
      lens="used"
      axisOptions={OPTIONS}
      totalLens={TOTAL}
      legend={LEGEND}
      sampleLegend={SAMPLE}
      hasDetail={false}
      caveat={null}
      catalogNotice={null}
      {...handlers}
      {...props}
    />,
  );
  return handlers;
}
const LENS_NAME = translate("common.burdenPaint");
const SHORT_NAME = translate("common.burdenPaintShort");
const pill = () => screen.getByRole("button", { name: new RegExp(`^${LENS_NAME}`) });
const open = () => userEvent.click(pill());
const list = () => screen.getByRole("radiogroup", { name: LENS_NAME });

describe("LensControl", () => {
  it.each([
    ["1つの種類を選んでいれば、その名前", { lens: "used" }, "usedの軸", "usedの軸"],
    ["総合を選んでいれば、短い名前", { lens: TOTAL.id }, SHORT_NAME, TOTAL.label],
    ["ルートの後に選んでいなければ、短い名前", { lens: UNSELECTED_LENS_ID, hasDetail: true }, SHORT_NAME, TOTAL.label],
    ["ルートの前に選んでいなければ、短い名前", { lens: UNSELECTED_LENS_ID }, SHORT_NAME, null],
  ] as const)("ピルの文字は、%sにし、読み上げは塗っているものを言う", (_, props, text, painted) => {
    renderLens(props);
    expect(pill()).toHaveTextContent(text);
    expect(pill()).toHaveAccessibleName(
      painted === null
        ? translate("map.lens.pill", { name: LENS_NAME })
        : translate("map.lens.pillWithLabel", { name: LENS_NAME, label: painted }),
    );
  });

  it.each([
    ["塗っている間は今の凡例の色", { lens: "used" }, ["#00ff00", "#ff0000"], false],
    ["何も塗っていない間は見本の色を淡く", { lens: UNSELECTED_LENS_ID, legend: [] }, ["#0000ff", "#ffff00"], true],
    ["選んだレンズの段が無い間は描かない", { lens: "used", legend: [] }, [], false],
  ] as const)("ピルの物差しは、%s出す", (_, props, colors, muted) => {
    renderLens(props);
    const scale = pill().querySelector("span:has(> svg linearGradient)");
    expect([...(scale?.querySelectorAll("stop") ?? [])].map((stop) => stop.getAttribute("stop-color"))).toEqual(colors);
    if (scale) expect(scale.classList.contains("opacity-55")).toBe(muted);
  });

  it("取得状態は、ピルのtitleと、開いた先の文で伝える", async () => {
    renderLens({ dataStatus: "error" });
    expect(pill()).toHaveAttribute("title", LAYER_DATA_STATUS_LABELS.error);
    await open();
    expect(screen.getByRole("status")).toHaveTextContent(LAYER_DATA_STATUS_LABELS.error);
  });

  it("行を押すとそのレンズを選び、一覧は閉じない。選んでいる行をもう一度押すと外す", async () => {
    const { onLensChange } = renderLens();
    await open();
    await userEvent.click(within(list()).getByRole("radio", { name: /^idleの軸/ }));
    expect(onLensChange).toHaveBeenLastCalledWith("idle");
    expect(list()).toBeInTheDocument();

    await userEvent.click(within(list()).getByRole("radio", { name: /^usedの軸/ }));
    expect(onLensChange).toHaveBeenLastCalledWith(UNSELECTED_LENS_ID);
  });

  it.each([
    ["used", false],
    [UNSELECTED_LENS_ID, true],
  ])("「選択を解除」は、レンズを選んでいる（%s）間だけ押せる", async (lens, disabled) => {
    const { onLensChange } = renderLens({ lens });
    await open();
    const clear = screen.getByRole("button", { name: translate("map.lens.clear") });
    if (disabled) {
      expect(clear).toBeDisabled();
      return;
    }
    await userEvent.click(clear);
    expect(onLensChange).toHaveBeenCalledWith(UNSELECTED_LENS_ID);
  });

  it("(i) で軸の説明を行の下に開く", async () => {
    renderLens();
    await open();
    await userEvent.click(
      screen.getByRole("button", {
        name: translate("map.legend.descriptionToggle", { label: "idleの軸", open: "false" }),
      }),
    );
    expect(screen.getByText("idleの説明")).toBeInTheDocument();
  });
});

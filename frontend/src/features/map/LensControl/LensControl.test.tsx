/**
 * `LensControl.tsx`——「難所を色で見る」のピルが今のレンズと色の帯を示し、開いた一覧でレンズを1つ選び・外すこと。
 *
 * ここで見ないもの:
 * - 選択肢・凡例の中身を費用の軸の一覧から組むこと → `features/map/view/lens.test.ts`
 * - 浮かせた一覧の位置取り・外を押すと閉じること → Radix Popover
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
  color: "#123456",
  description: `${id}の説明`,
  ...overrides,
});
const OPTIONS = [option("idle"), option("used")];
const LEGEND = [
  { key: "step-0", label: "低い", color: "#00ff00" },
  { key: "step-1", label: "高い", color: "#ff0000" },
];

function renderLens(props: Partial<Parameters<typeof LensControl>[0]> = {}) {
  const handlers = { onLensChange: vi.fn() };
  render(
    <LensControl
      lens="used"
      axisOptions={OPTIONS}
      totalLabel="総合"
      legend={LEGEND}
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
const pill = () => screen.getByRole("button", { name: new RegExp(`^${LENS_NAME}`) });
const open = () => userEvent.click(pill());
const list = () => screen.getByRole("radiogroup", { name: LENS_NAME });

describe("LensControl", () => {
  it.each([
    ["used", false, translate("map.lens.pillWithLabel", { name: LENS_NAME, label: "usedの軸" })],
    [UNSELECTED_LENS_ID, false, translate("map.lens.pill", { name: LENS_NAME })],
    [UNSELECTED_LENS_ID, true, translate("map.lens.pillWithLabel", { name: LENS_NAME, label: "総合" })],
  ])(
    "ピルは選んでいるレンズ（%s・ルートの確定後 %s）の名前を出し、選んでいなければ塗り方を出す",
    (lens, hasDetail, name) => {
      renderLens({ lens, hasDetail });
      expect(pill()).toHaveAccessibleName(name);
    },
  );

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
  ])("「選択を外す」は、レンズを選んでいる（%s）間だけ押せる", async (lens, disabled) => {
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

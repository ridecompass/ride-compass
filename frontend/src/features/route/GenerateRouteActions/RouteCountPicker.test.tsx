/**
 * 候補数の選び手。
 *
 * 見ること: 今の件数を出し、開くと今の数を選んだ状態にし、選ぶと文字列で上げて閉じること。
 * ここで見ないもの: 長押しで名前を出し、離しても押した扱いにしないことは`components/UsageGuide/UsageTooltip.test.tsx`が見る。
 * 選べる数の並び——生成物の下限と上限から作る宣言。開いたときに選んだ数へ焦点を移すこと——Radix の振る舞い。
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { translate } from "@/i18n/config";
import RouteCountPicker from "./RouteCountPicker";

const CHOOSE_COUNT = { name: translate("route.generate.chooseCount") };

describe("候補数", () => {
  it("今の件数を出し、開くと今の数を選んだ状態にし、選ぶと文字列で上げて閉じる", async () => {
    const setMaxRoutesInput = vi.fn();
    render(<RouteCountPicker routeCount={{ maxRoutesInput: "8", setMaxRoutesInput }} />);

    await userEvent.click(
      screen.getByRole("button", { name: translate("route.generate.countNamedValue", { count: "8" }) }),
    );
    const menu = within(screen.getByRole("dialog", CHOOSE_COUNT));
    expect(menu.getByRole("radio", { checked: true })).toHaveAccessibleName(
      translate("route.generate.countValue", { count: "8" }),
    );
    await userEvent.click(menu.getByRole("radio", { name: translate("route.generate.countValue", { count: "12" }) }));

    expect(setMaxRoutesInput).toHaveBeenCalledExactlyOnceWith("12");
    expect(screen.queryByRole("dialog", CHOOSE_COUNT)).not.toBeInTheDocument();
  });
});

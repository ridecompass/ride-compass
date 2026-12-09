/**
 * `components/ui/Popover/Popover.tsx`——押すと開く浮きパネル。
 *
 * 見るもの: 外へフォーカスが移ったとき、移った先が説明を見る状態の案内なら開いたままにして呼ぶ側の受け口へ渡さず、
 * ほかの所なら閉じて受け口へ渡すこと。
 *
 * ここで見ないもの: 開閉・位置取り・Escで閉じること（Radix Popover が持つ）。重なり順と見た目の段（クラスを並べるだけ）。
 */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { USAGE_GUIDE_ATTRIBUTE } from "@/components/ui/usageMarks";

import { Popover, PopoverContent, PopoverTrigger } from "./Popover";

describe("Popover 外へフォーカスが移ったとき", () => {
  it.each([
    ["説明を見る状態の案内", true],
    ["ほかの所", false],
  ] as const)("移った先が%sなら、開いたままか（%s）を決め、閉じるときだけ受け口へ渡す", async (_, inGuide) => {
    const onInteractOutside = vi.fn();
    render(
      <Popover>
        <PopoverTrigger>開く</PopoverTrigger>
        <PopoverContent aria-label="小窓" onInteractOutside={onInteractOutside}>
          <button>中</button>
        </PopoverContent>
      </Popover>,
    );
    const outside = document.createElement("button");
    if (inGuide) outside.setAttribute(USAGE_GUIDE_ATTRIBUTE, "");
    document.body.append(outside);

    await userEvent.click(screen.getByRole("button", { name: "開く" }));
    act(() => outside.focus());

    expect(screen.queryByRole("dialog", { name: "小窓" }) !== null).toBe(inGuide);
    expect(onInteractOutside).toHaveBeenCalledTimes(inGuide ? 0 : 1);
    outside.remove();
  });
});

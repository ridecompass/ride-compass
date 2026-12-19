/**
 * `components/ui/Popover/Popover.tsx`——押すと開く浮きパネル（窓の層の「吹き出し」の器）。
 *
 * 見るもの: 説明を見る状態の間（吹き出しは`modal`にならない）に外へフォーカスが移ったとき、移った先が説明を見る状態の案内なら開いたままにして呼ぶ側の受け口へ渡さず、
 * ほかの所なら閉じて受け口へ渡すこと。その間に開いた吹き出しは、説明を見る状態を抜けても開いた形のままのこと。吹き出しはアプリ全体で1つで（閉じる求めに応じずに残った窓も、次に開くときにまた閉じる）、別の吹き出しが開くと前の吹き出しを閉じること。
 *
 * ここで見ないもの: 位置取り・Escで閉じること・開いている間は外を押しても閉じるだけのこと（Radix Popover の`modal`が持つ）。重なり順と見た目の段（クラスを並べるだけ）。
 */
import { act, render, screen } from "@testing-library/react";
import { useState } from "react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { USAGE_GUIDE_ATTRIBUTE, showUsageGuide } from "@/components/ui/usageMarks";
import { useFloatingWindow } from "@/components/ui/windowLayers";

import { Popover, PopoverContent, PopoverTrigger } from "./Popover";

describe("Popover 説明を見る状態の間に外へフォーカスが移ったとき", () => {
  it.each([
    ["説明を見る状態の案内", true],
    ["ほかの所", false],
  ] as const)("移った先が%sなら、開いたままか（%s）を決め、閉じるときだけ受け口へ渡す", async (_, inGuide) => {
    const onInteractOutside = vi.fn();
    const hideGuide = showUsageGuide();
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
    hideGuide();
  });
});

describe("Popover 浮く窓", () => {
  it("別の吹き出しが開くと、開いていた吹き出しを閉じる", async () => {
    const onFirstChange = vi.fn();
    function Two({ second }: { second: boolean }) {
      return (
        <>
          <Popover defaultOpen onOpenChange={onFirstChange}>
            <PopoverTrigger>1つ目</PopoverTrigger>
            <PopoverContent aria-label="1つ目の小窓">中身</PopoverContent>
          </Popover>
          <Popover open={second}>
            <PopoverTrigger>2つ目</PopoverTrigger>
            <PopoverContent aria-label="2つ目の小窓">中身</PopoverContent>
          </Popover>
        </>
      );
    }
    const { rerender } = render(<Two second={false} />);
    expect(screen.getByRole("dialog", { name: "1つ目の小窓" })).toBeInTheDocument();

    rerender(<Two second />);

    expect(screen.queryByRole("dialog", { name: "1つ目の小窓" })).toBeNull();
    expect(onFirstChange).toHaveBeenCalledWith(false);
    expect(screen.getByRole("dialog", { name: "2つ目の小窓" })).toBeInTheDocument();
  });

  it("説明を見る状態の間に開いた吹き出しは、説明を見る状態を抜けても開いた形のまま（中身を作り直さず、打った文字が残る）", async () => {
    const hideGuide = showUsageGuide();
    render(
      <Popover>
        <PopoverTrigger>開く</PopoverTrigger>
        <PopoverContent aria-label="小窓">
          <input aria-label="欄" />
        </PopoverContent>
      </Popover>,
    );
    await userEvent.click(screen.getByRole("button", { name: "開く" }));
    await userEvent.type(screen.getByRole("textbox", { name: "欄" }), "上野");

    act(() => hideGuide());

    expect(screen.getByRole("textbox", { name: "欄" })).toHaveValue("上野");
  });

  it("閉じる求めに応じずに残った浮く窓も、次に吹き出しが開くときにまた閉じる", async () => {
    const onStubbornClose = vi.fn();
    function Stubborn({ refuse }: { refuse: boolean }) {
      const [open, setOpen] = useState(true);
      useFloatingWindow(open, () => {
        onStubbornClose();
        if (!refuse) setOpen(false);
      });
      return open ? <p>残る窓</p> : null;
    }
    function Page({ refuse, first, second }: { refuse: boolean; first: boolean; second: boolean }) {
      return (
        <>
          <Stubborn refuse={refuse} />
          <Popover open={first}>
            <PopoverTrigger>1つ目</PopoverTrigger>
            <PopoverContent aria-label="1つ目の小窓">中身</PopoverContent>
          </Popover>
          <Popover open={second}>
            <PopoverTrigger>2つ目</PopoverTrigger>
            <PopoverContent aria-label="2つ目の小窓">中身</PopoverContent>
          </Popover>
        </>
      );
    }
    const { rerender } = render(<Page refuse first={false} second={false} />);
    rerender(<Page refuse first second={false} />);
    expect(screen.getByText("残る窓")).toBeInTheDocument();
    rerender(<Page refuse={false} first={false} second={false} />);

    rerender(<Page refuse={false} first={false} second />);

    expect(screen.queryByText("残る窓")).toBeNull();
  });
});

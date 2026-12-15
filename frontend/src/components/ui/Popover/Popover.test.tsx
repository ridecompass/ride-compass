/**
 * `components/ui/Popover/Popover.tsx`——押すと開く浮きパネル（窓の層の「吹き出し」の器）。
 *
 * 見るもの: 外へフォーカスが移ったとき、移った先が説明を見る状態の案内なら開いたままにして呼ぶ側の受け口へ渡さず、
 * ほかの所なら閉じて受け口へ渡すこと。外を押すと閉じるだけで、押した所の部品は動かないこと。横に開く目印の部品を押し直すと
 * 閉じること。吹き出しはアプリ全体で1つで、別の吹き出しが開くと前の吹き出しを閉じること。
 *
 * ここで見ないもの: 位置取り・Escで閉じること（Radix Popover が持つ）。重なり順と見た目の段（クラスを並べるだけ）。
 */
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { USAGE_GUIDE_ATTRIBUTE } from "@/components/ui/usageMarks";

import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "./Popover";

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

describe("Popover 押したとき", () => {
  it("開いている間に外を押すと閉じるだけで、押した所の部品は動かない。閉じたあとは押せる", async () => {
    const onOutside = vi.fn();
    render(
      <>
        <Popover>
          <PopoverTrigger>開く</PopoverTrigger>
          <PopoverContent aria-label="小窓">中身</PopoverContent>
        </Popover>
        <button onClick={onOutside}>外</button>
      </>,
    );

    await userEvent.click(screen.getByRole("button", { name: "開く" }));
    await userEvent.click(screen.getByRole("button", { name: "外" }));

    expect(screen.queryByRole("dialog", { name: "小窓" })).toBeNull();
    expect(onOutside).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "外" }));
    expect(onOutside).toHaveBeenCalledOnce();
  });

  it("横に開く目印の部品で開け閉めする吹き出しは、その部品を押し直すと閉じる", async () => {
    function Anchored() {
      const [open, setOpen] = useState(false);
      return (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverAnchor asChild>
            <button onClick={() => setOpen((current) => !current)}>鍵</button>
          </PopoverAnchor>
          <PopoverContent aria-label="選び">中身</PopoverContent>
        </Popover>
      );
    }
    render(<Anchored />);

    await userEvent.click(screen.getByRole("button", { name: "鍵" }));
    expect(screen.getByRole("dialog", { name: "選び" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "鍵" }));

    expect(screen.queryByRole("dialog", { name: "選び" })).toBeNull();
  });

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
});

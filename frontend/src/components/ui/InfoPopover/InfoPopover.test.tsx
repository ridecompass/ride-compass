/**
 * `components/ui/InfoPopover/InfoPopover.tsx`——見出し脇の(i)から開く短い説明の外枠。
 *
 * 見るもの: (i)の名前が開閉に合わせて「◯◯を表示」「◯◯を隠す」になること、押すと中身が出てもう一度押すと消えること、
 * 見出しの文言をトリガーの手前に出すこと。吹き出しの中では吹き出しを重ねず、その中に説明を展開すること。
 *
 * ここで見ないもの: トリガーの中身の差し替え（`triggerContent`）——ボタンの中へそのまま置くだけ。
 * 浮きパネルの置き方（`side`）——Radix Popoverの振る舞いで、テスト環境に実寸が無い。
 */
import { pressAt } from "@/testing/hitTest";
import { translate } from "@/i18n/config";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { Popover, PopoverContent } from "@/components/ui/Popover/Popover";

import InfoPopover from "./InfoPopover";

describe("InfoPopover", () => {
  it("押すと中身を出して名前を「隠す」に変え、もう一度押すと消して「表示」に戻す", async () => {
    render(<InfoPopover triggerAriaLabel="欠損割合の見方">説明の文</InfoPopover>);
    expect(screen.queryByText("説明の文")).not.toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: translate("common.info.show", { name: "欠損割合の見方" }) }),
    );
    expect(await screen.findByText("説明の文")).toBeInTheDocument();

    // 開いている間、(i) は押せない部品で、押し直しは外の押しになる（`modal`）。
    await pressAt(
      userEvent.setup(),
      screen.getByRole("button", { name: translate("common.info.hide", { name: "欠損割合の見方" }), hidden: true }),
    );

    expect(screen.queryByText("説明の文")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: translate("common.info.show", { name: "欠損割合の見方" }) }),
    ).toBeInTheDocument();
  });

  it("吹き出しの中では、吹き出しを重ねず、押すとその中に説明を展開する", async () => {
    render(
      <Popover defaultOpen>
        <PopoverContent aria-label="札">
          <InfoPopover triggerAriaLabel="距離の決め方">説明の文</InfoPopover>
        </PopoverContent>
      </Popover>,
    );

    await userEvent.click(
      screen.getByRole("button", { name: translate("common.info.show", { name: "距離の決め方" }) }),
    );

    expect(within(screen.getByRole("dialog", { name: "札" })).getByText("説明の文")).toBeInTheDocument();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  it("見出しを渡すと、トリガーの手前に出す", () => {
    render(
      <InfoPopover triggerAriaLabel="平均速度の説明" label="平均速度">
        説明の文
      </InfoPopover>,
    );

    const trigger = screen.getByRole("button", { name: translate("common.info.show", { name: "平均速度の説明" }) });
    expect(trigger.parentElement).toHaveTextContent(/^平均速度/);
  });
});

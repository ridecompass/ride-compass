/**
 * `components/ui/InfoPopover/InfoPopover.tsx`——見出し脇の(i)から開く短い説明の外枠。
 *
 * 見るもの: (i)の名前が開閉に合わせて「◯◯を表示」「◯◯を隠す」になること、押すと中身が出てもう一度押すと消えること。
 *
 * ここで見ないもの: 吹き出しの中では吹き出しを重ねずに展開すること → `app/page.segmentPopup.test.tsx`。
 * 見出しの文言（`label`）・トリガーの中身の差し替え（`triggerContent`）——ボタンの中へそのまま置くだけ。
 * 浮きパネルの置き方（`side`）——Radix Popoverの振る舞いで、テスト環境に実寸が無い。
 */
import { pressAt } from "@/testing/hitTest";
import { translate } from "@/i18n/config";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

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
});

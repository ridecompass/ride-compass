/**
 * `components/MoreMenu/MoreMenu.tsx`——置き場に入らない操作をまとめる「その他（⋮）」。
 *
 * 見るもの: 項目を押すと、項目の動作を1回呼び、メニューを閉じること。
 * ここで見ないもの: 開閉・外を押すと閉じること——Radix Popover の振る舞い。
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { MoreMenu, MoreMenuItem } from "./MoreMenu";

it("項目を押すと、項目の動作を1回呼び、メニューを閉じる", async () => {
  const onSelect = vi.fn();
  render(
    <MoreMenu usage="ほかの操作を開きます。">
      <MoreMenuItem usage="書き出します。" onSelect={onSelect}>
        書き出す
      </MoreMenuItem>
    </MoreMenu>,
  );

  await userEvent.click(screen.getByRole("button", { name: "その他" }));
  await userEvent.click(screen.getByRole("button", { name: "書き出す" }));

  expect(onSelect).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "書き出す" })).not.toBeInTheDocument();
});

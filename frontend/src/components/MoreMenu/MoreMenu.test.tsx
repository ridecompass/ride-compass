/**
 * `components/MoreMenu/MoreMenu.tsx`——置き場に入らない操作をまとめる「その他（⋮）」。
 *
 * 見るもの: 項目を押すと、項目の動作を1回呼び、メニューを閉じること。閉じきってから呼ぶ項目（`afterClose`）は、
 * 呼ぶときにはフォーカスが開くボタンへ戻っていること（呼んだ先の窓が、閉じたあとにフォーカスを戻す所を持つ）。
 * ここで見ないもの: 開閉・外を押すと閉じること——Radix Popover の振る舞い。
 */
import { translate } from "@/i18n/config";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { MoreMenu, MoreMenuItem } from "./MoreMenu";

it.each([
  { case: "すぐ呼ぶ", afterClose: false },
  { case: "閉じきってから呼ぶ", afterClose: true },
])("項目を押すと、メニューを閉じて項目の動作を1回呼ぶ（$case）", async ({ afterClose }) => {
  let focusedAtSelect: Element | null = null;
  const onSelect = vi.fn(() => {
    focusedAtSelect = document.activeElement;
  });
  render(
    <MoreMenu usage="ほかの操作を開きます。">
      <MoreMenuItem usage="書き出します。" afterClose={afterClose} onSelect={onSelect}>
        書き出す
      </MoreMenuItem>
    </MoreMenu>,
  );

  const trigger = screen.getByRole("button", { name: translate("common.moreMenu") });
  await userEvent.click(trigger);
  await userEvent.click(screen.getByRole("button", { name: "書き出す" }));

  await waitFor(() => expect(onSelect).toHaveBeenCalledOnce());
  expect(screen.queryByRole("button", { name: "書き出す" })).not.toBeInTheDocument();
  if (afterClose) expect(focusedAtSelect).toBe(trigger);
});

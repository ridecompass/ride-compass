/**
 * `components/ui/Dialog/Dialog.tsx`——見出しの付いたモーダルの枠と、消す前の確認の窓。
 *
 * 見るもの: 確認の窓が見出しを名前に持つダイアログとして中身を出し、確かめるボタンでだけ確かめた知らせが上がり、
 * キャンセルと✕では取り消しの知らせだけが上がること（見出しの付いた枠は確認の窓を通して見る）。スマホの「戻る」で、重ねた窓のうち
 * 上の窓だけを閉じ、閉じている確認の窓は受けず、読み込み直す前の文書が積んだ項目の上でも自分の項目を積むこと（積まずに閉じると、
 * 文書をまたいで戻り、ページを読み込み直す）。
 *
 * ここで見ないもの: 閉じている間は出さないこと・Escや外側の押下で閉じる・フォーカスを閉じ込める——Radix Dialogの振る舞い。
 */
import { translate } from "@/i18n/config";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ConfirmDialog, DialogRoot, ScreenDialogContent } from "./Dialog";

describe("ConfirmDialog", () => {
  function renderConfirm() {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <ConfirmDialog
        open
        title="候補をすべて削除しますか?"
        confirmLabel="消す"
        onConfirm={onConfirm}
        onCancel={onCancel}
      >
        消した候補は元に戻せません。
      </ConfirmDialog>,
    );
    return { onConfirm, onCancel, dialog: screen.getByRole("dialog", { name: "候補をすべて削除しますか?" }) };
  }

  it("確かめるボタンを押すと、確かめた知らせだけが上がる", async () => {
    const { onConfirm, onCancel, dialog } = renderConfirm();

    await userEvent.click(within(dialog).getByRole("button", { name: "消す" }));

    expect(onConfirm).toHaveBeenCalledOnce();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it.each([translate("common.cancel"), translate("common.close")])(
    "「%s」を押すと、取り消しの知らせだけが上がる",
    async (name) => {
      const { onConfirm, onCancel, dialog } = renderConfirm();

      await userEvent.click(within(dialog).getByRole("button", { name }));

      expect(onCancel).toHaveBeenCalledOnce();
      expect(onConfirm).not.toHaveBeenCalled();
    },
  );
});

describe("スマホの「戻る」", () => {
  it("重ねた窓のうち上の窓だけを閉じ、もう一度戻ると下の窓を閉じる", async () => {
    const onScreenClose = vi.fn();
    const onCancel = vi.fn();
    render(
      <DialogRoot open onOpenChange={(open) => !open && onScreenClose()}>
        <ScreenDialogContent title="地点を探す">
          <ConfirmDialog open title="消しますか?" confirmLabel="消す" onConfirm={vi.fn()} onCancel={onCancel} />
        </ScreenDialogContent>
      </DialogRoot>,
    );

    act(() => window.history.back());
    await waitFor(() => expect(onCancel).toHaveBeenCalledOnce());
    expect(onScreenClose).not.toHaveBeenCalled();

    act(() => window.history.back());
    await waitFor(() => expect(onScreenClose).toHaveBeenCalledOnce());
  });

  it("閉じている確認の窓は受けず、開いている窓を閉じる", async () => {
    const onScreenClose = vi.fn();
    const onCancel = vi.fn();
    render(
      <DialogRoot open onOpenChange={(open) => !open && onScreenClose()}>
        <ScreenDialogContent title="地点を探す">
          <ConfirmDialog open={false} title="消しますか?" confirmLabel="消す" onConfirm={vi.fn()} onCancel={onCancel} />
        </ScreenDialogContent>
      </DialogRoot>,
    );

    act(() => window.history.back());
    await waitFor(() => expect(onScreenClose).toHaveBeenCalledOnce());
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("読み込み直す前の文書が積んだ項目の上でも、開くと自分の項目を積む", async () => {
    // 窓を開いて閉じ、そのときの印を今の項目に写して、読み込み直したあとの履歴を作る（印は読み込み直しても残る）。
    const { unmount } = render(
      <ConfirmDialog open title="前" confirmLabel="消す" onConfirm={vi.fn()} onCancel={vi.fn()} />,
    );
    const mark: unknown = window.history.state;
    unmount();
    await waitFor(() => expect(window.history.state).not.toEqual(mark));
    window.history.replaceState(mark, "");
    const before = window.history.length;

    const onCancel = vi.fn();
    render(<ConfirmDialog open title="消しますか?" confirmLabel="消す" onConfirm={vi.fn()} onCancel={onCancel} />);

    expect(window.history.length).toBe(before + 1);
  });
});

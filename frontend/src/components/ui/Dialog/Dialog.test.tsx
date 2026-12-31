/**
 * `components/ui/Dialog/Dialog.tsx`——見出しの付いたモーダルの枠と、消す前の確認の窓。
 *
 * 見るもの: 確認の窓が見出しを名前に持つダイアログとして中身を出し、確かめるボタンでだけ確かめた知らせが上がり、
 * キャンセルと✕では取り消しの知らせだけが上がること（見出しの付いた枠は確認の窓を通して見る）。閉じたあと、焦点が窓を開いたボタンか、
 * それが消えたならその近くにあること（body に落ちると、キーボードと読み上げの利用者は画面の頭から辿り直す）。スマホの「戻る」で、重ねた窓のうち
 * 上の窓だけを閉じ、閉じている確認の窓は受けず、読み込み直す前の文書が積んだ項目の上でも自分の項目を積むこと（積まずに閉じると、
 * 文書をまたいで戻り、ページを読み込み直す）。
 *
 * ここで見ないもの: 閉じている間は出さないこと・Escや外側の押下で閉じる・フォーカスを閉じ込める——Radix Dialogの振る舞い。
 */
import { translate } from "@/i18n/config";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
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

  it.each([
    ["消す", "onConfirm"],
    [translate("common.cancel"), "onCancel"],
    [translate("common.close"), "onCancel"],
  ] as const)("「%s」を押すと、%s の知らせだけが上がる", async (name, raised) => {
    const { dialog, ...callbacks } = renderConfirm();

    await userEvent.click(within(dialog).getByRole("button", { name }));

    expect(callbacks[raised]).toHaveBeenCalledOnce();
    expect(callbacks[raised === "onConfirm" ? "onCancel" : "onConfirm"]).not.toHaveBeenCalled();
  });
});

describe("閉じたあとの焦点", () => {
  /** 確かめの窓を開くボタンと、その外の隣のボタン。確定すると、`after`のとおり開いたボタン（窓ごとも）を変える。 */
  function Opening({ after }: { after: "keep" | "disable" | "removeWithDialog" }) {
    const [open, setOpen] = useState(false);
    const [confirmed, setConfirmed] = useState(false);
    const changed = confirmed ? after : "keep";
    return (
      <div>
        <button type="button">隣</button>
        {changed !== "removeWithDialog" && (
          <div>
            <button type="button" disabled={changed === "disable"} onClick={() => setOpen(true)}>
              開く
            </button>
            <ConfirmDialog
              open={open}
              title="消しますか?"
              confirmLabel="消す"
              onCancel={() => setOpen(false)}
              onConfirm={() => {
                setOpen(false);
                setConfirmed(true);
              }}
            />
          </div>
        )}
      </div>
    );
  }

  it.each([
    ["取り消す", translate("common.cancel"), "keep", "開く"],
    ["確定で開いたボタンが押せなくなる", "消す", "disable", "隣"],
    ["確定で開いたボタンが窓ごと消える", "消す", "removeWithDialog", "隣"],
  ] as const)("%s（「%s」を押す。開いたボタンは %s）と、焦点は「%s」にある", async (_case, press, after, focused) => {
    render(<Opening after={after} />);
    await userEvent.click(screen.getByRole("button", { name: "開く" }));

    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: press }));

    await waitFor(() => expect(screen.getByRole("button", { name: focused })).toHaveFocus());
  });
});

describe("スマホの「戻る」", () => {
  it("重ねた窓のうち上の窓だけを閉じ、もう一度戻ると下の窓を閉じる。閉じている確認の窓は受けない", async () => {
    const onScreenClose = vi.fn();
    const onCancel = vi.fn();
    const onClosedCancel = vi.fn();
    render(
      <DialogRoot open onOpenChange={(open) => !open && onScreenClose()}>
        <ScreenDialogContent title="地点を探す">
          <ConfirmDialog open title="消しますか?" confirmLabel="消す" onConfirm={vi.fn()} onCancel={onCancel} />
          <ConfirmDialog
            open={false}
            title="閉じている確認"
            confirmLabel="消す"
            onConfirm={vi.fn()}
            onCancel={onClosedCancel}
          />
        </ScreenDialogContent>
      </DialogRoot>,
    );

    act(() => window.history.back());
    await waitFor(() => expect(onCancel).toHaveBeenCalledOnce());
    expect(onScreenClose).not.toHaveBeenCalled();

    act(() => window.history.back());
    await waitFor(() => expect(onScreenClose).toHaveBeenCalledOnce());
    expect(onClosedCancel).not.toHaveBeenCalled();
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

"use client";

import { useTranslations } from "next-intl";
import * as RadixDialog from "@radix-ui/react-dialog";
import { createContext, useContext, useMemo, useRef, type ComponentProps } from "react";

import { Button, CloseButton } from "@/components/ui/Button/Button";
import { cardVariants } from "@/components/ui/Card/Card";
import { textVariants } from "@/components/ui/Text/Text";
import { useVisualViewport } from "@/hooks/useVisualViewport";
import { cn } from "@/lib/cn";
import { useCloseOnBack } from "@/components/ui/windowLayers";

// ドラッグしない単純なモーダル（窓の層の「全面の窓」の器）。titleを必須にして、アクセシブルな名前を型で強いる。
// ×・Esc・外を押すで閉じるのはRadix Dialogが、スマホの「戻る」で閉じるのは`components/ui/windowLayers.ts`が持つ。呼ぶ側は閉じ方を書かない。

/** 根の開け閉め。中身は閉じている間も描かれるので、開いているかは根から受ける。 */
const DialogStateContext = createContext<Pick<ComponentProps<typeof RadixDialog.Root>, "open" | "onOpenChange">>({});

/** 根。開け閉めは呼ぶ側が持つ（`open`・`onOpenChange`）。 */
export function DialogRoot({ open, onOpenChange, ...props }: ComponentProps<typeof RadixDialog.Root>) {
  const state = useMemo(() => ({ open, onOpenChange }), [open, onOpenChange]);
  return (
    <DialogStateContext.Provider value={state}>
      <RadixDialog.Root open={open} onOpenChange={onOpenChange} {...props} />
    </DialogStateContext.Provider>
  );
}

/** 開いている間、スマホの「戻る」で窓を閉じる。 */
function useBackClosesDialog() {
  const { open = false, onOpenChange } = useContext(DialogStateContext);
  useCloseOnBack(open, () => onOpenChange?.(false));
}
/** 窓を開いたときに見出しと一緒に読み上げる本文。 */
export const DialogDescription = RadixDialog.Description;

interface DialogContentProps {
  title: string;
  children: React.ReactNode;
  /** 重なり順（globals.cssの--z-*）。`confirm`は確認の窓と、利用者の操作の結果を知らせる窓で、開いた浮きパネル（「地図に表示する
   * 情報」の一覧・地点の小窓・全面の画面等）があってもその上に出す。 */
  layer?: "panel" | "confirm";
  /** 閉じたあと。渡すと、開いた口へ焦点を戻す既定の代わりに、呼び手がここで焦点を移す。 */
  onCloseAutoFocus?: (event: Event) => void;
}

const DIALOG_LAYER = { panel: "z-(--z-floating-panel)", confirm: "z-(--z-confirm-dialog)" };

/** `element`へ焦点を移し、移ったかを返す（消えた・押せない・隠れた要素は焦点を受けない）。 */
function focusOn(element: Element): boolean {
  if (!(element instanceof HTMLElement)) return false;
  element.focus();
  return document.activeElement === element;
}

/** 窓を開いた所へ、閉じたら焦点を戻す（Radix は Trigger の部品から開いた窓にしか戻さない）。消えていればその近くへ。 */
function useReturnFocus(onCloseAutoFocus?: (event: Event) => void) {
  const opener = useRef<{ element: Element; ancestors: Element[] } | null>(null);
  return {
    onOpenAutoFocus: () => {
      const element = document.activeElement;
      const ancestors: Element[] = [];
      for (let up = element?.parentElement; up && up !== document.body; up = up.parentElement) ancestors.push(up);
      opener.current = element && element !== document.body ? { element, ancestors } : null;
    },
    onCloseAutoFocus: (event: Event) => {
      const from = opener.current;
      opener.current = null;
      if (onCloseAutoFocus) return onCloseAutoFocus(event);
      event.preventDefault();
      if (!from || focusOn(from.element)) return;
      from.ancestors.some(
        (ancestor) =>
          ancestor.isConnected &&
          Array.from(
            ancestor.querySelectorAll(":is(button, [href], input, select, textarea, [tabindex]):not([tabindex='-1'])"),
          ).some(focusOn),
      );
    },
  };
}

export function DialogContent({ title, children, layer = "panel", onCloseAutoFocus }: DialogContentProps) {
  const t = useTranslations("common");
  useBackClosesDialog();
  const returnFocus = useReturnFocus(onCloseAutoFocus);
  return (
    <RadixDialog.Portal>
      <RadixDialog.Overlay className={cn("fixed inset-0 bg-black/40", DIALOG_LAYER[layer])} />
      <RadixDialog.Content
        {...returnFocus}
        className={cn(
          "fixed left-1/2 top-1/2 w-[min(90vw,28rem)] -translate-x-1/2 -translate-y-1/2",
          DIALOG_LAYER[layer],
          cardVariants({ variant: "window" }),
          "p-4 text-foreground",
        )}
      >
        {/* 右上の×に題の終わりが重ならないよう、×の幅だけ右を空ける。 */}
        <RadixDialog.Title className={cn(textVariants({ variant: "heading" }), "pr-7")}>{title}</RadixDialog.Title>
        <div className="mt-3">{children}</div>
        <RadixDialog.Close asChild>
          <CloseButton usage={t("dialog.closeUsage")} aria-label={t("close")} className="absolute right-2 top-2" />
        </RadixDialog.Close>
      </RadixDialog.Content>
    </RadixDialog.Portal>
  );
}

type ScreenDialogContentProps = Omit<ComponentProps<typeof RadixDialog.Content>, "title" | "className" | "style"> & {
  /** 読み上げの名前（見出しは画面に出さず、中身の頭の行が何の画面かを示す）。 */
  title: string;
};

/**
 * 画面いっぱいの窓。いま見えている範囲に合わせて置き（キーボードが出ると、その上までに縮む）、中は呼ぶ側が並べる。
 */
export function ScreenDialogContent({ title, children, ...props }: ScreenDialogContentProps) {
  const visible = useVisualViewport();
  useBackClosesDialog();
  return (
    <RadixDialog.Portal>
      <RadixDialog.Content
        aria-describedby={undefined}
        {...props}
        className="fixed inset-0 z-(--z-floating-panel) flex flex-col bg-surface text-foreground"
        style={visible === null ? undefined : { top: visible.top, bottom: "auto", height: visible.height }}
      >
        <RadixDialog.Title className="sr-only">{title}</RadixDialog.Title>
        {children}
      </RadixDialog.Content>
    </RadixDialog.Portal>
  );
}

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  /** 確かめるボタンの文言（「削除」等）。 */
  confirmLabel: string;
  /** 確かめるボタンの段。消す等の取り消せない操作は既定の`danger`、取り消せる操作（地図を拡大する等）は`primary`。 */
  confirmVariant?: "danger" | "primary";
  onConfirm: () => void;
  /** キャンセル・✕・Esc・外側の押下のどれで閉じても呼ばれる。 */
  onCancel: () => void;
  /** 見出しの問いに添える本文。問いだけで足りれば渡さない。 */
  children?: React.ReactNode;
  onCloseAutoFocus?: DialogContentProps["onCloseAutoFocus"];
}

// 消す等の取り消せない操作や、事故で起きると困る操作の前の確認の窓。確かめるボタンを押したときだけonConfirmを呼び、閉じるのは
// 呼び出し側がopenを下ろして行う。
export function ConfirmDialog({
  open,
  title,
  confirmLabel,
  confirmVariant = "danger",
  onConfirm,
  onCancel,
  children,
  onCloseAutoFocus,
}: ConfirmDialogProps) {
  const t = useTranslations("common");
  return (
    <DialogRoot
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <DialogContent title={title} layer="confirm" onCloseAutoFocus={onCloseAutoFocus}>
        {children && <p className={cn(textVariants({ variant: "hint" }), "mb-3")}>{children}</p>}
        <div className="flex justify-end gap-2">
          <Button usage={t("dialog.cancelUsage")} onClick={onCancel}>
            {t("cancel")}
          </Button>
          <Button usage={t("dialog.confirmUsage")} variant={confirmVariant} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </DialogRoot>
  );
}

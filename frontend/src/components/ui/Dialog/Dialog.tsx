"use client";

import { useTranslations } from "next-intl";
import * as RadixDialog from "@radix-ui/react-dialog";
import type { ComponentProps } from "react";

import { Button, CloseButton } from "@/components/ui/Button/Button";
import { cardVariants } from "@/components/ui/Card/Card";
import { textVariants } from "@/components/ui/Text/Text";
import { useVisualViewport } from "@/hooks/useVisualViewport";
import { cn } from "@/lib/cn";

// ドラッグしない単純なモーダル。titleを必須にして、アクセシブルな名前を型で強いる。

export const DialogRoot = RadixDialog.Root;
/** 窓を開いたときに見出しと一緒に読み上げる本文。 */
export const DialogDescription = RadixDialog.Description;

interface DialogContentProps {
  title: string;
  children: React.ReactNode;
  /** 重なり順（globals.cssの--z-*）。`confirm`は確認の窓と、利用者の操作の結果を知らせる窓で、開いた浮きパネル（「地図に表示する
   * 情報」の一覧・地点の小窓・全面の画面等）があってもその上に出す。 */
  layer?: "panel" | "confirm";
}

const DIALOG_LAYER = { panel: "z-(--z-floating-panel)", confirm: "z-(--z-confirm-dialog)" };

export function DialogContent({ title, children, layer = "panel" }: DialogContentProps) {
  const t = useTranslations("common");
  return (
    <RadixDialog.Portal>
      <RadixDialog.Overlay className={cn("fixed inset-0 bg-black/40", DIALOG_LAYER[layer])} />
      <RadixDialog.Content
        className={cn(
          "fixed left-1/2 top-1/2 w-[min(90vw,28rem)] -translate-x-1/2 -translate-y-1/2",
          DIALOG_LAYER[layer],
          cardVariants({ variant: "float" }),
          "p-4 text-foreground",
        )}
      >
        <RadixDialog.Title className={textVariants({ variant: "heading" })}>{title}</RadixDialog.Title>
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
}: ConfirmDialogProps) {
  const t = useTranslations("common");
  return (
    <DialogRoot
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <DialogContent title={title} layer="confirm">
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

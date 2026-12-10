"use client";

import { useTranslations } from "next-intl";
import * as RadixDialog from "@radix-ui/react-dialog";
import type { ComponentProps } from "react";

import { Button } from "@/components/ui/Button/Button";
import { cardVariants } from "@/components/ui/Card/Card";
import { textVariants } from "@/components/ui/Text/Text";
import { useVisualViewport } from "@/hooks/useVisualViewport";
import { cn } from "@/lib/cn";
import { CloseMark } from "@/components/ui/icons/marks";

// ドラッグしない単純なモーダル。titleを必須にして、アクセシブルな名前を型で強いる。

export const DialogRoot = RadixDialog.Root;
/** 窓を開いたときに見出しと一緒に読み上げる本文。 */
export const DialogDescription = RadixDialog.Description;

interface DialogContentProps {
  title: string;
  children: React.ReactNode;
  className?: string;
}

export function DialogContent({ title, children, className }: DialogContentProps) {
  const t = useTranslations("common");
  return (
    <RadixDialog.Portal>
      <RadixDialog.Overlay className={cn("fixed inset-0 z-(--z-floating-panel)", "bg-black/40")} />
      <RadixDialog.Content
        className={cn(
          "fixed left-1/2 top-1/2 z-(--z-floating-panel) w-[min(90vw,28rem)] -translate-x-1/2 -translate-y-1/2",
          cardVariants({ variant: "float" }),
          "p-4 text-foreground",
          className,
        )}
      >
        <RadixDialog.Title className={cn("text-body", "font-bold")}>{title}</RadixDialog.Title>
        <div className="mt-3">{children}</div>
        <RadixDialog.Close asChild>
          <Button
            usage={t("dialog.closeUsage")}
            variant="ghost"
            size="close"
            aria-label={t("close")}
            className="absolute right-2 top-2"
          >
            <CloseMark />
          </Button>
        </RadixDialog.Close>
      </RadixDialog.Content>
    </RadixDialog.Portal>
  );
}

type ScreenDialogContentProps = Omit<ComponentProps<typeof RadixDialog.Content>, "title"> & {
  /** 読み上げの名前（見出しは画面に出さず、中身の頭の行が何の画面かを示す）。 */
  title: string;
};

/**
 * 画面いっぱいの窓。いま見えている範囲に合わせて置き（キーボードが出ると、その上までに縮む）、中は呼ぶ側が並べる。
 */
export function ScreenDialogContent({ title, children, className, style, ...props }: ScreenDialogContentProps) {
  const visible = useVisualViewport(true);
  return (
    <RadixDialog.Portal>
      <RadixDialog.Content
        aria-describedby={undefined}
        {...props}
        className={cn("fixed inset-0 z-(--z-floating-panel) flex flex-col", "bg-surface text-foreground", className)}
        style={visible === null ? style : { ...style, top: visible.top, bottom: "auto", height: visible.height }}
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
  onConfirm: () => void;
  /** キャンセル・✕・Esc・外側の押下のどれで閉じても呼ばれる。 */
  onCancel: () => void;
  children: React.ReactNode;
}

// 消すなど取り消せない操作の前の確認の窓。確かめるボタンを押したときだけonConfirmを呼び、閉じるのは呼び出し側が
// openを下ろして行う。
export function ConfirmDialog({ open, title, confirmLabel, onConfirm, onCancel, children }: ConfirmDialogProps) {
  const t = useTranslations("common");
  return (
    <DialogRoot
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <DialogContent title={title}>
        <p className={textVariants({ variant: "hint" })}>{children}</p>
        <div className="mt-3 flex justify-end gap-2">
          <Button usage={t("dialog.cancelUsage")} onClick={onCancel}>
            {t("cancel")}
          </Button>
          <Button usage={t("dialog.confirmUsage")} variant="danger" onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </DialogRoot>
  );
}

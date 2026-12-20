"use client";

import * as RadixPopover from "@radix-ui/react-popover";
import { cva, type VariantProps } from "class-variance-authority";
import { createContext, forwardRef, useCallback, useContext, useMemo, useState } from "react";
import { cardVariants } from "@/components/ui/Card/Card";
import { cn } from "@/lib/cn";
import { USAGE_OPENS_ATTRIBUTE, isInUsageGuide, useUsageGuideShown } from "@/components/ui/usageMarks";
import { FloatingWindowBody, InsideFloating, useFloatingWindow } from "@/components/ui/windowLayers";

// 押すと開く浮きパネル（窓の層の「吹き出し」の器）。位置取り・Escで閉じる・外の押しを閉じるだけにする（`modal`）はRadix Popoverが持ち、
// 浮く窓を1つにすることは`components/ui/windowLayers.ts`が持つ。呼ぶ側は閉じ方を書かない。
// 中身はdocument.body直下へ描く（呼び出し側がoverflowで切り取る容器の中にあっても欠けない）。

/** 開いているかと、閉じる手続き。Radix は中身へどちらも渡さない（中身の部品は閉じている間も描かれ、要素だけが描かれない）ので、
 * 根が開け閉めを持って渡す。 */
const PopoverStateContext = createContext({ open: false, close: () => {} });

/** 根。開け閉めは呼ぶ側が持っても（`open`・`onOpenChange`）、任せてもよい。開いている間は、ページのほかを押しても閉じるだけ
 * （`modal`）。説明を見る状態の間に開いたものは、説明を見る状態が押しを受けるので`modal`にせず、閉じるまでそのままにする。 */
export function Popover({
  open,
  defaultOpen = false,
  onOpenChange,
  modal,
  ...props
}: React.ComponentProps<typeof RadixPopover.Root>) {
  const guideShown = useUsageGuideShown();
  const [own, setOwn] = useState(defaultOpen);
  const setOpen = useCallback(
    (next: boolean) => {
      setOwn(next);
      onOpenChange?.(next);
    },
    [onOpenChange],
  );
  const shown = open ?? own;
  // `modal`は開いた時点で決め、開いている間は変えない（変えると Radix が中身を作り直し、打った文字やフォーカスを失う）。
  const [openedModal, setOpenedModal] = useState(!guideShown);
  const [wasShown, setWasShown] = useState(shown);
  if (shown !== wasShown) {
    setWasShown(shown);
    if (shown) setOpenedModal(!guideShown);
  }
  const state = useMemo(() => ({ open: shown, close: () => setOpen(false) }), [shown, setOpen]);
  return (
    <PopoverStateContext.Provider value={state}>
      <RadixPopover.Root
        open={shown}
        onOpenChange={setOpen}
        modal={modal ?? (shown ? openedModal : !guideShown)}
        {...props}
      />
    </PopoverStateContext.Provider>
  );
}

/** 押すと開くボタン。印（`data-usage-opens`）を持ち、説明を見る状態（`components/UsageGuide/UsageGuide.tsx`）は
 * この部品の説明に「中を見る」を出す。 */
export const PopoverTrigger = forwardRef<
  HTMLButtonElement,
  React.ComponentPropsWithoutRef<typeof RadixPopover.Trigger>
>(function PopoverTrigger(props, ref) {
  return <RadixPopover.Trigger ref={ref} {...{ [USAGE_OPENS_ATTRIBUTE]: "" }} {...props} />;
});

/** 押した部品以外の位置へ開くときの目印（`virtualRef`で要素を指す）。 */
export const PopoverAnchor = RadixPopover.Anchor;
/** 浮きパネルから指す先への三角。面と同じ地の色で塗る。 */
export function PopoverArrow({ className, ...props }: React.ComponentProps<typeof RadixPopover.Arrow>) {
  return <RadixPopover.Arrow className={cn("fill-surface", className)} {...props} />;
}

/** 画面の端へ寄せて開くとき、端との間に空ける幅（px。どの浮きパネルも同じ）。 */
const POPOVER_COLLISION_PADDING_PX = 8;

const contentVariants = cva([cardVariants({ variant: "float" }), "text-body px-3 py-2 leading-snug text-foreground"], {
  variants: {
    /** 重なり順（globals.cssの--z-*）。`top`は開いた時点で必ず見えるべきもの（地図の下の板・ダイアログより上）、
     * `header`はヘッダーから開くもの（開発者向けの浮きパネルより下）。 */
    layer: {
      top: "z-(--z-top-popover)",
      header: "z-(--z-header-popover)",
      /** 使い方の説明。開いているほかの浮きパネルの上に出す。 */
      guide: "z-(--z-usage-guide)",
    },
    /** `note`は(i)から開く短い説明。幅を絞り、文字を控えめな色にする。 */
    tone: {
      panel: "",
      note: "max-w-64 text-muted",
      /** 知らせ（使い方の説明等）。部品の浮きパネルと見分ける知らせの面にする。 */
      notice: cardVariants({ variant: "notice" }),
      /** 中身が自分で面を持つとき。面を二重にしない。 */
      bare: "border-0 bg-transparent p-0 shadow-none",
    },
    /** 中身が長くなりうる小窓。開いた向きに空いている高さ（Radix が測る変数）で止め、中を縦へ送る。 */
    scroll: {
      true: "max-h-(--radix-popover-content-available-height) overflow-y-auto",
      false: "",
    },
  },
  defaultVariants: { layer: "top", tone: "panel", scroll: false },
});

interface PopoverContentProps
  extends React.ComponentPropsWithoutRef<typeof RadixPopover.Content>, VariantProps<typeof contentVariants> {}

export const PopoverContent = forwardRef<HTMLDivElement, PopoverContentProps>(function PopoverContent(
  { className, layer, tone, scroll, sideOffset = 6, onInteractOutside, children, ...props },
  ref,
) {
  const { open, close } = useContext(PopoverStateContext);
  // 使い方の説明は、ほかの窓の上に重ねる層で、浮く窓を取り合わない。浮く窓の中で開く吹き出しは、その窓の一部として開く。
  const insideFloating = useContext(InsideFloating);
  useFloatingWindow(open && layer !== "guide" && insideFloating === null, close);
  return (
    <RadixPopover.Portal>
      <RadixPopover.Content
        ref={ref}
        sideOffset={sideOffset}
        collisionPadding={POPOVER_COLLISION_PADDING_PX}
        className={cn(contentVariants({ layer, tone, scroll }), className)}
        onInteractOutside={(event) => {
          // 説明を見る状態の案内・説明の面へフォーカスが移っても閉じない（開いたまま、中の部品の説明を見られる）。呼ぶ側の受け口へも、
          // 外の操作として渡さない。
          if (isInUsageGuide(event.target)) {
            event.preventDefault();
            return;
          }
          onInteractOutside?.(event);
        }}
        {...props}
      >
        {layer === "guide" ? children : <FloatingWindowBody>{children}</FloatingWindowBody>}
      </RadixPopover.Content>
    </RadixPopover.Portal>
  );
});

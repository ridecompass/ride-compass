"use client";

import * as RadixPopover from "@radix-ui/react-popover";
import { cva, type VariantProps } from "class-variance-authority";
import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { cardVariants } from "@/components/ui/Card/Card";
import { cn } from "@/lib/cn";
import { USAGE_OPENS_ATTRIBUTE, isInUsageGuide } from "@/components/ui/usageMarks";
import { InsideFloatingProvider, useFloatingWindow, useInsideFloating } from "@/components/ui/windowLayers";

// 押すと開く浮きパネル（窓の層の「吹き出し」の器）。位置取り・Escで閉じるはRadix Popoverが持ち、浮く窓を1つにすること・外を押した
// 押しを下へ届けないことは`components/ui/windowLayers.ts`が持つ。呼ぶ側は閉じ方を書かない。
// 中身はdocument.body直下へ描く（呼び出し側がoverflowで切り取る容器の中にあっても欠けない）。

interface PopoverState {
  open: boolean;
  close: () => void;
  /** 開いた部品（押すと開くボタンか、横に開く目印の要素）。押し直すと閉じる。 */
  opener: RefObject<HTMLElement | null>;
  setOpener: (element: HTMLElement | null) => void;
}
const PopoverStateContext = createContext<PopoverState | null>(null);

function usePopoverState(): PopoverState {
  const state = useContext(PopoverStateContext);
  if (state === null) throw new Error("Popover の外で吹き出しの部品を使った");
  return state;
}

/** 根。開け閉めは呼ぶ側が持っても（`open`・`onOpenChange`）、任せてもよい。 */
export function Popover({
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof RadixPopover.Root>) {
  const [own, setOwn] = useState(defaultOpen);
  const open = openProp ?? own;
  const latest = useRef(onOpenChange);
  useEffect(() => {
    latest.current = onOpenChange;
  });
  const setOpen = useCallback(
    (next: boolean) => {
      if (openProp === undefined) setOwn(next);
      latest.current?.(next);
    },
    [openProp],
  );
  const opener = useRef<HTMLElement | null>(null);
  const state = useMemo(
    () => ({
      open,
      close: () => setOpen(false),
      opener,
      setOpener: (element: HTMLElement | null) => {
        opener.current = element;
      },
    }),
    [open, setOpen],
  );
  return (
    <PopoverStateContext.Provider value={state}>
      <RadixPopover.Root open={open} onOpenChange={setOpen} {...props} />
    </PopoverStateContext.Provider>
  );
}

/** 要素を、呼ぶ側が渡した ref へ渡す。 */
function passRef<T>(ref: React.ForwardedRef<T>, element: T | null) {
  if (typeof ref === "function") ref(element);
  else if (ref !== null) ref.current = element;
}

/** 開いた部品を、渡された ref と吹き出しの両方へ渡す。 */
function useOpenerRef<T extends HTMLElement>(forwarded: React.ForwardedRef<T>) {
  const { setOpener } = usePopoverState();
  return useCallback(
    (element: T | null) => {
      setOpener(element);
      passRef(forwarded, element);
    },
    [setOpener, forwarded],
  );
}

/** 押すと開くボタン。印（`data-usage-opens`）を持ち、説明を見る状態（`components/UsageGuide/UsageGuide.tsx`）は
 * この部品の説明に「中を見る」を出す。 */
export const PopoverTrigger = forwardRef<
  HTMLButtonElement,
  React.ComponentPropsWithoutRef<typeof RadixPopover.Trigger>
>(function PopoverTrigger(props, ref) {
  return <RadixPopover.Trigger ref={useOpenerRef(ref)} {...{ [USAGE_OPENS_ATTRIBUTE]: "" }} {...props} />;
});

/** 押した部品以外の位置へ開くときの目印（`virtualRef`で要素を指す）。要素を包んだ目印は、開いた部品に数える（押し直すと閉じる）。 */
export const PopoverAnchor = forwardRef<HTMLDivElement, React.ComponentPropsWithoutRef<typeof RadixPopover.Anchor>>(
  function PopoverAnchor(props, ref) {
    const openerRef = useOpenerRef(ref);
    return <RadixPopover.Anchor ref={props.virtualRef === undefined ? openerRef : ref} {...props} />;
  },
);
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
  forwarded,
) {
  const { open, close, opener } = usePopoverState();
  const content = useRef<HTMLDivElement | null>(null);
  const ref = useCallback(
    (element: HTMLDivElement | null) => {
      content.current = element;
      passRef(forwarded, element);
    },
    [forwarded],
  );
  // 使い方の説明は、ほかの窓の上に重ねる層で、浮く窓を取り合わない。浮く窓の中で開く吹き出しは、その窓の一部として開く。
  const insideFloating = useInsideFloating();
  const exclusive = layer !== "guide" && !insideFloating;
  useFloatingWindow(exclusive && open, {
    close,
    contains: (target) => content.current?.contains(target) === true || opener.current?.contains(target) === true,
    holdsOutsidePress: true,
  });
  return (
    <RadixPopover.Portal>
      <RadixPopover.Content
        ref={ref}
        sideOffset={sideOffset}
        collisionPadding={POPOVER_COLLISION_PADDING_PX}
        className={cn(contentVariants({ layer, tone, scroll }), className)}
        onInteractOutside={(event) => {
          // 説明を見る状態の案内・説明の面を押しても、そこへフォーカスが移っても閉じない（開いたまま、中の部品の説明を見られる）。
          // 開いた部品を押したときも、ここでは閉じず、その部品の押しに任せる（押し直すと閉じる。閉じてすぐ開き直さない）。
          // 呼ぶ側の受け口へも、外の操作として渡さない。
          const target = event.target;
          if (isInUsageGuide(target) || (target instanceof Node && opener.current?.contains(target) === true)) {
            event.preventDefault();
            return;
          }
          onInteractOutside?.(event);
        }}
        {...props}
      >
        <InsideFloatingProvider value={layer !== "guide"}>{children}</InsideFloatingProvider>
      </RadixPopover.Content>
    </RadixPopover.Portal>
  );
});

"use client";

import * as RadixToggle from "@radix-ui/react-toggle";
import { cva, type VariantProps } from "class-variance-authority";
import { forwardRef } from "react";
import { cn } from "@/lib/cn";
import { typeRole } from "@/components/ui/Text/Text";
import { pressable } from "@/components/ui/Button/Button";

// 押して切り替えるボタン（ON/OFF）。押下状態の表示（aria-pressed・data-state）とキーボード操作は
// Radix Toggleが持つ。
//
// 押下状態は呼び出し側が`pressed`で完全に持ち、`onClick`で変える（`onPressedChange`を使わない）。
// `<summary>`の中に置く呼び出し側が`event.preventDefault()`で親のdetails開閉を止めることがあり、
// Radixは既定動作を止められたイベントでは内部の切り替えを飛ばすため。
const toggleVariants = cva(cn(pressable, "justify-center gap-1 border disabled:text-neutral"), {
  variants: {
    variant: {
      /** レイヤーのON/OFFのような、1つの対象を出す・隠すチップ。 */
      chip: cn(
        typeRole.body,
        "min-h-9 rounded-full border-border-strong bg-surface px-3.5 text-foreground shadow-float data-[state=on]:border-accent data-[state=on]:bg-accent data-[state=on]:text-white",
      ),
      /** メニューの1行。ONの間はアクセント色の文字。 */
      menu: cn(
        typeRole.body,
        "min-h-9 justify-start gap-2 rounded-sm border-0 bg-transparent px-1 text-left text-foreground hover:bg-surface-2 data-[state=on]:text-accent-text",
      ),
      /** 枠の付いた文字の入り切り（条件タブの「距離を決める」）。ONの間は薄いアクセントの地と枠。 */
      outline: cn(
        typeRole.body,
        "min-h-9 rounded-sm border-border-strong bg-transparent px-3.5 text-inherit data-[state=on]:border-accent data-[state=on]:bg-accent-bg data-[state=on]:text-accent-text",
      ),
      /** 形を中身と呼び出し側に任せる（アイコン＋ラベルの地図チップ等）。 */
      plain: "border-0 bg-transparent text-inherit [&_svg]:size-auto",
    },
  },
  defaultVariants: { variant: "chip" },
});

interface ToggleProps
  extends
    Omit<React.ComponentPropsWithoutRef<typeof RadixToggle.Root>, "onPressedChange" | "defaultPressed">,
    VariantProps<typeof toggleVariants> {
  pressed: boolean;
  /** 使い方の文（`Button`の`usage`と同じ）。 */
  usage: string | null;
}

export const Toggle = forwardRef<HTMLButtonElement, ToggleProps>(function Toggle(
  { className, variant, type = "button", usage, ...props },
  ref,
) {
  return (
    <RadixToggle.Root
      ref={ref}
      type={type}
      className={cn(toggleVariants({ variant }), className)}
      data-usage={usage ?? undefined}
      {...props}
    />
  );
});

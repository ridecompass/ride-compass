import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from "react";

import { pressable } from "@/components/ui/Button/Button";
import { line } from "@/components/ui/surface";
import { typeRole } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";

// 1つを選ぶカードの横の並び（候補の一覧）。一覧の項目ごとに「選ぶ」ボタン（`aria-pressed`）を置き、群の区切りの線と、カードの下の帯を
// 項目と並べて持つ。選んだものへの操作は、並びの外に置く。

/** カードの並び。幅に収まらない分は横へ送り、右端を薄くして続きがあることを示す。右の余白は薄めた幅と同じで、送り切ると最後の
 * カードが薄まらずに見える。 */
export const ChoiceCards = forwardRef<HTMLUListElement, ComponentPropsWithoutRef<"ul">>(function ChoiceCards(
  { className, ...props },
  ref,
) {
  return (
    <ul
      ref={ref}
      className={cn(
        "m-0 flex list-none gap-1.5 overflow-x-auto py-0 pr-6 pl-0 [mask-image:linear-gradient(to_right,black_calc(100%_-_1.5rem),transparent)] [scrollbar-width:none]",
        className,
      )}
      {...props}
    />
  );
});

/** 並びの中の群の区切りの細い線（読み上げには出さない）。 */
export function ChoiceCardsDivider() {
  return <li aria-hidden className={cn("w-px flex-none self-stretch", line.rule)} />;
}

interface ChoiceCardProps extends Omit<ComponentPropsWithoutRef<"button">, "children"> {
  selected: boolean;
  /** 使い方の文（`Button`の`usage`と同じ）。 */
  usage: string;
  /** 選ぶボタンの中身（カードの数字）。 */
  children: ReactNode;
  /** カードのいちばん下に引く細い帯の色（無ければ引かない）。帯は見た目だけで、同じことを数字でも出しておく。 */
  bandColor?: string;
}

/** 1枚のカード。選んだカードは、枠の代わりに内側の太い線と地の色で示す（枠の太さを変えると、選ぶたびに中身が動く）。`ref`は選ぶボタン。 */
export const ChoiceCard = forwardRef<HTMLButtonElement, ChoiceCardProps>(function ChoiceCard(
  { selected, usage, bandColor, className, children, ...props },
  ref,
) {
  return (
    <li
      // 中身の幅を下限に、並びの幅が余れば等しく伸びて埋める（縮めず、収まらない分は横へ送る）。
      className={cn(
        "flex min-w-24 flex-[1_0_auto] flex-col overflow-hidden rounded-sm border",
        selected ? "border-transparent bg-accent-bg inset-ring-2 inset-ring-accent-strong" : "border-border",
      )}
    >
      <button
        ref={ref}
        type="button"
        aria-pressed={selected}
        data-usage={usage}
        className={cn(
          typeRole.body,
          pressable,
          "flex-col items-stretch border-0 bg-transparent px-2 py-1 text-left font-bold text-muted tabular-nums aria-pressed:text-accent-text",
          className,
        )}
        {...props}
      >
        {children}
      </button>
      {bandColor && <span aria-hidden className="mt-auto h-1 flex-none" style={{ backgroundColor: bandColor }} />}
    </li>
  );
});

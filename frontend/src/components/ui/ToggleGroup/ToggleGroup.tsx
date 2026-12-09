"use client";

import * as RadixToggleGroup from "@radix-ui/react-toggle-group";
import { cva, type VariantProps } from "class-variance-authority";
import { createContext, useContext } from "react";
import { cn } from "@/lib/cn";
import { typeRole } from "@/components/ui/Text/Text";

// 並んだ選択肢から1つを選ぶ。選択状態（role="radio"・aria-checked・data-state）と矢印キーでの
// 移動はRadix ToggleGroupが持つ。
const groupVariants = cva("inline-flex", {
  variants: {
    variant: {
      /** 横に並ぶ切り替え。置き場より広ければ、各項目の文字を折り返して置き場の幅に収める。 */
      segmented: "max-w-full overflow-hidden rounded-sm border border-[var(--color-border)]",
      /** 札を並べて選ぶ（レンズの軸・候補数）。札の角はパネルのほかのボタン（`Button`）と同じ角丸。 */
      chips: "w-full flex-wrap gap-1",
      /** 1本の目盛りの上の点から選ぶ（並びに大小の向きがある段）。目盛りの線を項目の後ろに引き、項目の中身は呼ぶ側が描く。 */
      scale:
        "relative items-center before:absolute before:inset-x-3 before:top-1/2 before:h-px before:-translate-y-1/2 before:bg-[var(--color-muted)]",
    },
  },
  defaultVariants: { variant: "segmented" },
});

const itemVariants = cva(
  "inline-flex min-h-11 min-w-11 cursor-pointer items-center border-0 transition-colors disabled:cursor-default disabled:opacity-50",
  {
    variants: {
      variant: {
        segmented: cn(
          typeRole.body,
          "justify-center bg-transparent px-3 text-center text-[var(--foreground)] data-[state=on]:bg-[var(--color-accent)] data-[state=on]:text-white",
        ),
        chips:
          "gap-1 whitespace-nowrap rounded-sm border border-[var(--color-border)] bg-transparent px-3 text-inherit hover:bg-[var(--color-surface-hover)] data-[state=on]:border-[var(--color-accent)] data-[state=on]:bg-[var(--color-accent-soft)] data-[state=on]:font-semibold",
        scale: "relative justify-center bg-transparent p-0",
      },
    },
    defaultVariants: { variant: "segmented" },
  },
);

type Variant = NonNullable<VariantProps<typeof groupVariants>["variant"]>;
const VariantContext = createContext<Variant>("segmented");

interface ToggleGroupProps extends VariantProps<typeof groupVariants> {
  value: string;
  onValueChange: (value: string) => void;
  "aria-label": string;
  className?: string;
  /** 使い方の文（`Button`の`usage`と同じ）。文を持たない選択肢を押したときも、これを出す。 */
  usage: string | null;
  /** 選んでいる項目をもう一度押すと外せる（`onValueChange`へ空文字を渡す）。無ければ外せない。 */
  deselectable?: boolean;
  children: React.ReactNode;
}

export function ToggleGroup({
  variant,
  value,
  onValueChange,
  className,
  usage,
  deselectable,
  children,
  ...props
}: ToggleGroupProps) {
  const v = variant ?? "segmented";
  return (
    <VariantContext.Provider value={v}>
      <RadixToggleGroup.Root
        type="single"
        value={value}
        onValueChange={(next) => {
          if (next === "" && !deselectable) return;
          onValueChange(next);
        }}
        className={cn(groupVariants({ variant: v }), className)}
        data-usage={usage ?? undefined}
        {...props}
      >
        {children}
      </RadixToggleGroup.Root>
    </VariantContext.Provider>
  );
}

interface ToggleGroupItemProps extends React.ComponentPropsWithoutRef<typeof RadixToggleGroup.Item> {
  value: string;
  /** 使い方の文（`Button`の`usage`と同じ）。 */
  usage?: string;
}

export function ToggleGroupItem({ className, usage, ...props }: ToggleGroupItemProps) {
  const variant = useContext(VariantContext);
  return <RadixToggleGroup.Item className={cn(itemVariants({ variant }), className)} data-usage={usage} {...props} />;
}

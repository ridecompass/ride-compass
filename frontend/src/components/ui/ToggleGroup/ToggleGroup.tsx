"use client";

import * as RadixToggleGroup from "@radix-ui/react-toggle-group";
import { cva, type VariantProps } from "class-variance-authority";
import { createContext, useContext } from "react";
import { cn } from "@/lib/cn";

import { pressable } from "@/components/ui/Button/Button";

// 並んだ選択肢から1つを選ぶ。選択状態（role="radio"・aria-checked・data-state）と矢印キーでの
// 移動はRadix ToggleGroupが持つ。
const groupVariants = cva("inline-flex", {
  variants: {
    variant: {
      /** 横に並ぶ切り替え。置き場より広ければ、各項目の文字を折り返して置き場の幅に収める。 */
      segmented: "max-w-full overflow-hidden rounded-sm border border-border",
      /** 脇の段の切り替え（周回か目的地か等、主役の前に決める形）。`segmented`を 28px にしたもの。 */
      compact: "max-w-full overflow-hidden rounded-sm border border-border",
      /** 札を並べて選ぶ（レンズの軸・候補数）。札の角はパネルのほかのボタン（`Button`）と同じ角丸。 */
      chips: "w-full flex-wrap gap-1",
      /** 縦に並ぶ行から1つ選ぶ（行の頭に`RadioMark`を置く）。 */
      radioList: "w-full flex-col",
      /** 並べ方も項目の見た目も、呼ぶ側が決める（段の行・積んだ分銅）。 */
      bare: "",
      /** 1本の目盛りの上の点から選ぶ（並びに大小の向きがある段）。目盛りの線を項目の後ろに引き、項目の中身は呼ぶ側が描く。 */
      scale:
        "relative items-center before:absolute before:inset-x-3 before:top-1/2 before:h-px before:-translate-y-1/2 before:bg-muted",
    },
  },
  defaultVariants: { variant: "segmented" },
});

const itemVariants = cva(cn(pressable, "border-0 disabled:opacity-50"), {
  variants: {
    variant: {
      segmented:
        "text-body min-h-9 shrink justify-center bg-transparent px-3 text-center whitespace-normal text-foreground data-[state=on]:bg-accent data-[state=on]:text-white",
      compact:
        "text-hint min-h-7 shrink justify-center bg-transparent px-2.5 text-center font-semibold whitespace-normal text-foreground data-[state=on]:bg-accent data-[state=on]:text-white",
      chips:
        "min-h-9 gap-1 whitespace-nowrap rounded-sm border border-border bg-transparent px-3 text-inherit hover:bg-surface-hover data-[state=on]:border-accent data-[state=on]:bg-accent-soft data-[state=on]:font-bold",
      bare: "justify-center bg-transparent p-0 hover:bg-surface-hover [&_svg]:size-auto",
      scale: "relative justify-center bg-transparent p-0 [&_svg]:size-auto",
      radioList:
        "group min-h-9 justify-start gap-1.5 bg-transparent px-1 py-1 text-left whitespace-normal hover:bg-surface-hover data-[state=on]:bg-accent-bg data-[state=on]:font-bold",
    },
  },
  defaultVariants: { variant: "segmented" },
});

type Variant = NonNullable<VariantProps<typeof groupVariants>["variant"]>;
const VariantContext = createContext<Variant>("segmented");

interface ToggleGroupProps extends VariantProps<typeof groupVariants> {
  value: string;
  onValueChange: (value: string) => void;
  "aria-label": string;
  className?: string;
  /** 使い方の文（`Button`の`usage`と同じ）。文を持たない選択肢を押したときも、これを出す。 */
  usage: string;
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
        data-usage={usage}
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

/** `radioList`の行の頭の、1つだけ選ぶ印。選ぶと太い縁の丸になる。 */
export function RadioMark() {
  return (
    <span
      aria-hidden="true"
      className="size-3.5 flex-shrink-0 rounded-full border-2 border-border-strong group-data-[state=on]:border-5 group-data-[state=on]:border-accent"
    />
  );
}

export function ToggleGroupItem({ className, usage, ...props }: ToggleGroupItemProps) {
  const variant = useContext(VariantContext);
  return <RadixToggleGroup.Item className={cn(itemVariants({ variant }), className)} data-usage={usage} {...props} />;
}

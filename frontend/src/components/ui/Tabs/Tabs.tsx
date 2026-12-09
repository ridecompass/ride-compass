"use client";

import * as RadixTabs from "@radix-ui/react-tabs";
import { cva, type VariantProps } from "class-variance-authority";
import { createContext, forwardRef, useContext, type ReactNode } from "react";
import { cn } from "@/lib/cn";
import { typeRole } from "@/components/ui/Text/Text";
import { pressable } from "@/components/ui/Button/Button";

// タブ。選択状態・矢印キーでの移動・パネルの出し分けはRadix Tabsが持つ。Root・Contentは
// 見た目を持たないのでRadixのものをそのまま使い、見た目を持つ列とタブだけをここに置く。
//
// 選択中のタブは下線（カードでは内側の線）に加えて背景も変える。ダークモードでは、選択中の
// アクセント色と非選択の灰色の文字の差が小さく、線だけでは選択中が読み取れない。
export const Tabs = RadixTabs.Root;
export const TabsContent = RadixTabs.Content;

const listVariants = cva("flex", {
  variants: {
    variant: {
      /** 横に並ぶタブ。狭い画面では折り返さずに列ごと横へ流す（1本が2行の高さになると本文の前に画面を使い切る）。 */
      underline: "gap-1 overflow-x-auto border-b border-border",
      /** 横に並ぶカードのタブ（1枚1候補）。幅に収まらない分は横へ送り、右端を薄くして続きがあることを示す。右の余白は
       * 薄めた幅と同じで、送り切ると最後のカードが薄まらずに見える。 */
      cards:
        "gap-1.5 overflow-x-auto pr-6 [mask-image:linear-gradient(to_right,black_calc(100%_-_1.5rem),transparent)] [scrollbar-width:none]",
      /** 見出しの行に並べる、幅を取らないタブ。薄い地の帯の上に並べ、選んだタブだけを札として浮かせる（下線だけでは、詰めた
       * 間隔のタブが1続きの語に読める）。収まらなければ帯の中だけを横へ流す（隣の操作に重ねない）。文字は小さくしない。 */
      segmented: "min-w-0 gap-0.5 overflow-x-auto rounded-md bg-surface-hover p-0.5 [scrollbar-width:none]",
      /** 図の上の角に重ねる小さな切り替え（道のりのグラフ）。下の図が透けすぎないよう、地を少しだけ透かす。 */
      overlay: "overflow-hidden rounded-full border border-border bg-background/85",
    },
  },
  defaultVariants: { variant: "underline" },
});

const triggerVariants = cva(
  cn(
    typeRole.body,
    pressable,
    "border-0 bg-transparent font-bold text-muted data-[state=active]:text-accent-text disabled:text-border",
  ),
  {
    variants: {
      variant: {
        underline:
          "-mb-px flex-none rounded-t-sm border-b-2 border-transparent px-3 data-[state=active]:border-accent-strong data-[state=active]:bg-accent-bg",
        // カードの枠と選んだときの見た目は、外の箱（`TabsCard`）が持つ。
        cards: "flex-col items-stretch px-2 pt-1.5 text-left tabular-nums",
        segmented: "flex-none rounded-sm px-2 data-[state=active]:bg-accent-bg data-[state=active]:shadow-sm",
        // 1つを選ぶ切り替え（`ToggleGroup`の`segmented`）と同じく、選んだ方を地の色で示す。
        overlay: cn(
          typeRole.hint,
          "flex-none px-3 font-normal text-foreground data-[state=active]:bg-accent data-[state=active]:text-white",
        ),
      },
    },
    defaultVariants: { variant: "underline" },
  },
);

type Variant = NonNullable<VariantProps<typeof listVariants>["variant"]>;
const VariantContext = createContext<Variant>("underline");

interface TabsListProps
  extends React.ComponentPropsWithoutRef<typeof RadixTabs.List>, VariantProps<typeof listVariants> {}

export const TabsList = forwardRef<HTMLDivElement, TabsListProps>(function TabsList(
  { className, variant, ...props },
  ref,
) {
  const v = variant ?? "underline";
  return (
    <VariantContext.Provider value={v}>
      <RadixTabs.List ref={ref} className={cn(listVariants({ variant: v }), className)} {...props} />
    </VariantContext.Provider>
  );
});

interface TabsTriggerProps extends React.ComponentPropsWithoutRef<typeof RadixTabs.Trigger> {
  /** 使い方の文（`Button`の`usage`と同じ）。 */
  usage: string | null;
}

export const TabsTrigger = forwardRef<HTMLButtonElement, TabsTriggerProps>(function TabsTrigger(
  { className, usage, ...props },
  ref,
) {
  const variant = useContext(VariantContext);
  return (
    <RadixTabs.Trigger
      ref={ref}
      className={cn(triggerVariants({ variant }), className)}
      data-usage={usage ?? undefined}
      {...props}
    />
  );
});

/** 選んだカードは、枠の代わりに内側の太い線と地の色で示す（枠の太さを変えると、選ぶたびに中身が動く）。 */
const cardFrame =
  "flex w-36 flex-none flex-col overflow-hidden rounded-sm border border-border has-data-[state=active]:border-transparent has-data-[state=active]:bg-accent-bg has-data-[state=active]:inset-ring-2 has-data-[state=active]:inset-ring-accent-strong";

interface TabsCardProps extends TabsTriggerProps {
  /** カードの中、押せる所の下に置く操作（選んだカードにだけ出す操作等）。タブの中にボタンを入れ子にしないよう、押せる所の外に置く。 */
  action?: ReactNode;
}

/** `cards`の列に並べる1枚のカード。押せる所（タブ）と、その下の操作を1つの枠に収める。 */
export const TabsCard = forwardRef<HTMLButtonElement, TabsCardProps>(function TabsCard({ action, ...props }, ref) {
  return (
    <div className={cardFrame}>
      <TabsTrigger ref={ref} {...props} />
      {action && <div className="flex flex-col px-2 pb-2">{action}</div>}
    </div>
  );
});

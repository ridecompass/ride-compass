import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from "react";

import { pressable } from "@/components/ui/Button/Button";

import { cn } from "@/lib/cn";

// 1つを選ぶカードの横の並び（候補の一覧）。一覧の項目ごとに「選ぶ」ボタン（`aria-pressed`）を置き、群の区切りの線と、カードの上の縁の名前と印・
// 下の帯を項目と並べて持つ。選んだものへの操作は、並びの外に置く。

/** カードの横1列の並び。幅に収まらない分は横へ送り、右端を薄くして続きがあることを示す。右の余白は薄めた幅と同じで、送り切ると最後の
 * 1つが薄まらずに見える。上の余白は、カードの上の縁からはみ出す名前と印の分（横へ送る並びは縦にはみ出した所も切る）。 */
export const ChoiceCards = forwardRef<HTMLUListElement, Omit<ComponentPropsWithoutRef<"ul">, "className">>(
  function ChoiceCards(props, ref) {
    return (
      <ul
        ref={ref}
        className="m-0 flex list-none gap-1.5 overflow-x-auto pt-2.5 pr-6 pb-0 pl-0 [mask-image:linear-gradient(to_right,black_calc(100%_-_1.5rem),transparent)] [scrollbar-width:none]"
        {...props}
      />
    );
  },
);

/** 並びの中の群の区切りの細い線（読み上げには出さない）。 */
export function ChoiceCardsDivider() {
  return <li aria-hidden className="w-px flex-none self-stretch bg-border" />;
}

interface ChoiceCardProps extends Omit<ComponentPropsWithoutRef<"button">, "children" | "className"> {
  selected: boolean;
  /** 使い方の文（`Button`の`usage`と同じ）。 */
  usage: string;
  /** 選ぶボタンの中身（カードの数字）。 */
  children: ReactNode;
  /** カードのいちばん下に引く細い帯の色。帯は見た目だけで、同じことを数字でも出しておく。色が無ければ、帯の高さだけを空ける。 */
  bandColor: string | undefined;
  /** カードの上の縁の左に載せる名前。 */
  name: string;
  /** 名前の右に並べる印（無ければ載せない）。意味は印の側が読み上げの名前に持つ。 */
  marks?: ReactNode;
}

/** 1枚のカード。幅は、名前の横に短い印が1つ入る幅を下限に中身へ合わせ（印のあるカードだけが伸びて、並びが不ぞろいにならない）、選んだカードはアクセントの枠と地の色と文字の濃さで示す（枠は内側へ重ねて太く見せる。枠の太さを変えると、選ぶたびに中身が動く）。`ref`は選ぶボタン。 */
export const ChoiceCard = forwardRef<HTMLButtonElement, ChoiceCardProps>(function ChoiceCard(
  { selected, usage, bandColor, name, marks, children, ...props },
  ref,
) {
  return (
    <li
      // 中身の幅で並べる（縮めず、収まらない分は横へ送る）。
      className={cn(
        "flex min-w-18.5 flex-none flex-col rounded-sm border",
        selected ? "border-accent bg-accent-bg inset-ring inset-ring-accent" : "border-border",
      )}
    >
      <button
        ref={ref}
        type="button"
        aria-pressed={selected}
        data-usage={usage}
        className={cn(
          "text-heading",
          pressable,
          "min-h-9 flex-col items-stretch justify-center rounded-t-sm border-0 bg-transparent px-2.5 pt-2.5 text-left font-bold text-muted tabular-nums aria-pressed:text-foreground",
        )}
        {...props}
      >
        {/* 名前と印はボタンの中に置き、読み上げの名前に含める。上の縁へは負の余白で
            引き上げ、カードの幅に数える（印の多いカードが、隣の名前に重ならない）。 */}
        <span className="-mx-1 -mt-5 flex items-center gap-0.5 [&_svg]:size-auto">
          <span
            className={cn(
              "text-caption inline-flex h-5 min-w-5 items-center justify-center rounded-full border px-1.5",
              selected ? "border-accent bg-accent text-white" : "border-neutral bg-surface text-foreground",
            )}
          >
            {name}
          </span>{" "}
          {marks}
        </span>{" "}
        {children}
      </button>
      <span aria-hidden className="mt-auto h-1 flex-none rounded-b-sm" style={{ backgroundColor: bandColor }} />
    </li>
  );
});

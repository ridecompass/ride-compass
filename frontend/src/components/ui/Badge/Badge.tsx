import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/cn";

// 行や名前の横に添える短い札（「未使用」「非表示」「合成」等）。
export const badgeVariants = cva(
  "text-caption inline-flex shrink-0 items-center whitespace-nowrap rounded-sm px-1 leading-snug",
  {
    variants: {
      variant: {
        /** 使われていない・注意して読む。 */
        warning: "bg-warning-soft text-warning-strong",
        /** 状態の添え書き（非表示等）。 */
        outline: "rounded-full border border-border-strong px-1.5 text-neutral",
        /** 補足の区別（合成・最速等）。 */
        muted: "bg-surface-2 text-muted",
        /** 一覧の中で勧める1つ。 */
        recommended: "rounded-full bg-recommended px-1.5 font-bold text-white",
        /** 地図の上に浮かべる名前の札（選んでいる候補の名前）。地図のどの色の上でも読めるよう、地の色の面に縁と影を付ける。 */
        mapTag: "rounded-full border border-accent-strong bg-background px-2 font-bold text-accent-text shadow-float",
        /** 一覧の中で、直前の操作で軽いものに替わった・新しく足された。 */
        renewed: "rounded-full bg-better-soft px-1.5 font-bold text-better",
        added: "rounded-full bg-accent-soft px-1.5 font-bold text-accent-text",
        /** ボタンの角か、名前の隣に置く件数。 */
        count: "h-3.5 min-w-3.5 justify-center rounded-full bg-accent px-0.5 leading-3.5 text-white",
      },
    },
    defaultVariants: { variant: "muted" },
  },
);

interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}

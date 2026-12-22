import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/cn";

// 本文の中に置く、目に留めてほしい1かたまり（判定の結果・注意・失敗）。
export const calloutVariants = cva("text-body rounded-sm p-2", {
  variants: {
    tone: {
      neutral: "bg-surface-2 text-muted",
      warning: "border border-warning text-warning-strong",
      // 失敗の知らせ。赤は面と左の帯で示し、文字は本文の色で読ませる。
      danger: "border-l-4 border-l-danger-text bg-danger-muted text-foreground",
    },
  },
  defaultVariants: { tone: "neutral" },
});

interface CalloutProps extends React.HTMLAttributes<HTMLDivElement>, VariantProps<typeof calloutVariants> {}

export function Callout({ className, tone, ...props }: CalloutProps) {
  return <div className={cn(calloutVariants({ tone }), className)} {...props} />;
}

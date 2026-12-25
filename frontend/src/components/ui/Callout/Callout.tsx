import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/cn";

/** 説明・今の状態の知らせの面と左の帯。 */
export const NOTICE_FACE = "border-l-4 border-l-notice-edge bg-notice";

// 板・窓の本文の中に置く知らせの1かたまり。意味は面の色と左の帯の色で示し、文字は本文の色で読ませる。
export const calloutVariants = cva("text-body rounded-md p-2 text-foreground", {
  variants: {
    tone: {
      neutral: "bg-surface-2 text-muted",
      /** 説明・今の状態の知らせ。 */
      info: NOTICE_FACE,
      warning: "border-l-4 border-l-warning bg-warning-soft",
      danger: "border-l-4 border-l-danger-text bg-danger-muted",
    },
  },
  defaultVariants: { tone: "neutral" },
});

interface CalloutProps extends React.HTMLAttributes<HTMLDivElement>, VariantProps<typeof calloutVariants> {}

export function Callout({ className, tone, ...props }: CalloutProps) {
  return <div className={cn(calloutVariants({ tone }), className)} {...props} />;
}

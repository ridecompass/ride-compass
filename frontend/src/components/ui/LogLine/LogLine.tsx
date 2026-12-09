import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/cn";
import { typeRole } from "@/components/ui/Text/Text";

// ログの1行。重大度（エラー・警告）の行だけを、左の線と色で目立たせる。
const logLineVariants = cva(
  cn(typeRole.caption, "border-l-2 border-transparent px-1 py-px font-mono leading-snug whitespace-pre-wrap break-all"),
  {
    variants: {
      tone: {
        normal: "",
        warning: "border-warning-strong bg-warning-soft text-warning-strong",
        error: "border-danger bg-danger-muted font-semibold text-danger-text",
      },
    },
    defaultVariants: { tone: "normal" },
  },
);

interface LogLineProps extends React.HTMLAttributes<HTMLDivElement>, VariantProps<typeof logLineVariants> {}

export function LogLine({ className, tone, ...props }: LogLineProps) {
  return <div className={cn(logLineVariants({ tone }), className)} {...props} />;
}

import { textVariants } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";

// 表示中の結果について注意を促す1行（条件のずれ・補正・欠けたデータ）。誤り（`ErrorText`）と違い操作を止めないので、
// 割り込まずに読み上げる`status`で出す。
export default function WarningText({ children }: { children: React.ReactNode }) {
  return (
    <p role="status" className={cn(textVariants({ variant: "warning" }), "m-0")}>
      {children}
    </p>
  );
}

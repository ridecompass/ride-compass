import { Callout } from "@/components/ui/Callout/Callout";

// 表示中の結果について注意を促す1行（補正・欠けたデータ）。誤り（`ErrorText`）と違い操作を止めないので、
// 割り込まずに読み上げる`status`で出す。
export default function WarningText({ children }: { children: React.ReactNode }) {
  return (
    <Callout role="status" tone="warning">
      {children}
    </Callout>
  );
}

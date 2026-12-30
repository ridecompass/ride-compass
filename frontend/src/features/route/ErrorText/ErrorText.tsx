import { Callout } from "@/components/ui/Callout/Callout";

// 入力エラー・操作エラーの共通表示（role=alert・操作した箇所の直下に置く原則）。
export default function ErrorText({ children }: { children: React.ReactNode }) {
  return (
    <Callout role="alert" tone="danger" className="mt-1">
      {children}
    </Callout>
  );
}

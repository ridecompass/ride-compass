"use client";

import { useTranslations } from "next-intl";
import { useDebugEnabled } from "@/hooks/useDebugLog";
import { setDebugEnabled } from "@/lib/debugLog";
import { Checkbox } from "@/components/ui/Checkbox/Checkbox";
import { typeRole } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";

// 管理画面に置く小さなトグル。オンにすると地図イベント・外部API呼び出しの詳細ログを
// DebugConsole（地図の画面のメニューから開く）とブラウザコンソールの両方に出す（`lib/debugLog.ts`）。
export default function DebugPanel() {
  const t = useTranslations("admin.developer");
  const enabled = useDebugEnabled();

  return (
    <label className={cn(typeRole.body, "flex items-center gap-1")}>
      <Checkbox checked={enabled} onCheckedChange={setDebugEnabled} aria-label={t("debugLog")} />
      {t("debugLog")}
    </label>
  );
}

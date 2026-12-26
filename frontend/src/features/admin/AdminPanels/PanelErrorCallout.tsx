"use client";

import { useTranslations } from "next-intl";
import { Callout } from "@/components/ui/Callout/Callout";
import { Button } from "@/components/ui/Button/Button";

/** 管理のパネルの取得・保存の失敗の文。`onReload`を渡すと、読み直すボタンを添える（まだ何も読めていないとき）。失敗が無ければ出さない。 */
export function PanelErrorCallout({ error, onReload }: { error: string | null; onReload: (() => void) | null }) {
  const t = useTranslations("admin");
  if (!error) return null;
  return (
    <Callout tone="danger" className="flex flex-wrap items-center gap-2">
      {error}
      {onReload !== null && (
        <Button usage={null} className="flex-none" onClick={onReload}>
          {t("reload")}
        </Button>
      )}
    </Callout>
  );
}

"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

import { Button } from "@/components/ui/Button/Button";
import { ConfirmDialog } from "@/components/ui/Dialog/Dialog";
import { GuideText } from "@/components/ui/GuideText/GuideText";
import { DeleteSavedIcon } from "@/components/ui/icons/lucideIcons";
import InfoPopover from "@/components/ui/InfoPopover/InfoPopover";
import { textVariants } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";

interface SavedListProps<T extends { name: string }> {
  items: T[];
  /** 保存したものの呼び名（「地点」「設定」）。空の案内と消す確認の文に入る。 */
  noun: string;
  /** 空のときに(i)の奥へ置く、保存の仕方。 */
  howToSave: string;
  /** 行の名前の欄（消す操作の前に置く）。 */
  renderMain: (item: T) => React.ReactNode;
  /** 名前の欄と消す操作の間に置く、行ごとの操作。 */
  renderActions?: (item: T) => React.ReactNode;
  onRemove: (item: T) => void;
  /** 消す前に確かめる窓を開くか。名前を付けて作ったもの（設定）は確かめ、すぐ保存し直せるもの（地点）は確かめずに消す
   * （docs/modules/frontend/frontend-design-system.md「5. 意図的に作らない・統合しないもの」）。 */
  confirmRemove: boolean;
}

// 「保存済み」タブの一覧（地点・設定）。名前で見分け、行の右のごみ箱で消す——一覧の形と消すボタンを1か所に持ち、地点と設定で
// 違って見えないようにする。
export default function SavedList<T extends { name: string }>({
  items,
  noun,
  howToSave,
  renderMain,
  renderActions,
  onRemove,
  confirmRemove,
}: SavedListProps<T>) {
  const t = useTranslations("route.savedList");
  const [removing, setRemoving] = useState<T | null>(null);

  return (
    <>
      {items.length === 0 ? (
        <p className={textVariants({ variant: "hint" })}>
          {t("empty", { noun })}
          <InfoPopover triggerAriaLabel={t("howToSave", { noun })} triggerClassName="ml-1 align-middle">
            <GuideText text={howToSave} />
          </InfoPopover>
        </p>
      ) : (
        <ul className="flex flex-col gap-1">
          {items.map((item) => (
            <li
              key={item.name}
              className={cn("flex items-center gap-1 px-1.5 py-1", "rounded-sm border border-border")}
            >
              {renderMain(item)}
              {renderActions?.(item)}
              <Button
                usage={t("removeUsage", { confirm: String(confirmRemove) })}
                variant="ghost"
                aria-label={t("remove", { name: item.name })}
                aria-haspopup={confirmRemove ? "dialog" : undefined}
                aria-expanded={confirmRemove ? removing?.name === item.name : undefined}
                onClick={() => (confirmRemove ? setRemoving(item) : onRemove(item))}
              >
                <DeleteSavedIcon />
                {t("removeLabel")}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={removing !== null}
        title={t("removeTitle", { name: removing?.name ?? "" })}
        confirmLabel={t("removeConfirm")}
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (removing === null) return;
          setRemoving(null);
          onRemove(removing);
        }}
      >
        {t("irreversible", { noun })}
      </ConfirmDialog>
    </>
  );
}

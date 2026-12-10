"use client";

import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/Button/Button";
import { DialogRoot, ScreenDialogContent } from "@/components/ui/Dialog/Dialog";
import { BackMark } from "@/components/ui/icons/marks";

/** スマホの住所・施設の検索は、小窓でなく画面いっぱいに開く（保存した地点だけのときは行の上の小窓）。 */
export function searchFillsScreen(isMobile: boolean, savedOnly: boolean): boolean {
  return isMobile && !savedOnly;
}

/**
 * スマホの住所・施設の検索の画面（画面いっぱいに開き、条件の板と重ねない）。頭の行に戻る印（閉じて条件の板へ戻る）と打つ欄を置き、その下を
 * 送れる中身にする。開くと欄へ移ってキーボードを出し、中の欄でない所を押しても欄から外れない（キーボードを出したまま一覧を押せる）。
 * Escape でも閉じる。
 */
export default function SearchScreen({
  name,
  inputRef,
  searchForm,
  onClose,
  onCloseAutoFocus,
  children,
}: {
  /** 画面の読み上げの名前。 */
  name: string;
  inputRef: React.RefObject<HTMLInputElement | null>;
  searchForm: React.ReactNode;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  children: React.ReactNode;
}) {
  const t = useTranslations("route.search");
  return (
    <DialogRoot
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <ScreenDialogContent
        title={name}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          inputRef.current?.focus();
        }}
        onCloseAutoFocus={onCloseAutoFocus}
        onMouseDown={(event) => {
          if (event.target !== inputRef.current) event.preventDefault();
        }}
      >
        {/* 戻る印の右に続く欄の左端を、下の一覧の名前の左端にそろえる。 */}
        <div className="flex flex-none items-center gap-0.5 px-2 py-2">
          <Button
            variant="ghost"
            size="close"
            className="flex-none"
            aria-label={t("close")}
            onClick={onClose}
            usage={t("closeUsage")}
          >
            <BackMark />
          </Button>
          {searchForm}
        </div>
        <div className="flex min-h-0 flex-auto flex-col gap-4 overflow-y-auto px-3 pb-4">{children}</div>
      </ScreenDialogContent>
    </DialogRoot>
  );
}

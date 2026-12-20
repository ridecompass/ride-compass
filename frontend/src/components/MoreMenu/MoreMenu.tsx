"use client";

import { useTranslations } from "next-intl";
import { createContext, useContext, useRef, useState, type ComponentProps, type ReactNode } from "react";

import { Button } from "@/components/ui/Button/Button";
import { MenuIcon } from "@/components/ui/icons/lucideIcons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";

/** 項目を押したときに、メニューを閉じて動きを呼ぶ。`afterClose`なら、閉じきってフォーカスが開くボタンへ戻ってから呼ぶ。 */
const SelectItem = createContext<(onSelect: () => void, afterClose: boolean) => void>((onSelect) => onSelect());

/**
 * 置き場に入らない操作を、誰でも分かる記号の「その他（⋮）」の奥にまとめる（docs/modules/frontend/frontend-design-system.md
 * 「5-1. 押せる所とボタンの形」）。中身は`MoreMenuItem`を並べる。中身は開いている間だけ描く。
 * Radix の DropdownMenu にしないのは、閉じきってから窓・説明の状態を開く項目の待ちを、それでも自前で持つことになり、
 * 項目でない中身（アプリの名前と版・写した結果の文）も置くため。
 */
export function MoreMenu({
  label,
  usage,
  layer,
  children,
}: {
  /** 開くボタンの読み上げの名前。 */
  label?: string;
  usage: string;
  layer?: ComponentProps<typeof PopoverContent>["layer"];
  children: ReactNode;
}) {
  const t = useTranslations("common");
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const pending = useRef<(() => void) | null>(null);
  const select = (onSelect: () => void, afterClose: boolean) => {
    if (afterClose) pending.current = onSelect;
    setOpen(false);
    if (!afterClose) onSelect();
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild ref={trigger}>
        <Button variant="ghost" size="iconSm" aria-label={label ?? t("moreMenu")} usage={usage}>
          <MenuIcon />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        layer={layer}
        className="flex min-w-48 max-w-[min(calc(100vw-2*var(--space-3)),var(--radix-popover-content-available-width))] flex-col gap-1 p-1.5"
        side="bottom"
        align="end"
        // 閉じきり、フォーカスを開くボタンへ戻してから呼ぶ。先に呼ぶと、閉じる動きの間に出た面が、あとから戻るフォーカスを外への移りと読んで閉じる。
        onCloseAutoFocus={(event) => {
          const run = pending.current;
          if (!run) return;
          pending.current = null;
          event.preventDefault();
          trigger.current?.focus();
          run();
        }}
      >
        <SelectItem.Provider value={select}>{children}</SelectItem.Provider>
      </PopoverContent>
    </Popover>
  );
}

/** 「その他」の1行。押すと、メニューを閉じて`onSelect`を呼ぶ（項目ごとに閉じる手続きを書かない）。 */
export function MoreMenuItem({
  onSelect,
  afterClose = false,
  ...props
}: Omit<ComponentProps<typeof Button>, "variant" | "onClick"> & {
  onSelect: () => void;
  /** 閉じきってから呼ぶ（呼んだ先が、メニューの外の部品を押させるとき）。 */
  afterClose?: boolean;
}) {
  const select = useContext(SelectItem);
  return <Button variant="menu" onClick={() => select(onSelect, afterClose)} {...props} />;
}

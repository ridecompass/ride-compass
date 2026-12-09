"use client";

import { createContext, useContext, useState, type ComponentProps, type ReactNode } from "react";

import { Button } from "@/components/ui/Button/Button";
import { MenuIcon } from "@/components/ui/icons/lucideIcons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";

/** 開いている「その他」を閉じる（項目を押したとき）。 */
const CloseMenu = createContext<() => void>(() => {});

/**
 * 置き場に入らない操作を、誰でも分かる記号の「その他（⋮）」の奥にまとめる（docs/modules/frontend/frontend-design-system.md
 * 「5-1. 押せる所とボタンの形」）。中身は`MoreMenuItem`を並べる。
 */
export function MoreMenu({ usage, children }: { usage: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="その他" usage={usage}>
          <MenuIcon size={18} />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="flex min-w-48 flex-col gap-1 p-1.5" side="bottom" align="end">
        <CloseMenu.Provider value={() => setOpen(false)}>{children}</CloseMenu.Provider>
      </PopoverContent>
    </Popover>
  );
}

/** 「その他」の1行。押すと、メニューを閉じて`onSelect`を呼ぶ（項目ごとに閉じる手続きを書かない）。 */
export function MoreMenuItem({
  onSelect,
  ...props
}: Omit<ComponentProps<typeof Button>, "variant" | "onClick"> & { onSelect: () => void }) {
  const close = useContext(CloseMenu);
  return (
    <Button
      variant="menu"
      onClick={() => {
        close();
        onSelect();
      }}
      {...props}
    />
  );
}

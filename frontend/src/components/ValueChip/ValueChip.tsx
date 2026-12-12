"use client";

import type { ReactNode } from "react";

import { Button } from "@/components/ui/Button/Button";
import { DisclosureMark } from "@/components/ui/icons/marks";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { cn } from "@/lib/cn";
import { LENS_LINK_CLASS, LENS_LINK_DESCRIPTION } from "@/lib/lensLink";

/** 開いても中の欄へは移さない。日時の欄へ移ると、端末が欄の一部（年）を選んだ見た目で出す。読み上げとキーボードのために、面そのもの
 * （Radix が tabIndex=-1 を付ける）へ移す。 */
function focusPopoverItself(event: Event) {
  event.preventDefault();
  (event.currentTarget as HTMLElement).focus({ preventScroll: true });
}

interface ValueChipProps {
  /** 読み上げの名前（何の値か）。 */
  name: string;
  usage: string;
  /** ▽ を付け、押すと開くことを示す。付けない札は狭い横の帯向けで、左右の余白も詰める。 */
  disclosure: boolean;
  linked?: boolean;
  /** 候補を作ったときから値を変えたことの読み上げの文。あれば札を注意の色にする。 */
  changed?: string;
  /** 札の文字。 */
  label: ReactNode;
  /** 並びに入らない幅では、ほかの札より先に縮めて文字の終わりを省く（長さの決まらない名前を出す札）。 */
  truncate?: boolean;
  /** 吹き出しを開いているか（選ぶと閉じる中身のときに、呼ぶ側が持つ）。無ければ札が持つ。 */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** 吹き出しの中の部品。 */
  children: ReactNode;
}

/**
 * 値の札: 押すと、その値の部品だけを吹き出しで板の上に開く。開いている札は、押した部品と分かるよう選んだ見た目にする
 * （Radix が付ける `data-state=open` を Button の見た目が読む）。
 */
export function ValueChip({
  name,
  usage,
  disclosure,
  linked = false,
  changed,
  label,
  truncate = false,
  open,
  onOpenChange,
  children,
}: ValueChipProps) {
  const description = [linked ? LENS_LINK_DESCRIPTION : undefined, changed].filter(Boolean).join(" ");
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="secondary"
          size="md"
          className={cn(
            "flex-none gap-1 tabular-nums",
            truncate && "min-w-0 flex-[0_1_auto]",
            disclosure ? "px-2" : "px-1",
            linked && LENS_LINK_CLASS,
            changed !== undefined && "border-warning-strong bg-warning-soft",
          )}
          aria-label={name}
          aria-description={description || undefined}
          data-changed={changed !== undefined || undefined}
          usage={usage}
        >
          {truncate ? <span className="min-w-0 truncate">{label}</span> : label}
          {disclosure && <DisclosureMark />}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        className="flex w-[min(90vw,26rem)] max-w-(--radix-popover-content-available-width) flex-col px-3 py-2"
        onOpenAutoFocus={focusPopoverItself}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

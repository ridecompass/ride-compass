"use client";

import type { ComponentProps, ReactNode } from "react";

import { Button } from "@/components/ui/Button/Button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { cn } from "@/lib/cn";
import { LENS_LINK_CLASS, LENS_LINK_DESCRIPTION } from "@/lib/lensLink";

/** 開いても中の欄へは移さない。日時の欄へ移ると、端末が欄の一部（年）を選んだ見た目で出す。読み上げとキーボードのために、面そのもの
 * （Radix が tabIndex=-1 を付ける）へ移す。 */
function focusPopoverItself(event: Event) {
  event.preventDefault();
  (event.currentTarget as HTMLElement).focus({ preventScroll: true });
}

type ValueTileProps = Omit<ComponentProps<typeof Button>, "children" | "variant" | "size" | "value"> & {
  /** 上に出す、何の値かの名前。 */
  caption: ReactNode;
  /** 今の値。 */
  value: ReactNode;
  /** 値をうすくする（今の作り方では効かない値）。 */
  quiet?: boolean;
};

/**
 * 帯の1区画（`ValueTileStrip`の中に置く）: 上に何の値かの名前、下に今の値を押せる文字の色で出す。箱と区切りの線を持たず、高さは行の段（36px）。
 * 先頭の区画は左の内の余白を外へ出し、文字を板の左端にそろえる（帯は両端揃えなので、終わりの区画の右へ出すと箱からはみ出す）。
 */
export function ValueTile({ caption, value, quiet = false, className, ...props }: ValueTileProps) {
  return (
    <Button
      variant="ghost"
      size="bare"
      className={cn(
        "min-h-9 min-w-0 flex-none flex-col items-start justify-center gap-1 rounded-sm border-0 px-1 text-left first:-ml-1 hover:enabled:bg-surface-hover data-[state=open]:bg-accent-bg",
        className,
      )}
      {...props}
    >
      <span className="text-caption text-muted leading-none">{caption}</span>
      <span
        className={cn(
          "text-body inline-flex h-[1em] max-w-full items-center gap-0.5 leading-none tabular-nums",
          quiet ? "text-muted" : "font-semibold text-accent-text",
        )}
      >
        {value}
      </span>
    </Button>
  );
}

/** 区画を1行に並べ、両端を板の端にそろえて間を等しく空ける。 */
export function ValueTileStrip({ children }: { children: ReactNode }) {
  return <div className="flex min-w-0 flex-1 items-center justify-between gap-1">{children}</div>;
}

interface ValueChipProps {
  /** 読み上げの名前（何の値か）。 */
  name: string;
  usage: string;
  /** 区画の上に出す、何の値かの名前。 */
  caption: ReactNode;
  /** 値をうすくする（今の作り方では効かない値）。 */
  quiet?: boolean;
  linked?: boolean;
  /** 今の値。 */
  label: ReactNode;
  /** 吹き出しの中の部品。 */
  children: ReactNode;
}

/**
 * 値の札: 帯の1区画。押すと、その値の部品だけを吹き出しで板の上に開く。開いている札は、押した部品と分かるよう
 * 選んだ見た目にする（Radix が付ける `data-state=open` を読む）。
 */
export function ValueChip({ name, usage, caption, quiet = false, linked = false, label, children }: ValueChipProps) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <ValueTile
          caption={caption}
          value={label}
          quiet={quiet}
          className={cn(linked && LENS_LINK_CLASS)}
          aria-label={name}
          aria-description={linked ? LENS_LINK_DESCRIPTION : undefined}
          usage={usage}
        />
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

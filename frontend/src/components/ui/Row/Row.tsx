import type { ComponentProps, ReactNode } from "react";

import { Button } from "@/components/ui/Button/Button";
import { typeRole } from "@/components/ui/Text/Text";
import { cn } from "@/lib/cn";

/**
 * 区切り線で分けた行の形（高さ 48px 以上）。並べる行は枠の箱で囲まず、行が下の線を持ち、並びの上の線は`RowList`が引く。
 * 行を自分で組む所（中に操作を並べる行）は、この形を付ける。
 */
export const rowClass = "min-h-12 rounded-none border-0 border-b border-[var(--color-border)]";

/** 区切り線で分けた行の並び。中の行は`RowButton`か、`rowClass`を付けた行。 */
export function RowList({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("flex flex-col border-t border-[var(--color-border)]", className)} {...props} />;
}

interface RowButtonProps extends Omit<ComponentProps<typeof Button>, "variant" | "size" | "children"> {
  label: ReactNode;
  /** 押すと別の画面・顔へ移るか（右に「›」を出す）。 */
  next?: boolean;
}

/** 押すと動く行: 左に名前、移る行なら右に「›」。 */
export function RowButton({ label, next = false, className, ...props }: RowButtonProps) {
  return (
    <Button
      variant="ghost"
      size="bare"
      className={cn(rowClass, typeRole.body, "w-full justify-between gap-2 px-1.5 text-left", className)}
      {...props}
    >
      <span className="min-w-0">{label}</span>
      {next && (
        <span aria-hidden="true" className="text-[var(--color-muted)]">
          ›
        </span>
      )}
    </Button>
  );
}

import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

/**
 * 左に名前・戻る操作、右に操作の組を置く1行。右の組が左の横に入らない間は、組ごと次の段の右へ下げ、1段にも入らなければ組の中で
 * 折り返す（ボタンは押せる大きさのまま、文字も縮めない）。
 */
export function SplitRow({ start, end, className }: { start: ReactNode; end?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5", className)}>
      <div className="flex min-w-0 items-center gap-1">{start}</div>
      {end && <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1.5">{end}</div>}
    </div>
  );
}

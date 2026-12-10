import type { ReactNode } from "react";

import { cn } from "@/lib/cn";

/**
 * 名前と操作（目盛り・切り替え）を並べる一覧の1行。名前は左の列の中で折り返し、操作は右の列に置いて、行どうしで操作の右端を
 * 縦に揃える（名前が長くても操作を次の段へ下げない）。行は見た目の段の36pxで、名前が折り返す行だけ高くなる。
 */
export function ControlRow({ name, control, className }: { name: ReactNode; control: ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-h-9 items-center gap-2", className)}>
      <div className="flex min-w-0 flex-1 items-center gap-1">{name}</div>
      <div className="flex flex-none items-center">{control}</div>
    </div>
  );
}

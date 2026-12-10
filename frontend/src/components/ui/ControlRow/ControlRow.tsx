import type { ReactNode } from "react";

/**
 * 名前と切り替えを並べる一覧の1行。名前は左の列の中で折り返し、切り替えは右の列に置いて、行どうしで右端を
 * 縦に揃える（名前が長くても切り替えを次の段へ下げない）。行は見た目の段の36pxで、名前が折り返す行だけ高くなる。
 */
export function ControlRow({ name, control }: { name: ReactNode; control: ReactNode }) {
  return (
    <div className="flex min-h-9 items-center gap-2">
      <div className="flex min-w-0 flex-1 items-center gap-1">{name}</div>
      <div className="flex flex-none items-center">{control}</div>
    </div>
  );
}

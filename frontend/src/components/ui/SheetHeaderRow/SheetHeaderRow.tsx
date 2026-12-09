import type { ReactNode } from "react";

/**
 * 板の見出しの行: 左に戻る・変える操作、右に件数や操作の組。右の組が左の横に入らない間は、組ごと次の段の右へ下げる
 * （ボタンは押せる大きさのまま、文字も縮めない）。
 */
export function SheetHeaderRow({ start, end }: { start: ReactNode; end?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
      <div className="flex flex-shrink-0 items-center gap-2">{start}</div>
      {end && <div className="ml-auto flex flex-shrink-0 items-center gap-2">{end}</div>}
    </div>
  );
}

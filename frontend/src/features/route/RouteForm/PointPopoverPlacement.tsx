"use client";

import { type RefObject, useMemo, useRef } from "react";

import { PopoverAnchor } from "@/components/ui/Popover/Popover";

const SELECTED_ROW_BUTTON = 'button[aria-pressed="true"]';

/** 地点の小窓の目印（選んでいる行）。 */
export function PointPopoverAnchor({ listRef }: { listRef: RefObject<HTMLOListElement | null> }) {
  // 行を目印の部品で包むと、選び直すたびに行が作り直されて押したボタンのフォーカスが外れるので、位置だけを指す。
  const selectedRow = useMemo(
    () => ({
      current: {
        getBoundingClientRect: () =>
          listRef.current?.querySelector(SELECTED_ROW_BUTTON)?.closest("li")?.getBoundingClientRect() ?? new DOMRect(),
      },
    }),
    [listRef],
  );

  return <PopoverAnchor virtualRef={selectedRow} />;
}

/**
 * 小窓を閉じたあとのフォーカスの戻し。開いた操作を覚えておき、閉じたらそこへ戻す（欄は小窓と一緒に消えるので、戻さないと
 * フォーカスが一覧の外へ落ちる）。開いた操作が無い・消えていれば（足した経由地の行が置いた行に替わった等）、選んでいる行へ戻す。
 */
export function usePointPopoverFocus(listRef: RefObject<HTMLOListElement | null>) {
  const openerRef = useRef<HTMLElement | null>(null);
  return {
    remember: (opener: HTMLElement | null) => {
      openerRef.current = opener;
    },
    restore: (event: Event) => {
      event.preventDefault();
      const opener = openerRef.current?.isConnected ? openerRef.current : null;
      (opener ?? listRef.current?.querySelector<HTMLElement>(SELECTED_ROW_BUTTON))?.focus({ preventScroll: true });
    },
  };
}

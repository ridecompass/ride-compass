"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button/Button";
import { mapOverlayEdge } from "@/lib/mapOverlayEdges";
import { TAP_SLOP_PX } from "@/lib/tapSlop";

/** 板の止まる段。小は見出しの行と中身の頭、中はその続きまでを見せる。段ごとに何を出すかは中身が決め、板の高さは出した中身に合う。 */
export type SheetLevel = "small" | "medium";

/** 板の高さの上限（画面の高さに対する割合）。中の段でも地図を4割残し、越える中身は板の中で送る。 */
const MAX_HEIGHT_RATIO = 0.6;
/** 小の段の高さの上限。小で隠す中身を持たない顔（詳しい条件・区間の合成）でも、小は中より低く止まり、越える中身は板の中で送る。 */
const SMALL_MAX_HEIGHT = "max(40vh, 17.5rem)";

const SWIPE_THRESHOLD_PX = 60;

interface BottomSheetProps {
  /** 板の名前（読み上げの名前）。画面には出さず、何の板かは見出しの行の操作で見せる。 */
  title: string;
  level: SheetLevel;
  onLevelChange: (level: SheetLevel) => void;
  /** つまみの下の見出しの行に置くもの（無ければ見出しの行を出さない）。 */
  header: React.ReactNode | null;
  children: React.ReactNode;
}

/** つまんだ指が`clientY`にあるときの高さ（px）。小からは上へだけ（上限まで）、中からは下へだけ伸び縮みする。 */
function draggedHeightPx(level: SheetLevel, startHeightPx: number, startClientY: number, clientY: number): number {
  const px = startHeightPx + startClientY - clientY;
  return level === "small"
    ? Math.min(window.innerHeight * MAX_HEIGHT_RATIO, Math.max(startHeightPx, px))
    : Math.min(startHeightPx, Math.max(0, px));
}

/** 地図の下の隅に置く物（俯瞰図・地図の帰属表示）を板の上へ上げるための、板が覆う高さ。板が出ている間だけ置く。 */
const COVERED_HEIGHT_PROPERTY = "--mobile-sheet-height";

/**
 * モバイルの地図の下に置く板。いつも出ていて閉じず、小と中の2段で止まる。暗幕を敷かず、板の外を押しても何も変えない
 * （出したまま地図を動かせる）。つまみは引いても押しても段が変わり、見出しの行を下へ払うと小へ、上へ払うと中へ移る。
 */
export default function BottomSheet({ title, level, onLevelChange, header, children }: BottomSheetProps) {
  const titleId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  // つまんで引いている間の高さ。持ち主へ上げないので、動かす間に持ち主は描き直されない。
  const [draggingPx, setDraggingPx] = useState<number | null>(null);
  // つまみのドラッグ。始めた指（pointerId）の動きだけを見る。
  const dragRef = useRef<{ pointerId: number; startClientY: number; startHeightPx: number } | null>(null);

  useLayoutEffect(() => {
    const section = sectionRef.current;
    if (!section) return;
    const root = document.documentElement.style;
    // 顔を移ると板が作り直される。観測の知らせを待たずに今の高さを置き、隅の物が板の下へ一瞬もぐらないようにする。
    root.setProperty(COVERED_HEIGHT_PROPERTY, `${section.offsetHeight}px`);
    const observer = new ResizeObserver(() => root.setProperty(COVERED_HEIGHT_PROPERTY, `${section.offsetHeight}px`));
    observer.observe(section);
    return () => {
      observer.disconnect();
      root.removeProperty(COVERED_HEIGHT_PROPERTY);
    };
  }, []);
  // 引いて段を決めたあとに届く押す出来事（指を離した所がつまみの上だと、ブラウザが続けて押したとして送る）を、段の送りに数えない。
  const draggedRef = useRef(false);
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);

  function handlePointerDown(e: React.PointerEvent<HTMLButtonElement>) {
    dragRef.current = {
      pointerId: e.pointerId,
      startClientY: e.clientY,
      startHeightPx: sectionRef.current?.offsetHeight ?? 0,
    };
    draggedRef.current = false;
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handlePointerMove(e: React.PointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (Math.abs(e.clientY - drag.startClientY) <= TAP_SLOP_PX) return;
    setDraggingPx(draggedHeightPx(level, drag.startHeightPx, drag.startClientY, e.clientY));
  }

  // 離した位置から、引いた向きの段へ決める（最後の動きの描き直しが済む前に離しが届くことがある）。動かさずに離したなら、押した
  // ことにして段の送りを押す出来事に任せる。
  function handlePointerUp(e: React.PointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    dragRef.current = null;
    setDraggingPx(null);
    const dy = e.clientY - drag.startClientY;
    if (Math.abs(dy) <= TAP_SLOP_PX) return;
    draggedRef.current = true;
    onLevelChange(dy < 0 ? "medium" : "small");
  }

  // 端末がつまみの操作を取り上げた（OSのジェスチャー等）ら、つまむ前の段へ戻す。
  function handlePointerCancel(e: React.PointerEvent<HTMLButtonElement>) {
    if (dragRef.current?.pointerId !== e.pointerId) return;
    dragRef.current = null;
    setDraggingPx(null);
  }

  function handleClick() {
    if (draggedRef.current) {
      draggedRef.current = false;
      return;
    }
    onLevelChange(level === "small" ? "medium" : "small");
  }

  function handleTouchStart(e: React.TouchEvent) {
    const touch = e.touches[0];
    swipeStartRef.current = { x: touch.clientX, y: touch.clientY };
  }

  // 縦の払いだけを見る（横の動きが大きいのは、見出しの行の中の横スクロールの操作）。
  function handleTouchEnd(e: React.TouchEvent) {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    if (!start) return;
    const touch = e.changedTouches[0];
    const dy = touch.clientY - start.y;
    if (Math.abs(dy) <= SWIPE_THRESHOLD_PX || Math.abs(dy) <= Math.abs(touch.clientX - start.x)) return;
    onLevelChange(dy > 0 ? "small" : "medium");
  }

  return (
    // 中身は段を`group-data-[level=…]/sheet:`で読む。
    <section
      ref={sectionRef}
      className="group/sheet fixed right-0 bottom-0 left-0 z-[var(--z-bottom-sheet)] flex flex-col rounded-t-lg bg-[var(--background)] shadow-[0_-2px_16px_rgba(0,0,0,0.3)]"
      aria-labelledby={titleId}
      data-level={level}
      {...mapOverlayEdge("bottom")}
      style={{
        maxHeight: level === "small" && draggingPx === null ? SMALL_MAX_HEIGHT : `${MAX_HEIGHT_RATIO * 100}vh`,
        height: draggingPx === null ? undefined : `${draggingPx}px`,
      }}
    >
      <h2 id={titleId} className="sr-only">
        {title}
      </h2>
      <Button
        usage="引くか押すと、パネルの高さが小と中の間で変わります。下へ払うと小へ戻ります。"
        variant="ghost"
        size="bare"
        className="w-full flex-shrink-0 cursor-ns-resize touch-none rounded-none border-0 before:h-1 before:w-9 before:rounded-sm before:bg-[var(--color-border-strong)] before:content-['']"
        aria-label="パネルを広げる"
        aria-expanded={level === "medium"}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onClick={handleClick}
      />
      {header !== null && (
        <div
          className="flex flex-shrink-0 flex-col gap-1 border-b border-[var(--color-border)] px-3 pb-1"
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
        >
          {header}
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 pt-2 pb-3">{children}</div>
    </section>
  );
}

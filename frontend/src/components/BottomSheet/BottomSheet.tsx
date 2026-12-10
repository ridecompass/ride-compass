"use client";

import { useTranslations } from "next-intl";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button/Button";
import { mapOverlayEdge } from "@/lib/mapOverlayEdges";
import { TAP_SLOP_PX } from "@/lib/tapSlop";

/** 板の止まる段。閉じるは見出しの行と主役の1行、小は中身の頭、中はその続きまでを見せる。段ごとに何を出すかは中身が決め、
 * 板の高さは出した中身に合う。 */
export type SheetLevel = "closed" | "small" | "medium";

/** 低い順の段。払う・引くと、今の段から1つずつ上下する。 */
const LEVELS: readonly SheetLevel[] = ["closed", "small", "medium"];

/** `level`から`up`の向きへ1段動かした段（端では動かない）。 */
function stepLevel(level: SheetLevel, up: boolean): SheetLevel {
  const index = LEVELS.indexOf(level) + (up ? 1 : -1);
  return LEVELS[Math.min(LEVELS.length - 1, Math.max(0, index))];
}

/** 板の高さの上限（画面の高さに対する割合）。中の段でも地図を4割残し、越える中身は板の中で送る。 */
const MAX_HEIGHT_RATIO = 0.6;
/** 小の段の高さの上限。小で隠す中身を持たない顔（詳しい条件・区間の入れ替え）でも、小は中より低く止まり、越える中身は板の中で送る。 */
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

/** つまんだ指が`clientY`にあるときの高さ（px）。上限までの間で伸び縮みし、閉じるからは上へだけ、中からは下へだけ動く。 */
function draggedHeightPx(level: SheetLevel, startHeightPx: number, startClientY: number, clientY: number): number {
  const px = Math.min(window.innerHeight * MAX_HEIGHT_RATIO, Math.max(0, startHeightPx + startClientY - clientY));
  if (level === "closed") return Math.max(startHeightPx, px);
  return level === "medium" ? Math.min(startHeightPx, px) : px;
}

// 段ごとに中身を出し入れする印。板が中身へ付ける段の印を読むので、板の外（PC）では効かない。
/** 板の中身を、閉じた段で隠す。 */
export const SHEET_CLOSED_HIDDEN = "group-data-[level=closed]/sheet:hidden";
/** 板の中身を、小の段で隠す（閉じた段では隠さない）。 */
export const SHEET_SMALL_HIDDEN = "group-data-[level=small]/sheet:hidden";
/** 板の中身を、閉じた段でだけ横並び（flex）で出す。板の外（PC）では出さない。 */
export const SHEET_CLOSED_ONLY = "hidden group-data-[level=closed]/sheet:flex";

/** 地図の下の隅に置く物（全体図・地図の帰属表示）を板の上へ上げるための、板が覆う高さ。板が出ている間だけ置く。 */
const COVERED_HEIGHT_PROPERTY = "--mobile-sheet-height";

/**
 * モバイルの地図の下に置く板。閉じる・小・中の3段で止まり、閉じても見出しの行と主役の1行は残す（地図だけにしても、開き直す口と
 * 主役の操作を失わない）。暗幕を敷かず、板の外を押しても何も変えない（出したまま地図を動かせる）。つまみと見出しの行は、引くか払うと
 * 1段ずつ上下し、つまみを押すと 閉じる→小→中→小 と送る。
 */
export default function BottomSheet({ title, level, onLevelChange, header, children }: BottomSheetProps) {
  const t = useTranslations("common");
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
    onLevelChange(stepLevel(level, dy < 0));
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
    onLevelChange(stepLevel(level, dy < 0));
  }

  return (
    // 中身は段を`group-data-[level=…]/sheet:`で読む。
    <section
      ref={sectionRef}
      className="group/sheet fixed right-0 bottom-0 left-0 z-(--z-bottom-sheet) flex flex-col rounded-t-lg bg-background shadow-sheet"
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
      {/* つまみの帯は見た目を細く（24px）し、押せる所は板の上の縁から地図の側へ見えない縁で広げて44pxを保つ（下へ広げると中身の頭の
          押す所に重なる）。 */}
      <Button
        usage={t("bottomSheet.handleUsage")}
        variant="ghost"
        size="bare"
        className="relative h-6 min-h-6 w-full flex-shrink-0 cursor-ns-resize touch-none rounded-none border-0 before:h-1 before:w-9 before:rounded-sm before:bg-border-strong before:content-[''] after:absolute after:inset-x-0 after:-top-5 after:bottom-0 after:content-['']"
        aria-label={t("bottomSheet.handle")}
        aria-expanded={level === "medium"}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onClick={handleClick}
      />
      {header !== null && (
        <div
          className="flex flex-shrink-0 flex-col gap-1 border-b border-border px-4 pb-1"
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
        >
          {header}
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 pt-2 pb-3">{children}</div>
    </section>
  );
}

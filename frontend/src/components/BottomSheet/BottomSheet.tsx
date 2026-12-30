"use client";

import { useTranslations } from "next-intl";
import { createContext, useContext, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button/Button";
import { useMapOverlayEdge } from "@/hooks/useMapOverlayEdge";
import { cn } from "@/lib/cn";
import { TAP_SLOP_PX } from "@/lib/tapSlop";

/** 板の止まる段。閉じるは見出しの行と主役の1行、開くはその続きまでを見せる。段ごとに何を出すかは中身が決め、
 * 板の高さは出した中身に合う。 */
export type SheetLevel = "closed" | "open";

/** 板の高さの上限（画面の高さに対する割合）。開いた段でも地図を4割残し、越える中身は板の中で送る。 */
const MAX_HEIGHT_RATIO = 0.6;

const SWIPE_THRESHOLD_PX = 60;

interface BottomSheetProps {
  /** 板の名前（読み上げの名前）。画面には出さず、何の板かは見出しの行の操作で見せる。 */
  title: string;
  level: SheetLevel;
  onLevelChange: (level: SheetLevel) => void;
  /** つまみの行の左の端に重ねる操作（閉じた段でも押せる）。見出しの行を持たない顔が、高さを増やさずに出口を置く。 */
  gripStart?: React.ReactNode;
  /** つまみの行の右の端に重ねる操作（中身の切り替え）。 */
  gripEnd?: React.ReactNode;
  /** つまみの下の見出しの行に置くもの（無ければ見出しの行を出さない）。 */
  header: React.ReactNode | null;
  /** 板の上の縁に、続いている処理があることを示す流れる線を出すか。 */
  busy?: boolean;
  children: React.ReactNode;
}

/** つまんだ指が`clientY`にあるときの高さ（px）。上限までの間で伸び縮みし、閉じるからは上へだけ、開くからは下へだけ動く。 */
function draggedHeightPx(level: SheetLevel, startHeightPx: number, startClientY: number, clientY: number): number {
  const px = Math.min(window.innerHeight * MAX_HEIGHT_RATIO, Math.max(0, startHeightPx + startClientY - clientY));
  return level === "closed" ? Math.max(startHeightPx, px) : Math.min(startHeightPx, px);
}

const SheetContext = createContext<Pick<BottomSheetProps, "level" | "onLevelChange"> | null>(null);

/** 中身が置かれた板の今の段と、段を変える口（板の外［PC］では null）。中身の開け閉めを板の段と1つにするときに使う。 */
export function useSheet() {
  return useContext(SheetContext);
}

/** 中身が置かれた板の今の段（板の外［PC］では null）。段ごとに何を出し、何を隠すかは中身がこれを読んで決める。 */
export function useSheetLevel(): SheetLevel | null {
  return useSheet()?.level ?? null;
}

/** 板を閉じた段では隠す中身。隠すだけで残し、開き直したときに中の状態を失わない。 */
export function SheetOpenContent({ children }: { children: React.ReactNode }) {
  return (
    <div className="contents" hidden={useSheetLevel() === "closed"}>
      {children}
    </div>
  );
}

/** 地図の下の隅に置く物（全体図・地図の帰属表示）を板の上へ上げるための、板が覆う高さ。板が出ている間だけ置く。 */
const COVERED_HEIGHT_PROPERTY = "--mobile-sheet-height";

/**
 * モバイルの地図の下に置く板。閉じる・開くの2段で止まり、閉じてもつまみと見出しの行と主役の1行は残す（地図だけにしても、
 * 開き直す口と主役の操作を失わない）。暗幕を敷かず、板の外を押しても何も変えない（出したまま地図を動かせる）。つまみと見出しの行は、引くか払うと
 * その向きの段へ動き、つまみを押すと閉じると開くを切り替える。
 */
export default function BottomSheet({
  title,
  level,
  onLevelChange,
  gripStart,
  gripEnd,
  header,
  busy = false,
  children,
}: BottomSheetProps) {
  const t = useTranslations("common");
  const mapOverlayEdge = useMapOverlayEdge();
  const titleId = useId();
  // つまみを引く間は板が動くたびに描き直すので、段が同じ間は同じ値を配り、中身を描き直さない。
  const sheet = useMemo(() => ({ level, onLevelChange }), [level, onLevelChange]);
  const sectionRef = useRef<HTMLElement>(null);
  // つまんで引いている間の高さ。持ち主へ上げないので、動かす間に持ち主は描き直されない。
  const [draggingPx, setDraggingPx] = useState<number | null>(null);
  // つまみのドラッグ。始めた指（pointerId）の動きだけを見る。
  const dragRef = useRef<{ pointerId: number; startClientY: number; startHeightPx: number } | null>(null);

  useLayoutEffect(() => {
    const section = sectionRef.current;
    if (!section) return;
    const root = document.documentElement.style;
    // 板を出したとき、観測の知らせを待たずに今の高さを置き、隅の物が板の下へ一瞬もぐらないようにする。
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
    onLevelChange(dy < 0 ? "open" : "closed");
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
    onLevelChange(level === "open" ? "closed" : "open");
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
    onLevelChange(dy < 0 ? "open" : "closed");
  }

  return (
    <SheetContext value={sheet}>
      <section
        ref={sectionRef}
        className="fixed right-0 bottom-0 left-0 z-(--z-bottom-sheet) flex flex-col rounded-t-lg bg-background shadow-sheet"
        aria-labelledby={titleId}
        data-level={level}
        {...mapOverlayEdge("bottom")}
        style={{
          maxHeight: `${MAX_HEIGHT_RATIO * 100}vh`,
          height: draggingPx === null ? undefined : `${draggingPx}px`,
        }}
      >
        <h2 id={titleId} className="sr-only">
          {title}
        </h2>
        {busy && (
          <div
            aria-hidden="true"
            className="absolute inset-x-0 top-0 h-1 overflow-hidden rounded-t-lg bg-accent/25 motion-reduce:hidden"
          >
            <div className="h-full w-2/5 animate-sweep rounded-full bg-accent-text" />
          </div>
        )}
        {/* つまみの帯は見た目を細く（28px）し、押せる所は板の上の縁から地図の側へ見えない縁で広げて44pxを保つ（下へ広げると中身の頭の
          押す所に重なる）。 */}
        <div className="relative flex-shrink-0">
          <Button
            usage={t("bottomSheet.handleUsage")}
            variant="ghost"
            size="bare"
            className={cn(
              "relative w-full cursor-ns-resize touch-none rounded-none border-0 [&_svg]:h-2.5 [&_svg]:w-9 after:absolute after:inset-x-0 after:-top-5 after:bottom-0 after:content-['']",
              // 操作を載せる行は、指で押せる高さにする。
              gripStart || gripEnd ? "h-11" : "h-7",
            )}
            aria-label={t("bottomSheet.handle")}
            aria-expanded={level === "open"}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
            onClick={handleClick}
          >
            {/* 押すとどちらへ動くかを、向きで見せる。 */}
            <svg viewBox="0 0 36 10" aria-hidden="true" className="fill-none stroke-muted stroke-3">
              <path
                d={level === "open" ? "M4 2 18 8 32 2" : "M4 8 18 2 32 8"}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </Button>
          {gripStart && <div className="absolute inset-y-0 left-4 flex items-center">{gripStart}</div>}
          {gripEnd && <div className="absolute inset-y-0 right-4 flex items-center">{gripEnd}</div>}
        </div>
        {header !== null && (
          <div
            className="flex flex-shrink-0 touch-pan-x flex-col gap-1 border-b border-border px-4 pb-1"
            onTouchStart={handleTouchStart}
            onTouchEnd={handleTouchEnd}
          >
            {header}
          </div>
        )}
        {/* 閉じた段で中身を全部隠す顔では、見出しの行の下に余白だけを残さない。 */}
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-y-contain px-4 pb-3 not-has-[>:not([hidden])]:hidden",
            header !== null && "pt-2",
          )}
        >
          {children}
        </div>
      </section>
    </SheetContext>
  );
}

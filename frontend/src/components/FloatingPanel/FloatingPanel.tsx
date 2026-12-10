"use client";

import { useTranslations } from "next-intl";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Rnd } from "react-rnd";
import { Button } from "@/components/ui/Button/Button";
import { cardVariants } from "@/components/ui/Card/Card";
import { cn } from "@/lib/cn";
import { ReorderHandleIcon } from "@/components/ui/icons/lucideIcons";
import { CloseMark } from "@/components/ui/icons/marks";

interface FloatingPanelProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /** 閉じるボタンの手前に置くパネルごとのボタン。 */
  headerButtons?: ReactNode;
  /** 無ければ見出しの行だけを出す。 */
  children?: ReactNode;
  /** 開いたときの上端（rem）。 */
  topRem: number;
  widthRem: number;
  /** 本文の最大の高さ（px）。超えたぶんは本文の中でスクロールする。 */
  maxHeightPx?: number;
  /** 閉じるボタンの文字。無ければ✕（名前は見出しから作る）。 */
  closeLabel?: string;
  /** 重なり順（globals.cssの--z-*）。`guide`は使い方の説明の案内で、開いているほかの浮きパネルより上に出す。 */
  layer?: "panel" | "guide";
}

const LAYER_Z_INDEX = { panel: "var(--z-floating-panel)", guide: "var(--z-usage-guide)" } as const;

/** 画面に浮かべ、見出しのつまみで動かせる（画面の外へは出ない）パネルの共通の殻。開発者向けのパネル（デバッグログ・
 * システム状況）と使い方の説明の案内が使う。幅はCSSで画面幅に追従させる（Rndの固定pxにしない）。 */
export default function FloatingPanel({
  open,
  onClose,
  title,
  headerButtons,
  children,
  topRem,
  widthRem,
  maxHeightPx,
  closeLabel,
  layer = "panel",
}: FloatingPanelProps) {
  const t = useTranslations("common");
  const panelRef = useRef<HTMLDivElement>(null);
  const rndRef = useRef<Rnd>(null);

  // Rndは左上の絶対pxでしか置けないので、描いた幅を測って中央へ置く（描画の前に走るのでずれた位置は見えない）。
  // 閉じるとアンマウントするので、開き直すたびに中央へ戻る（動かした位置は覚えない）。
  useLayoutEffect(() => {
    if (!open) return;
    const rnd = rndRef.current;
    const el = panelRef.current;
    if (!rnd || !el) return;
    const rootFontSizePx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const width = el.getBoundingClientRect().width;
    rnd.updatePosition({ x: Math.max(0, (window.innerWidth - width) / 2), y: topRem * rootFontSizePx });
    // `bounds`はドラッグの間しか効かないので、画面の大きさが変わったら（端末の回転等）画面の中へ寄せ直す。
    const keepInside = () => {
      const { x, y } = rnd.getDraggablePosition();
      const box = el.getBoundingClientRect();
      rnd.updatePosition({
        x: Math.max(0, Math.min(x, window.innerWidth - box.width)),
        y: Math.max(0, Math.min(y, window.innerHeight - box.height)),
      });
    };
    window.addEventListener("resize", keepInside);
    return () => window.removeEventListener("resize", keepInside);
  }, [open, topRem]);

  if (!open) return null;

  return (
    <Rnd
      ref={rndRef}
      default={{ x: 0, y: 0, width: "auto", height: "auto" }}
      bounds="window"
      enableResizing={false}
      dragHandleClassName="floating-panel-drag-handle"
      // Rndの既定のabsoluteはページのスクロールに付いて動くので、画面に固定する。
      style={{ position: "fixed", zIndex: LAYER_Z_INDEX[layer] }}
    >
      <div
        ref={panelRef}
        className={cn(cardVariants({ variant: "float" }), "text-caption", "flex flex-col text-foreground")}
        style={{
          width: `min(${widthRem}rem, calc(100vw - 2 * var(--space-3)))`,
          maxHeight: maxHeightPx,
        }}
      >
        <div
          className={cn(
            "flex flex-shrink-0 items-center gap-1.5 px-2 py-1",
            children !== undefined && "border-b border-border",
          )}
        >
          <div
            className="floating-panel-drag-handle flex cursor-grab touch-none px-1 text-muted"
            role="separator"
            aria-label={t("floatingPanel.drag")}
            title={t("floatingPanel.dragTitle")}
          >
            <ReorderHandleIcon size={16} />
          </div>
          <strong className="min-w-0 flex-1 truncate">{title}</strong>
          <div className="flex items-center gap-2">
            {headerButtons}
            {closeLabel ? (
              <Button usage={t("floatingPanel.closeUsage")} onClick={onClose}>
                {closeLabel}
              </Button>
            ) : (
              <Button
                usage={t("floatingPanel.closeUsage")}
                variant="ghost"
                size="close"
                onClick={onClose}
                aria-label={t("floatingPanel.closeOf", { title })}
              >
                <CloseMark />
              </Button>
            )}
          </div>
        </div>
        {children !== undefined && <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>}
      </div>
    </Rnd>
  );
}

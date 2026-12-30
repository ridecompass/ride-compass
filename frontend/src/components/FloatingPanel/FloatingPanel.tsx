"use client";

import { useTranslations } from "next-intl";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Rnd } from "react-rnd";
import { CloseButton } from "@/components/ui/Button/Button";
import { cardVariants } from "@/components/ui/Card/Card";
import { cn } from "@/lib/cn";
import { mapOverlays } from "@/lib/mapOverlayEdges";
import { ReorderHandleIcon } from "@/components/ui/icons/lucideIcons";
import { useEscapeToClose } from "@/components/ui/windowLayers";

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
  /** 幅（rem）。無ければ中身の幅に合わせる（見出しを切らない）。どちらも画面の幅を超えない。 */
  widthRem?: number;
  /** 本文の最大の高さ（px）。超えたぶんは本文の中でスクロールする。 */
  maxHeightPx?: number;
  /** 開くときの上端を、`topRem`より下でも、地図の上の段の部品（`hooks/useMapOverlayEdge.ts: useMapOverlayEdge`の上の辺の印）の下にするか。 */
  belowMapTop?: boolean;
  /** 重なり順（globals.cssの--z-*）。`guide`は使い方の説明の案内で、開いているほかの浮きパネルより上に出す。 */
  layer?: "panel" | "guide";
}

/** 地図の上の段の下へ置くとき、段との間に空ける幅（rem）。 */
const BELOW_MAP_TOP_GAP_REM = 0.5;

/** 画面の端に空ける幅を除いた、板の幅の上限。 */
const PANEL_MAX_WIDTH = "calc(100vw - 2 * var(--space-3))";

const LAYER_Z_INDEX = { panel: "var(--z-floating-panel)", guide: "var(--z-usage-guide)" } as const;

/** 画面に浮かべ、見出しのつまみで動かせる（画面の外へは出ない）パネルの共通の殻。開発者向けのパネル（デバッグログ・
 * システム状況）と使い方の説明の案内が使う。幅はCSSで画面幅に追従させる（Rndの固定pxにしない）。×と Esc で閉じる
 * （Esc の順は`components/ui/windowLayers.ts`が持つ）。ほかの窓を開いても閉じない（開いたまま、アプリを触って様子を見る板）。 */
export default function FloatingPanel({
  open,
  onClose,
  title,
  headerButtons,
  children,
  topRem,
  widthRem,
  maxHeightPx,
  belowMapTop = false,
  layer = "panel",
}: FloatingPanelProps) {
  const t = useTranslations("common");
  const panelRef = useRef<HTMLDivElement>(null);
  const rndRef = useRef<Rnd>(null);
  useEscapeToClose(open, onClose);

  // Rndは左上の絶対pxでしか置けないので、描いた幅を測って中央へ置く（描画の前に走るのでずれた位置は見えない）。
  // 閉じるとアンマウントするので、開き直すたびに中央へ戻る（動かした位置は覚えない）。
  useLayoutEffect(() => {
    if (!open) return;
    const rnd = rndRef.current;
    const el = panelRef.current;
    if (!rnd || !el) return;
    const rootFontSizePx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const { width, height } = el.getBoundingClientRect();
    const top = topRem * rootFontSizePx;
    const y = belowMapTop
      ? Math.max(
          top,
          ...mapOverlays().flatMap(({ edge, rect }) =>
            edge === "top" ? [rect.bottom + BELOW_MAP_TOP_GAP_REM * rootFontSizePx] : [],
          ),
        )
      : top;
    // 低い画面でも、×まで画面の中に置く。
    rnd.updatePosition({
      x: Math.max(0, (window.innerWidth - width) / 2),
      y: Math.max(0, Math.min(y, window.innerHeight - height)),
    });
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
  }, [open, topRem, belowMapTop]);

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
        className={cn(cardVariants({ variant: "window" }), "text-caption flex flex-col text-foreground")}
        style={{
          width: widthRem === undefined ? "max-content" : `min(${widthRem}rem, ${PANEL_MAX_WIDTH})`,
          maxWidth: PANEL_MAX_WIDTH,
          maxHeight: maxHeightPx,
        }}
      >
        <div
          className={cn(
            // 見出しを切ってまで並べず、入らないときはボタンを次の段の右へ回す（見出しの基準の幅は字の幅）。
            "flex flex-shrink-0 flex-wrap items-center gap-1.5 px-2 py-1",
            children !== undefined && "border-b border-window-border",
          )}
        >
          {/* 取っ手と見出しは離さず1段に置き、見出しが板より長ければ切る。 */}
          <div className="flex min-w-0 flex-auto items-center gap-1.5">
            <div
              className="floating-panel-drag-handle flex cursor-grab touch-none px-1 text-muted"
              role="separator"
              aria-label={t("floatingPanel.drag")}
              title={t("floatingPanel.dragTitle")}
            >
              <ReorderHandleIcon size={16} />
            </div>
            <strong className="min-w-0 truncate">{title}</strong>
          </div>
          <div className="ml-auto flex items-center gap-2">
            {headerButtons}
            <CloseButton
              usage={t("floatingPanel.closeUsage")}
              onClick={onClose}
              aria-label={t("floatingPanel.closeOf", { title })}
            />
          </div>
        </div>
        {children !== undefined && <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</div>}
      </div>
    </Rnd>
  );
}

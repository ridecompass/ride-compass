"use client";

import { ArrowLeftRight, Pencil, Trash2, Undo2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button, CloseButton } from "@/components/ui/Button/Button";
import { textVariants } from "@/components/ui/Text/Text";
import type { PenWidth } from "@/features/map/MapView/useBandDrawing";

/** 描く間の丸ボタン（地図の下の中央）の形。指で押しやすい大きさにする。 */
const ROUND = "size-12 rounded-full";
/** 地図の上に浮かべる札の地と縁。 */
const FLOAT_CARD = "pointer-events-auto rounded-full border border-muted bg-surface text-foreground shadow-float";

/**
 * 走りたい所を描いている間の、地図の上の案内（上の中央）とボタン（下の中央。ペン・1本戻す・完了）。ペンを入れている間だけ
 * なぞって描け、切っている間は地図を動かせる。描ける数（`limit`）まで描いた間はペンを押せず、案内でそれを言う。太さのボタンは、
 * 押すたびにペンの太さの段を次へ回し、絵の線の太さで今の段（`penWidth`）を見せる。
 */
export function BandDrawingControls({
  pen,
  onPenChange,
  penWidth,
  onPenWidthNext,
  limit,
  full,
  canUndo,
  onUndo,
  onFinish,
}: {
  pen: boolean;
  onPenChange: (pen: boolean) => void;
  penWidth: PenWidth;
  onPenWidthNext: () => void;
  limit: number;
  full: boolean;
  canUndo: boolean;
  onUndo: () => void;
  onFinish: () => void;
}) {
  const t = useTranslations("map.band");
  return (
    <>
      <div className="pointer-events-none absolute inset-x-0 top-3 z-(--z-map-detail) flex justify-center">
        <span className={`${FLOAT_CARD} ${textVariants({ variant: "hint" })} px-3 py-1`}>
          {full ? t("fullHint", { limit: String(limit) }) : pen ? t("penHint") : t("moveHint")}
        </span>
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-20 z-(--z-map-detail) flex justify-center gap-3">
        <Button
          variant={pen ? "primary" : "float"}
          size="icon"
          className={`${ROUND} pointer-events-auto`}
          usage={t("penUsage")}
          aria-label={t("pen")}
          aria-pressed={pen}
          onClick={() => onPenChange(!pen)}
          disabled={full}
        >
          <Pencil />
        </Button>
        <Button
          variant="float"
          size="icon"
          className={`${ROUND} pointer-events-auto`}
          usage={t("widthUsage")}
          aria-label={t("width", { level: t(`widthLevel.${penWidth.key}`) })}
          onClick={onPenWidthNext}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" className="size-6">
            <line
              x1="5"
              y1="12"
              x2="19"
              y2="12"
              stroke="currentColor"
              strokeLinecap="round"
              strokeWidth={penWidth.px / 7}
            />
          </svg>
        </Button>
        <Button
          variant="float"
          size="icon"
          className={`${ROUND} pointer-events-auto`}
          usage={t("undoUsage")}
          aria-label={t("undo")}
          onClick={onUndo}
          disabled={!canUndo}
        >
          <Undo2 />
        </Button>
        <Button
          variant="float"
          size="icon"
          className={`${ROUND} pointer-events-auto font-bold`}
          usage={t("finishUsage")}
          onClick={onFinish}
        >
          {t("finish")}
        </Button>
      </div>
    </>
  );
}

/** 地図で押した走りたい所の札（下の中央）。向きを逆にする・消す・閉じる。`number`は1から数えた番号。 */
export function SelectedBandCard({
  number,
  onReverse,
  onRemove,
  onClose,
}: {
  number: number;
  onReverse: () => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("map.band");
  const tc = useTranslations("common");
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-[calc(var(--mobile-sheet-height,0px)_+_5rem)] z-(--z-map-detail) flex justify-center">
      <div className={`${FLOAT_CARD} flex items-center gap-1 py-1 pr-1 pl-3`}>
        <span className={`${textVariants({ variant: "hint" })} mr-1 font-bold`}>
          {t("selected", { number: String(number) })}
        </span>
        <Button variant="ghost" size="sm" usage={t("reverseUsage")} onClick={onReverse}>
          <ArrowLeftRight />
          {t("reverse")}
        </Button>
        <Button variant="ghost" size="sm" usage={t("removeUsage")} onClick={onRemove}>
          <Trash2 />
          {t("remove")}
        </Button>
        <CloseButton usage={t("closeUsage")} aria-label={tc("close")} onClick={onClose} />
      </div>
    </div>
  );
}

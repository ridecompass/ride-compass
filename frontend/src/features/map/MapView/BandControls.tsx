"use client";

import { useState, type ReactNode, type RefObject } from "react";
import { ArrowLeftRight, Pencil, Trash2, Undo2 } from "lucide-react";
import { useTranslations } from "next-intl";
import type { Map as MapLibreMap } from "maplibre-gl";

import { Button, CloseButton } from "@/components/ui/Button/Button";
import { ConfirmDialog } from "@/components/ui/Dialog/Dialog";
import { textVariants } from "@/components/ui/Text/Text";
import { type PenWidth, useBandDrawing, usePenWidth } from "@/features/map/MapView/useBandDrawing";
import { useIsMobile } from "@/hooks/useIsMobile";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import type { RideBand } from "@/types/route";

/** 描く間の丸ボタン（地図の下の中央）の形。指で押しやすい大きさにする。 */
const ROUND = "size-12 rounded-full";
/** 地図の上に浮かべる札の地と縁。 */
const FLOAT_CARD = "pointer-events-auto rounded-full border border-muted bg-surface text-foreground shadow-float";

/**
 * 走りたい所を描いている間の、地図の上の案内（上の中央）とボタン（下の中央。ペン・太さ・元に戻す・すべて削除・完了）。ペンを入れている
 * 間だけなぞって描け、切っている間は地図を動かし、描いた線を押して選べる。案内は描いた本数（`count`）と今できることを言う。描ける数
 * （`limit`）まで描いた間はペンを押せず、案内でそれを言う。すべて削除は、確かめの窓で削除を押したときだけ`onClear`を呼ぶ（描き直す
 * しかない）。`onUndo`・`onClear`が無い間は、その2つのボタンを出さない。太さのボタンは、押すたびにペンの太さの段を次へ回し、絵の線の太さで今の段（`penWidth`）を見せる。
 */
function BandDrawingControls({
  pen,
  onPenChange,
  penWidth,
  onPenWidthNext,
  limit,
  count,
  onUndo,
  onClear,
  onFinish,
}: {
  pen: boolean;
  onPenChange: (pen: boolean) => void;
  penWidth: PenWidth;
  onPenWidthNext: () => void;
  limit: number;
  count: number;
  onUndo: (() => void) | undefined;
  onClear: (() => void) | undefined;
  onFinish: () => void;
}) {
  const t = useTranslations("map.band");
  const mobile = useIsMobile();
  const [confirming, setConfirming] = useState(false);
  const full = count >= limit;
  const hint = full
    ? t("fullHint", { limit: String(limit), undo: t("undo") })
    : pen
      ? t(mobile ? "penHintTouch" : "penHint")
      : count === 0
        ? t("moveHint")
        : null;
  return (
    <>
      <div className="pointer-events-none absolute inset-x-0 top-3 z-(--z-map-detail) flex justify-center">
        <span className={`${FLOAT_CARD} ${textVariants({ variant: "hint" })} flex items-center gap-2 px-3 py-1`}>
          {count > 0 && <span className="font-bold">{t("drawnCount", { count: String(count) })}</span>}
          <span>{hint ?? t("editHint")}</span>
        </span>
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-20 z-(--z-map-detail) flex justify-center gap-2">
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
        {onUndo && (
          <Button
            variant="float"
            size="icon"
            className={`${ROUND} pointer-events-auto`}
            usage={t("undoUsage")}
            aria-label={t("undo")}
            onClick={onUndo}
            disabled={count === 0}
          >
            <Undo2 />
          </Button>
        )}
        {onClear && (
          <Button
            variant="float"
            size="md"
            className="pointer-events-auto h-12 rounded-full"
            usage={t("clearUsage")}
            aria-haspopup="dialog"
            aria-expanded={confirming}
            onClick={() => setConfirming(true)}
            disabled={count === 0}
          >
            {t("clear")}
          </Button>
        )}
        <ConfirmDialog
          open={confirming}
          title={t("clearTitle")}
          confirmLabel={t("clearConfirm")}
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            onClear?.();
          }}
        >
          {t("clearWarning")}
        </ConfirmDialog>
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

/**
 * 地図で押した走りたい所の札（下の中央。描く間は下のボタンの列の上）。向きを逆にする・消す・閉じる。`number`は1から数えた番号。
 */
function SelectedBandCard({
  number,
  drawing,
  onReverse,
  onRemove,
  onClose,
}: {
  number: number;
  drawing: boolean;
  onReverse: () => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("map.band");
  const tc = useTranslations("common");
  return (
    <div
      className={`pointer-events-none absolute inset-x-0 ${drawing ? "bottom-36" : "bottom-[calc(var(--mobile-sheet-height,0px)_+_5rem)]"} z-(--z-map-detail) flex justify-center`}
    >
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

/** 描いた帯を直す操作の知らせ先。 */
interface BandRevising {
  /** 描いている間の「戻す」（最後の帯を消す）。 */
  onUndo: () => void;
  /** 描いている間の「すべて削除」（描いた帯を全部消す）。 */
  onClear: () => void;
  /** 地図で選んだ帯の向きを逆にする（0から数えた番号）。 */
  onReverse: (index: number) => void;
  /** 地図で選んだ帯を消す（0から数えた番号）。 */
  onRemove: (index: number) => void;
}

/** 走りたい所の帯と、地図で描く・直す操作の知らせ先。 */
export interface BandEditing {
  /** 描いた帯（描いた順）。 */
  bands: readonly RideBand[];
  /** 地図に帯を描いている間か。 */
  drawing: boolean;
  /** 帯を1本描き終えたとき。 */
  onDrawn: (band: RideBand) => void;
  /** 描いている間の「完了」。 */
  onFinish: () => void;
  /** 描いた帯を直す操作。1本描くごとに描く間を終える使い方では、直す帯が残らないのでnull。 */
  revise: BandRevising | null;
}

/**
 * 地図で帯を描く・選ぶ操作。描く間はペンを持ち（描き始めは入っている）、ペンを入れている間だけなぞって描け、1本描き終えるとペンが
 * 切れる。ペンを切っている間と描いていない間は、地図で押した帯（`onBandSelect`へ0から数えた番号）を`selectedBand`で返し、その札を出す。`pen`はペンを入れているか。
 * `controls`は地図の上に重ねる操作。
 */
export function useBandEditing(
  mapRef: RefObject<MapLibreMap | null>,
  { bands, drawing, onDrawn, onFinish, revise }: BandEditing,
): { onBandSelect: (index: number | null) => void; selectedBand: number | null; pen: boolean; controls: ReactNode } {
  const [chosenBand, setSelectedBand] = useState<number | null>(null);
  const [pen, setPen] = useState(false);
  // 描き始めはペンを入れておき（入口を押せばすぐ描ける）、どの操作で描く間を終えてもペンを切る。
  const [wasDrawing, setWasDrawing] = useState(false);
  if (wasDrawing !== drawing) {
    setWasDrawing(drawing);
    setPen(drawing && bands.length < routeGenerateConfig.max_map_marks);
    if (drawing) setSelectedBand(null);
  }
  // 戻す・すべて削除・完了と、ペンを入れる（なぞる間に札を残さない）操作は選びを外す。並びに無い番号は選んでいない。
  const selectedBand = chosenBand !== null && chosenBand < bands.length ? chosenBand : null;
  const release = (action: () => void) => () => {
    setSelectedBand(null);
    action();
  };
  const penWidth = usePenWidth();
  useBandDrawing(mapRef, drawing && pen, penWidth.width.px, (band) => {
    onDrawn(band);
    setPen(false);
  });
  const card = selectedBand !== null && revise !== null && (
    <SelectedBandCard
      number={selectedBand + 1}
      drawing={drawing}
      onReverse={() => revise.onReverse(selectedBand)}
      onRemove={() => {
        revise.onRemove(selectedBand);
        setSelectedBand(null);
      }}
      onClose={() => setSelectedBand(null)}
    />
  );
  const controls = drawing ? (
    <>
      {card}
      <BandDrawingControls
        pen={pen}
        onPenChange={(next) => {
          if (next) setSelectedBand(null);
          setPen(next);
        }}
        penWidth={penWidth.width}
        onPenWidthNext={penWidth.next}
        limit={routeGenerateConfig.max_map_marks}
        count={bands.length}
        onUndo={revise ? release(revise.onUndo) : undefined}
        onClear={revise ? release(revise.onClear) : undefined}
        onFinish={release(onFinish)}
      />
    </>
  ) : (
    card
  );
  return { onBandSelect: setSelectedBand, selectedBand, pen, controls };
}

"use client";

import { useState, type ComponentProps, type ReactNode, type RefObject } from "react";
import { ArrowLeftRight, Check, Pencil, Trash2, Undo2 } from "lucide-react";
import { useTranslations } from "next-intl";
import type { Map as MapLibreMap } from "maplibre-gl";

import { Button, MapCtrlLabel, mapCtrlEdge } from "@/components/ui/Button/Button";
import { ConfirmDialog } from "@/components/ui/Dialog/Dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { PEN_WIDTHS, useBandDrawing, usePenWidth } from "@/features/map/MapView/useBandDrawing";
import { cn } from "@/lib/cn";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import type { RideBand } from "@/types/route";

/** パレットのマス。地図の右の列のボタンと同じ大きさで、アイコンの下に短い名前を書く。 */
function Cell({
  icon,
  label,
  className,
  ...props
}: Omit<ComponentProps<typeof Button>, "variant" | "size" | "children"> & { icon: ReactNode; label: string }) {
  return (
    <Button variant="mapCtrl" size="mapCtrl" className={cn("rounded-none shadow-none", className)} {...props}>
      {icon}
      <MapCtrlLabel>{label}</MapCtrlLabel>
    </Button>
  );
}

/** `px`の太さのペンで描く線の絵。 */
function PenLine({ px }: { px: number }) {
  return (
    <svg viewBox="0 0 24 24" width={24} height={24} aria-hidden="true">
      <line x1="5" y1="12" x2="19" y2="12" stroke="currentColor" strokeLinecap="round" strokeWidth={px / 6} />
    </svg>
  );
}

/** ペンの太さのマス。今の太さの線を描き、押すと段が縦に開く。 */
function PenWidthCell({ width, choose, disabled }: ReturnType<typeof usePenWidth> & { disabled: boolean }) {
  const t = useTranslations("map.band");
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Cell icon={<PenLine px={width.px} />} label={t("widthShort")} usage={t("widthUsage")} disabled={disabled} />
      </PopoverTrigger>
      <PopoverContent side="top" className="rounded-sm p-1">
        <ToggleGroup
          variant="radioList"
          value={width.key}
          onValueChange={(key) => {
            choose(key);
            setOpen(false);
          }}
          aria-label={t("width")}
          usage={t("widthUsage")}
        >
          {PEN_WIDTHS.map(({ key, px }) => (
            <ToggleGroupItem key={key} value={key}>
              <PenLine px={px} />
              {t(`widthLevel.${key}`)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </PopoverContent>
    </Popover>
  );
}

/** すべて削除のマス。描き直すしかないので、確かめの窓で削除を押したときだけ`onClear`を呼ぶ。 */
function ClearCell({ disabled, onClear }: { disabled: boolean; onClear: () => void }) {
  const t = useTranslations("map.band");
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <Cell
        icon={<Trash2 />}
        label={t("clear")}
        usage={t("clearUsage")}
        aria-haspopup="dialog"
        aria-expanded={confirming}
        onClick={() => setConfirming(true)}
        disabled={disabled}
      />
      <ConfirmDialog
        open={confirming}
        title={t("clearTitle")}
        confirmLabel={t("clearConfirm")}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          onClear();
        }}
      >
        {t("clearWarning")}
      </ConfirmDialog>
    </>
  );
}

/** 描く間に、何本も描く使い方の操作の知らせ先。 */
interface SeveralBands {
  /** 「戻す」（最後の帯を消す）。 */
  onUndo: () => void;
  /** 「全削除」（描いた帯を全部消す）。 */
  onClear: () => void;
  onFinish: () => void;
}

/** 走りたい所の帯と、地図で描く・直す操作の知らせ先。 */
export interface BandEditing {
  /** 描いた帯（描いた順）。 */
  bands: readonly RideBand[];
  /** 地図に帯を描いている間か。 */
  drawing: boolean;
  /** 描いた帯を通る道が無かったか。 */
  refused: boolean;
  /** 帯を1本描き終えたとき。 */
  onDrawn: (band: RideBand) => void;
  /** 地図で選んだ帯の向きを逆にする（0から数えた番号）。 */
  onReverse: (index: number) => void;
  /** 地図で選んだ帯を消す（0から数えた番号）。 */
  onRemove: (index: number) => void;
  /** 1本描くと描く間が終わる使い方ではnull。 */
  several: SeveralBands | null;
}

/**
 * 地図で帯を描く・選ぶ操作。描く間はペンを持ち（描き始めは入っている）、ペンを入れている間だけなぞって描け、1本描き終えるとペンが
 * 切れて、描いた帯を選ぶ。ペンを切っている間と描いていない間は、地図で押した帯（`onBandSelect`へ0から数えた番号）を`selectedBand`で返し、
 * 逆向き・削除を押せるようにする。`pen`はペンを入れているか。`controls`は地図の上に重ねる操作。
 */
export function useBandEditing(
  mapRef: RefObject<MapLibreMap | null>,
  { bands, drawing, onDrawn, onReverse, onRemove, several: severalBands }: BandEditing,
): { onBandSelect: (index: number | null) => void; selectedBand: number | null; pen: boolean; controls: ReactNode } {
  const t = useTranslations("map.band");
  const [chosenBand, setSelectedBand] = useState<number | null>(null);
  const [pen, setPen] = useState(false);
  const full = bands.length >= routeGenerateConfig.max_map_marks;
  // 描き始めはペンを入れておき（入口を押せばすぐ描ける）、どの操作で描く間を終えてもペンを切る。
  const [wasDrawing, setWasDrawing] = useState(false);
  if (wasDrawing !== drawing) {
    setWasDrawing(drawing);
    setPen(drawing && !full);
    if (drawing) setSelectedBand(null);
  }
  // 戻す・すべて削除・完了と、ペンを入れる（なぞる間に直せる帯を残さない）操作は選びを外す。描き終えた帯は、置き換えても足しても並びの最後になる。
  const selectedBand = chosenBand !== null && bands.length > 0 ? Math.min(chosenBand, bands.length - 1) : null;
  const release = (action: () => void) => () => {
    setSelectedBand(null);
    action();
  };
  const penWidth = usePenWidth();
  useBandDrawing(mapRef, drawing && pen, penWidth.width.px, (band) => {
    onDrawn(band);
    setPen(false);
    setSelectedBand(bands.length);
  });
  const several = drawing ? severalBands : null;
  const empty = bands.length === 0;
  // マスの並びは状態で変えず、今は効かないものを押せなくする。
  const controls = (drawing || selectedBand !== null) && (
    <div
      className={cn(
        "pointer-events-none absolute inset-x-0 z-(--z-map-detail) flex justify-center",
        drawing ? "bottom-16" : "bottom-[calc(var(--mobile-sheet-height,0px)_+_1rem)]",
      )}
    >
      <div className={cn("pointer-events-auto flex gap-px overflow-hidden rounded-sm bg-border", mapCtrlEdge)}>
        {several && (
          <Cell
            icon={<Pencil />}
            label={t("pen")}
            className={cn(pen && "bg-accent-bg text-accent-text")}
            usage={t("penUsage")}
            aria-pressed={pen}
            onClick={() => {
              setSelectedBand(null);
              setPen(!pen);
            }}
            disabled={full}
          />
        )}
        <PenWidthCell {...penWidth} disabled={!drawing} />
        <Cell
          icon={<ArrowLeftRight />}
          label={t("reverse")}
          usage={t("reverseUsage")}
          onClick={() => onReverse(selectedBand!)}
          disabled={selectedBand === null}
        />
        <Cell
          icon={<Trash2 />}
          label={t("remove")}
          usage={t("removeUsage")}
          onClick={release(() => onRemove(selectedBand!))}
          disabled={selectedBand === null}
        />
        {several && (
          <>
            <Cell
              icon={<Undo2 />}
              label={t("undo")}
              usage={t("undoUsage")}
              onClick={release(several.onUndo)}
              disabled={empty}
            />
            <ClearCell disabled={empty} onClear={release(several.onClear)} />
            <Cell icon={<Check />} label={t("finish")} usage={t("finishUsage")} onClick={release(several.onFinish)} />
          </>
        )}
      </div>
    </div>
  );
  return { onBandSelect: setSelectedBand, selectedBand, pen, controls };
}

"use client";

import { useState, type ComponentProps, type ReactNode, type RefObject } from "react";
import { ArrowLeftRight, Check, CirclePlus, Pencil, Trash2, Undo2 } from "lucide-react";
import { useTranslations } from "next-intl";
import type { Map as MapLibreMap } from "maplibre-gl";

import { Button, MapCtrlLabel, mapCtrlEdge } from "@/components/ui/Button/Button";
import { ConfirmDialog } from "@/components/ui/Dialog/Dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { PEN_WIDTHS, useBandDrawing, usePenWidth } from "@/features/map/MapView/useBandDrawing";
import { cn } from "@/lib/cn";
import type { bandListEdits } from "@/lib/rideBand";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import type { Coordinates, RideBand } from "@/types/route";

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
      <PopoverContent side="left" className="rounded-sm p-1">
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

type BandListEdits = ReturnType<typeof bandListEdits>;

/** 走りたい所の帯と、地図で描く・直す操作の知らせ先。戻す・すべて削除は、画面のほかの所に同じ操作があれば渡さない。 */
export interface BandEditing
  extends
    Pick<BandListEdits, "onDrawn" | "onReverse" | "onRemove">,
    Partial<Pick<BandListEdits, "onUndo" | "onClear">> {
  /** 描いた帯（描いた順）。 */
  bands: readonly RideBand[];
  /** 地図に帯を描いている間か。 */
  drawing: boolean;
  /** 描いていない間に、描いた帯を押したとき（描く間に入る）。描いていない間に帯を押せないなら渡さない。 */
  onStart?: () => void;
  /** 描いた帯を通る道が無かったか。 */
  refused: boolean;
  /** 描く間に置ける、必ず通る地点（通る順）と、直す操作の知らせ先。無ければ、経由地のマスを出さない。 */
  waypoints?: {
    places: readonly Coordinates[];
    onAdd: (at: Coordinates) => void;
    onMove: (index: number, at: Coordinates) => void;
    onRemove: (index: number) => void;
  };
  onFinish: () => void;
}

/** 描く間に地図に足すもの。 */
type Mark = "band" | "waypoint";

/**
 * 地図で帯と経由地を足す・選ぶ操作。描く間はペンを持ち（描き始めは入っている）、ペンを入れている間だけなぞって描け、1本描き終えるとペンが
 * 切れて、描いた帯を選ぶ。経由地を入れている間は、地図を押すたびに置く。どちらも切っている間は、地図で押したもの
 * （`onPress`・`onWaypointPress`へ0から数えた番号）を`selectedBand`・`selectedWaypoint`で返し、逆向き・削除を押せるようにする。
 * 描いていない間に帯を押すと、ペンを切ったまま、その帯を選んだ描く間に入る。
 * `pen`はペンを入れているか。`controls`は地図の上に重ねる操作。
 */
export function useBandEditing(
  mapRef: RefObject<MapLibreMap | null>,
  { bands, waypoints, drawing, onStart, onDrawn, onReverse, onRemove, onUndo, onClear, onFinish }: BandEditing,
) {
  const t = useTranslations("map.band");
  const [chosen, setChosen] = useState<{ mark: Mark; index: number } | null>(null);
  const [held, setHeld] = useState<Mark | null>(null);
  const count = { band: bands.length, waypoint: waypoints?.places.length ?? 0 };
  const full = {
    band: count.band >= routeGenerateConfig.max_map_marks,
    waypoint: count.waypoint >= routeGenerateConfig.max_waypoints,
  };
  /** 地図に足す操作のうち、入れているもの。 */
  const tool = held !== null && !full[held] ? held : null;
  // 描き始めはペンを入れておき（入口を押せばすぐ描ける。帯を押して入ったときは直せるよう切っておく）、どの操作で描く間を終えてもペンを
  // 切って帯の選びを外す。
  const [wasDrawing, setWasDrawing] = useState(false);
  if (wasDrawing !== drawing) {
    setWasDrawing(drawing);
    setHeld(drawing && chosen === null && !full.band ? "band" : null);
    if (!drawing) setChosen(null);
  }
  // 戻す・すべて削除・完了と、足す操作を入れる（足す間に直せるものを残さない）操作は選びを外す。描き終えた帯は並びの最後になる。
  const selected = chosen !== null && chosen.index < count[chosen.mark] ? chosen : null;
  const selectedOf = (mark: Mark) => (selected?.mark === mark ? selected.index : null);
  const [selectedBand, selectedWaypoint] = [selectedOf("band"), selectedOf("waypoint")];
  const release = (action: () => void) => () => {
    setChosen(null);
    action();
  };
  const penWidth = usePenWidth();
  const pen = tool === "band";
  useBandDrawing(mapRef, pen, penWidth.width.px, (band) => {
    onDrawn(band);
    setHeld(null);
    setChosen({ mark: "band", index: count.band });
  });
  const empty = count.band === 0;
  const toolCell = (mark: Mark, key: "pen" | "waypoint", icon: ReactNode) => (
    <Cell
      icon={icon}
      label={t(key)}
      className={cn(tool === mark && "bg-accent-bg text-accent-text")}
      usage={t(`${key}Usage`)}
      aria-pressed={tool === mark}
      onClick={release(() => setHeld(tool === mark ? null : mark))}
      disabled={full[mark]}
    />
  );
  // マスの並びは状態で変えず、今は効かないものを押せなくする。
  const controls = drawing && (
    <div
      className={cn(
        // 描く間は隠れている、右の列の所に置く。
        "absolute top-(--map-ctrl-margin) right-(--map-ctrl-margin) z-(--z-map-detail) flex flex-col gap-px overflow-hidden rounded-sm bg-border",
        mapCtrlEdge,
      )}
    >
      {waypoints !== undefined && toolCell("waypoint", "waypoint", <CirclePlus />)}
      {toolCell("band", "pen", <Pencil />)}
      <PenWidthCell {...penWidth} disabled={!pen} />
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
        onClick={release(() =>
          selectedWaypoint === null ? onRemove(selectedBand!) : waypoints!.onRemove(selectedWaypoint),
        )}
        disabled={selected === null}
      />
      {onUndo && (
        <Cell icon={<Undo2 />} label={t("undo")} usage={t("undoUsage")} onClick={release(onUndo)} disabled={empty} />
      )}
      {onClear && <ClearCell disabled={empty} onClear={release(onClear)} />}
      <Cell icon={<Check />} label={t("finish")} usage={t("finishUsage")} onClick={release(onFinish)} />
    </div>
  );
  return {
    /** 地図の帯か、何も無い所（番号がnull）を押したとき。 */
    onPress: (index: number | null, at: Coordinates) => {
      if (tool === "waypoint") return waypoints!.onAdd(at);
      if (!drawing) onStart!();
      setChosen(index === null ? null : { mark: "band", index });
    },
    onWaypointPress: (index: number) => {
      setHeld(null);
      setChosen({ mark: "waypoint", index });
    },
    selectedBand,
    selectedWaypoint,
    pen,
    controls,
  };
}

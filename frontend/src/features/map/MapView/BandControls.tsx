"use client";

import { useEffect, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from "react";
import { ArrowLeftRight, Check, CirclePlus, Lock, Magnet, Pencil, Trash2, Undo2 } from "lucide-react";
import { useTranslations } from "next-intl";
import type { Map as MapLibreMap } from "maplibre-gl";

import { Button, MapCtrlLabel, mapCtrlEdge } from "@/components/ui/Button/Button";
import { ConfirmDialog } from "@/components/ui/Dialog/Dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover/Popover";
import { inkOf } from "@/components/ui/Text/Text";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { PEN_WIDTHS, useBandDrawing, usePenWidth } from "@/features/map/MapView/useBandDrawing";
import { cn } from "@/lib/cn";
import { longitudeScale } from "@/lib/localPlane";
import type { bandListEdits } from "@/lib/rideBand";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import palette from "@/types/generated/palette.json";
import type { Coordinates, DrawnLine, RideBand } from "@/types/route";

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

/** すべて削除のマス。描き直すしかないので、確かめの窓で削除を押したときだけ`onClear`を呼ぶ。`words`はマスの説明と確かめの窓の語。 */
function ClearCell({
  disabled,
  onClear,
  words,
}: {
  disabled: boolean;
  onClear: () => void;
  words: { usage: string; title: string; warning: string };
}) {
  const t = useTranslations("map.band");
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <Cell
        icon={<Trash2 />}
        label={t("clear")}
        usage={words.usage}
        aria-haspopup="dialog"
        aria-expanded={confirming}
        onClick={() => setConfirming(true)}
        disabled={disabled}
      />
      <ConfirmDialog
        open={confirming}
        title={words.title}
        confirmLabel={t("clearConfirm")}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          onClear();
        }}
      >
        {words.warning}
      </ConfirmDialog>
    </>
  );
}

/** 必ず通る道1本。`number`は経由地の中の番号、`joins`は選んでいる候補がその道の通れない所を近くの道でつないだ数（分からなければnull）。 */
interface RoadOnMap {
  road: {
    id: number;
    points: readonly Coordinates[];
    line: readonly Coordinates[];
    drawn: readonly DrawnLine[];
  };
  number: number;
  joins: number | null;
}

/** 必ず通る道（通る順）と、地図で引く・直す操作の知らせ先。 */
interface RoadEditing {
  roads: readonly RoadOnMap[];
  /** 新しい道を足せないか。 */
  full: boolean;
  /** 押した点`points`と直しの線`drawn`を道でつなぎ、番号`id`の道を置き換える（nullなら足す）。置いた道の番号を返し、つなげなければnull。 */
  connect: (points: readonly Coordinates[], drawn: readonly DrawnLine[], id: number | null) => Promise<number | null>;
  /** 番号`id`の道の向きを逆にして、つなぎ直す。 */
  reverse: (id: number) => Promise<number | null>;
  /** 道をつないでいる間か。つなげなかったときの知らせ（無ければnull）と、それを閉じる。 */
  connecting: boolean;
  failure: string | null;
  dismissFailure: () => void;
  remove: (id: number) => void;
  /** 最後に引いた道か最後の直しを取り消せるか・取り消す。 */
  canUndo: boolean;
  undo: () => void;
  clear: () => void;
}

/** 走りたい所の帯と、地図で描く・直す操作の知らせ先。 */
export interface BandEditing extends ReturnType<typeof bandListEdits> {
  /** 描いた帯（描いた順）。 */
  bands: readonly RideBand[];
  /** 地図に帯を描いている間か。 */
  drawing: boolean;
  /** 描いていない間に、描いた帯を押したとき（描く間に入る）。描いていない間に帯を押せないなら渡さない。 */
  onStart?: () => void;
  /** 描いた帯を通る道が無かったか。 */
  refused: boolean;
  /** 描く間に置ける、必ず通る地点（通る順）と、足す・消す操作の知らせ先。無ければ、経由地のマスを出さない。 */
  waypoints?: {
    places: readonly Coordinates[];
    onAdd: (at: Coordinates) => void;
    onRemove: (index: number) => void;
  };
  /** 必ず通る道。渡すと、地図の下に道指定の種類（必ず通る・なるべく通る）を選ぶボタンを出す。 */
  roads?: RoadEditing;
  /** 最後の帯を消す・すべて消す。画面のほかの所に同じ操作があれば渡さず、マスを出さない。 */
  onUndo?: () => void;
  onClear?: () => void;
  /** 描く間を終える。画面のほかの所から次へ進むなら渡さず、マスを出さない。 */
  onFinish?: () => void;
}

/** 描く間に地図に足すもの。`road`の`index`は道の番号、ほかは0から数えた番号。 */
type Mark = "band" | "waypoint" | "road";
/** 道指定の種類。 */
type Kind = "band" | "road";

/** 点`p`に一番近い`line`の点の番号。 */
function nearestIndex(line: readonly Coordinates[], p: Coordinates): number {
  const scale = longitudeScale(p.latitude);
  const distance = (q: Coordinates) => ((q.longitude - p.longitude) * scale) ** 2 + (q.latitude - p.latitude) ** 2;
  return line.reduce((best, q, i) => (distance(q) < distance(line[best]) ? i : best), 0);
}

/** 道を直すために引いた線を、道の走る向きに揃える（引いた線の終わりのほうが道の始まりに近ければ逆にする）。 */
function alongRoad(road: readonly Coordinates[], path: readonly Coordinates[]): Coordinates[] {
  return nearestIndex(road, path[0]) <= nearestIndex(road, path[path.length - 1]) ? [...path] : [...path].reverse();
}

/**
 * 地図で帯と経由地と必ず通る道を足す・選ぶ操作。描く間はペンを持ち（描き始めは入っている）、ペンを入れている間だけなぞって描け、1本描き終えると
 * ペンが切れて、描いた帯を選ぶ。経由地を入れている間は、地図を押すたびに置く。必ず通る道を入れている間は、地図で始まりと終わりを押すと
 * 間を道でつなぎ、つないだ道を選ぶ。必ず通る道を選んでいる間は細いペンを持ち、引いた線を通るようにその道をつなぎ直す。
 * どれも切っている間は、地図で押したもの（`onPress`・`onWaypointPress`へ0から数えた番号、`onRoadPress`へ道の番号）を
 * `selectedBand`・`selectedWaypoint`・`selectedRoad`で返し、逆向き・削除を押せるようにする。描いていない間に帯か道を押すと、
 * それを選んだ描く間に入る。`pen`は地図をなぞって描く間か。`controls`は地図の上に重ねる操作。
 */
export function useBandEditing(
  mapRef: RefObject<MapLibreMap | null>,
  { bands, waypoints, roads, drawing, onStart, onDrawn, onReverse, onRemove, onUndo, onClear, onFinish }: BandEditing,
) {
  const t = useTranslations("map.band");
  // 入れている足す操作（`index`がnull）か、選んでいるもの。足す間に直せるものを残さないよう、どちらか1つだけを持つ。
  const [active, setActive] = useState<{ mark: Mark; index: number | null } | null>(null);
  // 引きかけの必ず通る道の始まり。
  const [roadStart, setRoadStart] = useState<Coordinates | null>(null);
  const connecting = roads?.connecting ?? false;
  // 地図から道をつなぎに行ったか。描く間の外（一覧）でつなげなかった知らせは、地図に出さない。
  const [asked, setAsked] = useState(false);
  const failure = drawing && asked ? (roads?.failure ?? null) : null;
  const choose = (next: { mark: Mark; index: number | null } | null) => {
    setActive(next);
    setRoadStart(null);
    if (failure !== null) roads?.dismissFailure();
  };
  // つなぐ口の応答は待った後に届くので、届いたときの描く間と選びを読む。
  const latest = useRef({ drawing, active });
  useEffect(() => {
    latest.current = { drawing, active };
  });
  const roadList = roads?.roads ?? [];
  const count = { band: bands.length, waypoint: waypoints?.places.length ?? 0, road: roadList.length };
  const full = {
    band: count.band >= routeGenerateConfig.max_map_marks,
    waypoint: count.waypoint >= routeGenerateConfig.max_waypoints,
    road: roads?.full ?? true,
  };
  // 描き始めはペンを入れておき（入口を押せばすぐ描ける。帯を押して入ったときは、その帯を選んでおく）、どの操作で描く間を終えても空にする。
  const [wasDrawing, setWasDrawing] = useState(false);
  if (wasDrawing !== drawing) {
    setWasDrawing(drawing);
    setAsked(false);
    if (!drawing) {
      setActive(null);
      setRoadStart(null);
    } else if (active === null && !full.band) setActive({ mark: "band", index: null });
  }
  /** 地図に足す操作のうち、入れているもの。 */
  const tool = active !== null && active.index === null && !full[active.mark] ? active.mark : null;
  const selectedOf = (mark: "band" | "waypoint") =>
    active?.mark === mark && active.index !== null && active.index < count[mark] ? active.index : null;
  const [selectedBand, selectedWaypoint] = [selectedOf("band"), selectedOf("waypoint")];
  const selectedRoad =
    active?.mark === "road" ? (roadList.find(({ road }) => road.id === active.index)?.road ?? null) : null;
  /** 選びを外して`action`をする（入れている足す操作は切らない）。道の選びを外したら「必ず通る」を入れ、続けて押す戻す・全削除も道に効かせる。 */
  const release = (action: () => void) => () => {
    setActive((active) =>
      active?.index === null ? active : active?.mark === "road" ? { mark: "road", index: null } : null,
    );
    if (failure !== null) roads?.dismissFailure();
    action();
  };
  /** 道をつなぐ口へ送り、置いた道を選ぶ。待つ間に描く間を出た・別の道具や物を選んだなら、選ばない（その操作を上書きしない）。 */
  const connect = (job: Promise<number | null>) => {
    setAsked(true);
    const asked = active;
    void job.then((id) => {
      if (id !== null && latest.current.drawing && latest.current.active === asked) choose({ mark: "road", index: id });
    });
  };
  const penWidth = usePenWidth();
  const pen = tool === "band";
  const roadPen = selectedRoad !== null && !connecting;
  useBandDrawing(
    mapRef,
    pen || roadPen,
    roadPen ? PEN_WIDTHS[0].px : penWidth.width.px,
    (band) => {
      if (selectedRoad === null) {
        onDrawn(band);
        choose({ mark: "band", index: count.band });
        return;
      }
      const road = selectedRoad;
      const line: DrawnLine = {
        line: alongRoad(road.line, band.path),
        half_m: Math.min(routeGenerateConfig.max_drawn_half_m, band.widthM / 2),
      };
      // 口が受ける直しの線の数を超えたら、古い直しから落とす。
      const drawn = [...road.drawn, line].slice(-routeGenerateConfig.max_road_points);
      connect(roads!.connect(road.points, drawn, road.id));
    },
    roadPen ? palette.semantic.pin_waypoint : undefined,
  );
  // 戻す・全削除は、道を選んでいるか「必ず通る」を入れている間は道に、ほかは帯に効く。
  const onRoads = tool === "road" || selectedRoad !== null;
  const empty = onRoads ? count.road === 0 : count.band === 0;
  const toolCell = (mark: Mark, key: "pen" | "waypoint", icon: ReactNode) => (
    <Cell
      icon={icon}
      label={t(key)}
      className={cn(tool === mark && "bg-accent-bg text-accent-text")}
      usage={t(`${key}Usage`)}
      aria-pressed={tool === mark}
      onClick={() => choose(tool === mark ? null : { mark, index: null })}
      disabled={full[mark]}
    />
  );
  const kindButton = (mark: Kind, key: "must" | "prefer", icon: ReactNode, color: string) => (
    <Button
      variant="mapCtrl"
      size="bare"
      className={cn(
        "gap-1.5 rounded-sm px-3 py-2 font-bold [&_svg]:size-5",
        tool === mark && "bg-accent-bg ring-2 ring-current ring-inset",
      )}
      style={{ color: inkOf(color) }}
      usage={t(`${key}Usage`)}
      aria-pressed={tool === mark}
      onClick={() => choose(tool === mark ? null : { mark, index: null })}
      disabled={full[mark]}
    >
      {icon}
      {t(key)}
    </Button>
  );
  // マスの並びは状態で変えず、今は効かないものを押せなくする。
  const controls = drawing && (
    <>
      <div
        className={cn(
          // 描く間は隠れている、右の列の所に置く。
          "absolute top-(--map-ctrl-margin) right-(--map-ctrl-margin) z-(--z-map-detail) flex flex-col gap-px overflow-hidden rounded-sm bg-border",
          mapCtrlEdge,
        )}
      >
        {waypoints !== undefined && toolCell("waypoint", "waypoint", <CirclePlus />)}
        {roads === undefined && toolCell("band", "pen", <Pencil />)}
        <PenWidthCell {...penWidth} disabled={!pen} />
        <Cell
          icon={<ArrowLeftRight />}
          label={t("reverse")}
          usage={t(selectedRoad === null ? "reverseUsage" : "reverseRoadUsage")}
          onClick={() => (selectedRoad === null ? onReverse(selectedBand!) : connect(roads!.reverse(selectedRoad.id)))}
          disabled={(selectedBand === null && selectedRoad === null) || connecting}
        />
        <Cell
          icon={<Trash2 />}
          label={t("remove")}
          usage={t("removeUsage")}
          onClick={release(() =>
            selectedRoad !== null
              ? roads!.remove(selectedRoad.id)
              : selectedWaypoint === null
                ? onRemove(selectedBand!)
                : waypoints!.onRemove(selectedWaypoint),
          )}
          disabled={(selectedBand === null && selectedWaypoint === null && selectedRoad === null) || connecting}
        />
        {onUndo && (
          <Cell
            icon={<Undo2 />}
            label={t("undo")}
            usage={t(onRoads ? "roadUndoUsage" : "undoUsage")}
            onClick={release(onRoads ? roads!.undo : onUndo)}
            disabled={(onRoads ? !roads!.canUndo : empty) || connecting}
          />
        )}
        {onClear && (
          <ClearCell
            disabled={empty || connecting}
            onClear={release(onRoads ? roads!.clear : onClear)}
            words={
              onRoads
                ? { usage: t("roadClearUsage"), title: t("roadClearTitle"), warning: t("roadClearWarning") }
                : { usage: t("clearUsage"), title: t("clearTitle"), warning: t("clearWarning") }
            }
          />
        )}
        {onFinish && <Cell icon={<Check />} label={t("finish")} usage={t("finishUsage")} onClick={onFinish} />}
      </div>
      {roads !== undefined && (
        <div
          role="group"
          aria-label={t("kind")}
          className="absolute bottom-(--map-ctrl-margin) left-1/2 z-(--z-map-detail) flex -translate-x-1/2 gap-2"
        >
          {kindButton("road", "must", <Lock />, palette.semantic.pin_waypoint)}
          {kindButton("band", "prefer", <Magnet />, palette.semantic.ride_band_mark)}
        </div>
      )}
      {failure !== null && (
        <p
          role="alert"
          className="absolute top-(--map-ctrl-margin) left-1/2 z-(--z-map-detail) max-w-[70%] -translate-x-1/2 rounded-sm bg-surface px-3 py-2 text-danger-text shadow-float"
        >
          {failure}
        </p>
      )}
    </>
  );
  /** 地図の帯か、何も無い所（番号がnull）を押したとき。 */
  const onPress = (index: number | null, at: Coordinates) => {
    if (tool === "waypoint") return waypoints!.onAdd(at);
    if (tool === "road") {
      if (connecting) return;
      if (roadStart === null) return setRoadStart(at);
      const start = roadStart;
      setRoadStart(null);
      return connect(roads!.connect([start, at], [], null));
    }
    if (!drawing) onStart!();
    choose(index === null ? null : { mark: "band", index });
  };
  return {
    onPress,
    /** 地図の必ず通る道（番号`id`）を押したとき。地図に足す操作を入れている間は、何も無い所を押したのと同じ。 */
    onRoadPress: (id: number, at: Coordinates) => {
      if (tool !== null) return onPress(null, at);
      if (!drawing) onStart!();
      choose({ mark: "road", index: id });
    },
    onWaypointPress: (index: number) => choose({ mark: "waypoint", index }),
    selectedBand,
    selectedWaypoint,
    selectedRoad: selectedRoad?.id ?? null,
    /** 引きかけの必ず通る道の始まり。 */
    roadStart: tool === "road" ? roadStart : null,
    /** 地図の札で、道（番号`id`）か帯（0から数えた番号）を選ぶ。描いていない間は、描く間に入る。 */
    chooseRoad: (id: number) => {
      if (!drawing) onStart?.();
      choose({ mark: "road", index: id });
    },
    chooseBand: (index: number) => {
      if (!drawing) onStart?.();
      choose({ mark: "band", index });
    },
    pen: pen || roadPen,
    controls,
  };
}

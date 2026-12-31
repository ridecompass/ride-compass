"use client";

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftRight, Check, Flag, ListX, Lock, Magnet, Pencil, Plus, Spline, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import type { Map as MapLibreMap } from "maplibre-gl";

import { StageAction, StageBar, StageTask, type Stage } from "@/components/StageBar/StageBar";
import { Button, EDGE_START } from "@/components/ui/Button/Button";
import { ConfirmDialog } from "@/components/ui/Dialog/Dialog";
import { UndoIcon } from "@/components/ui/icons/icons";
import { inkOf } from "@/components/ui/Text/Text";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/ToggleGroup/ToggleGroup";
import { type Palette, PlacingPalette } from "@/features/map/MapView/PlacingPalette";
import { PEN_WIDTHS, useBandDrawing, usePenWidth } from "@/features/map/MapView/useBandDrawing";
import { longitudeScale } from "@/lib/localPlane";
import type { bandListEdits } from "@/lib/rideBand";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import palette from "@/types/generated/palette.json";
import type { Coordinates, DrawnLine, RideBand } from "@/types/route";

/** 「全削除」。描き直すしかないので、確かめの窓で削除を押したときだけ`onClear`を呼ぶ。`words`はボタンの説明と確かめの窓の語。 */
function ClearAction({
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
      <StageAction
        usage={words.usage}
        aria-haspopup="dialog"
        aria-expanded={confirming}
        onClick={() => setConfirming(true)}
        disabled={disabled}
      >
        <ListX />
        {t("clear")}
      </StageAction>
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
export interface BandEditing extends Pick<ReturnType<typeof bandListEdits>, "onDrawn" | "onReverse" | "onRemove"> {
  /** 描いた帯（描いた順）。 */
  bands: readonly RideBand[];
  /** 地図に帯を描いている間か。 */
  drawing: boolean;
  /** 描いていない間に、描いた帯を押したとき（描く間に入る）。描いていない間に帯を押せないなら渡さない。 */
  onStart?: () => void;
  /** 描いた帯を通る道が無かったか。 */
  refused: boolean;
  /** ルート編集で描く間のもの。渡さなければ、始めの条件の道指定（`search`）。 */
  edit?: {
    /** 描く前の段で、ルートの上に置く端。置く番でなければnull。 */
    placing: "origin" | "destination" | null;
    /** 範囲の中で必ず通る地点（通る順）と、足す・消す操作の知らせ先。 */
    waypoints: {
      places: readonly Coordinates[];
      onAdd: (at: Coordinates) => void;
      onRemove: (index: number) => void;
    };
    /** 描く間の、今することの行を描く所。無ければ（編集の面を畳んでいる）、地図の上に描く。 */
    taskHost: HTMLElement | null;
  };
  /** 始めの条件の道指定で描く間のもの。渡すと、地図の上に、種類（必ず通る・なるべく通る）を選んで段を進める帯を出す。 */
  search?: {
    roads: RoadEditing;
    /** 最後の帯を消す・すべて消す。 */
    onUndo: () => void;
    onClear: () => void;
    /** 描く間を終える。 */
    onFinish: () => void;
  };
}

/** 描く間に地図に足すもの。 */
type Mark = "band" | "waypoint" | "road";
/** 入れている足す操作（`index`が"new"）か、選んでいるもの（`index`は道の番号、ほかは0から数えた番号）。どちらでもなければ`index`がnullで、
 * `mark`が今の種類を持つ。足す間に直せるものを残さないよう、1つの値で持つ。 */
interface Active {
  mark: Mark;
  index: number | "new" | null;
}
const NOTHING: Active = { mark: "band", index: null };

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
 * 地図で帯と経由地と必ず通る道を足す・選ぶ操作。描く間に入るとペンが入っていて（帯や道を押して入ったときは、それを選んでいる）、1本描き終えると
 * ペンが切れて、描いた帯を選ぶ。経由地を入れている間は、地図を押すたびに置く。必ず通る道を入れている間は、地図で始まりと終わりを押すと
 * 間を道でつなぎ、つないだ道を選ぶ。必ず通る道を選んでいる間は、引いた線を通るようにその道をつなぎ直す。
 * どれも入れていない間は、地図で押したもの（`onPress`・`onWaypointPress`へ0から数えた番号、`onRoadPress`へ道の番号）を選ぶ。
 * `pen`は地図をなぞって描く間か。`controls`は地図の上に重ねる帯とパレット。
 */
export function useBandEditing(
  mapRef: RefObject<MapLibreMap | null>,
  { bands, drawing, onStart, onDrawn, onReverse, onRemove, edit, search }: BandEditing,
) {
  const t = useTranslations("map.band");
  const waypoints = edit?.waypoints;
  const roads = search?.roads;
  const [active, setActive] = useState(NOTHING);
  // 引きかけの必ず通る道の始まり。
  const [roadStart, setRoadStart] = useState<Coordinates | null>(null);
  const connecting = roads?.connecting ?? false;
  // 地図から道をつなぎに行ったか。描く間の外（一覧）でつなげなかった知らせは、地図に出さない。
  const [asked, setAsked] = useState(false);
  const failure = drawing && asked ? (roads?.failure ?? null) : null;
  const choose = (next: Active) => {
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
  /** 種類`mark`を足す所から始める。足せない数まで足していれば、直す所から始める。 */
  const adding = (mark: Mark): Active => ({ mark, index: full[mark] ? null : "new" });
  // 入口を押せばすぐ描けるよう、描き始めはペンを入れておき、どの操作で描く間を終えても空にする。
  const [wasDrawing, setWasDrawing] = useState(false);
  if (wasDrawing !== drawing) {
    setWasDrawing(drawing);
    setAsked(false);
    if (!drawing) {
      setActive(NOTHING);
      setRoadStart(null);
    } else if (active.index === null) setActive(adding("band"));
  }
  // 選べない種類（1つも無いまま、足せる数が埋まった）になったら、入ったときと同じ段に戻す。
  const unavailable = search !== undefined && full[active.mark] && count[active.mark] === 0;
  const { mark, index } = unavailable ? adding("band") : active;
  // 直すものが無い種類は、足すところへ戻す（ルート編集は、ペンを切って地図を動かせるよう戻さない）。
  const isNew = index === "new" || (search !== undefined && count[mark] === 0);
  /** 地図に足す操作のうち、入れているもの。 */
  const tool = drawing && isNew && !full[mark] ? mark : null;
  const selectedOf = (of: "band" | "waypoint") =>
    mark === of && typeof index === "number" && index < count[of] ? index : null;
  const [selectedBand, selectedWaypoint] = [selectedOf("band"), selectedOf("waypoint")];
  const selectedRoad = mark === "road" ? (roadList.find(({ road }) => road.id === index)?.road ?? null) : null;
  /** 道をつなぐ口へ送り、置いた道を選ぶ。待つ間に描く間を出た・別の道具や物を選んだなら、選ばない（その操作を上書きしない）。 */
  const connect = (job: Promise<number | null>) => {
    setAsked(true);
    const asked = active;
    void job.then((id) => {
      if (id !== null && latest.current.drawing && latest.current.active === asked) choose({ mark: "road", index: id });
    });
  };
  const penWidth = usePenWidth();
  const [roadWidth, setRoadWidth] = useState<(typeof PEN_WIDTHS)[number]>(PEN_WIDTHS[0]);
  const pen = tool === "band";
  const roadPen = selectedRoad !== null && !connecting;
  useBandDrawing(
    mapRef,
    pen || roadPen,
    roadPen ? roadWidth.px : penWidth.width.px,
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

  const onRoads = mark === "road";
  /** 選んでいる種類の道をつないでいて、次の操作を待つ間か。 */
  const waiting = onRoads && connecting;
  const nextEnd = roadStart === null ? "start" : "end";
  /** パレットに並べるもの。今、地図に何も足せなければnull。 */
  const paletteOf = (): Palette | null => {
    const single = { widths: false, full: [], deselectable: false };
    const widths = { ...single, places: [], widths: true };
    if (edit?.placing) return { ...single, places: [edit.placing], value: edit.placing };
    if (!drawing) return null;
    if (edit)
      return {
        places: ["waypoint"],
        widths: true,
        value: tool === "waypoint" ? tool : pen ? penWidth.width.key : "",
        full: [...(full.waypoint ? ["waypoint" as const] : []), ...(full.band ? ["widths" as const] : [])],
        // 外している間は、地図を動かし、置いたものをつかめる。
        deselectable: true,
      };
    if (pen) return { ...widths, value: penWidth.width.key };
    if (roadPen) return { ...widths, value: roadWidth.key };
    return tool === "road" && !waiting ? { ...single, places: [nextEnd], value: nextEnd } : null;
  };
  const onPalette = (value: string) => {
    if (value === "") return choose({ mark, index: null });
    if (value === "waypoint") return choose(adding(value));
    const width = PEN_WIDTHS.find(({ key }) => key === value);
    if (width === undefined) return;
    if (roadPen) return setRoadWidth(width);
    penWidth.choose(width.key);
    if (!pen) choose(adding("band"));
  };
  const paletteShown = paletteOf();
  const paletteElement = paletteShown && <PlacingPalette {...paletteShown} onChoose={onPalette} />;

  /** 今することの文の鍵。 */
  const task = () => {
    if (waiting) return "connecting";
    if (selectedBand !== null) return "band";
    if (selectedWaypoint !== null) return "waypoint";
    if (selectedRoad !== null) return "road";
    if (edit) return "edit";
    if (tool === "road") return nextEnd;
    if (tool === "band") return "line";
    return onRoads ? "chooseRoad" : "chooseBand";
  };
  const reverse = (
    <StageAction
      usage={t(onRoads ? "reverseRoadUsage" : "reverseUsage")}
      disabled={(selectedBand === null && selectedRoad === null) || waiting}
      onClick={() => (selectedRoad === null ? onReverse(selectedBand!) : connect(roads!.reverse(selectedRoad.id)))}
    >
      <ArrowLeftRight />
      {t("reverse")}
    </StageAction>
  );
  const remove = (
    <StageAction
      usage={t("removeUsage")}
      disabled={(selectedBand === null && selectedWaypoint === null && selectedRoad === null) || waiting}
      onClick={() => {
        choose({ mark, index: null });
        if (selectedRoad !== null) roads!.remove(selectedRoad.id);
        else if (selectedWaypoint !== null) waypoints!.onRemove(selectedWaypoint);
        else onRemove(selectedBand!);
      }}
    >
      <Trash2 />
      {t("remove")}
    </StageAction>
  );
  // 直す段でだけ、直す操作を出す。ルート編集には直す段が無いので、選んでいる間に出す。
  const fixing = tool === null || waiting;
  const taskLine = (
    <StageTask
      actions={
        <>
          {(edit ? selectedBand !== null : fixing) && reverse}
          {(edit ? selectedBand !== null || selectedWaypoint !== null : fixing) && remove}
        </>
      }
    >
      {t(`task.${task()}`)}
    </StageTask>
  );

  const searchBar = () => {
    const { onUndo, onClear, onFinish } = search!;
    const first = { usage: t("addUsage"), disabled: full[mark] || waiting, onClick: () => choose(adding(mark)) };
    const last = onRoads ? (roadList.at(-1)?.road.id ?? null) : count.band - 1;
    const steps = onRoads ? (["start", "end", "fix"] as const) : (["line", "fix"] as const);
    const current = fixing ? "fix" : onRoads ? nextEnd : "line";
    const at = steps.findIndex((key) => key === current);
    const icons = { line: <Pencil />, start: <Flag />, end: <Flag />, fix: <Spline /> };
    const presses = {
      line: first,
      start: first,
      end: undefined,
      fix: {
        usage: t("fixUsage"),
        disabled: count[mark] === 0 || waiting,
        onClick: () => choose({ mark, index: last }),
      },
    };
    const stages = steps.map((key, i): Stage => ({
      key,
      name: t(key),
      icon: icons[key],
      done: i < at,
      press: presses[key],
    }));
    const kindItem = (value: "road" | "band", key: "must" | "prefer", icon: ReactNode, color: string) => (
      <ToggleGroupItem
        value={value}
        usage={t(`${key}Usage`)}
        disabled={full[value] && count[value] === 0}
        className="min-h-7.5 flex-1 gap-1 font-bold [&_svg]:size-3.5"
        style={mark === value ? { backgroundColor: color } : { color: inkOf(color) }}
      >
        {icon}
        {t(key)}
      </ToggleGroupItem>
    );
    return (
      <StageBar
        exit={
          <Button variant="text" size="sm" className={EDGE_START} usage={t("finishUsage")} onClick={onFinish}>
            <Check />
            {t("finish")}
          </Button>
        }
        actions={
          <>
            <StageAction
              usage={t(onRoads ? "roadUndoUsage" : "undoUsage")}
              disabled={waiting || (roadStart === null && !(onRoads ? roads!.canUndo : count.band > 0))}
              onClick={() => {
                if (failure !== null) roads!.dismissFailure();
                if (roadStart !== null) setRoadStart(null);
                else if (onRoads) roads!.undo();
                else onUndo();
              }}
            >
              <UndoIcon />
              {t("undo")}
            </StageAction>
            <ClearAction
              disabled={waiting || (roadStart === null && count[mark] === 0)}
              onClear={() => {
                choose({ mark, index: null });
                (onRoads ? roads!.clear : onClear)();
              }}
              words={
                onRoads
                  ? { usage: t("roadClearUsage"), title: t("roadClearTitle"), warning: t("roadClearWarning") }
                  : { usage: t("clearUsage"), title: t("clearTitle"), warning: t("clearWarning") }
              }
            />
          </>
        }
        mode={
          <ToggleGroup
            variant="compact"
            value={mark}
            onValueChange={(value) => choose(adding(value === "road" ? "road" : "band"))}
            aria-label={t("kind")}
            usage={t("drawUsage")}
            className="w-full"
          >
            {kindItem("road", "must", <Lock />, palette.semantic.pin_waypoint)}
            {kindItem("band", "prefer", <Magnet />, palette.semantic.ride_band_mark)}
          </ToggleGroup>
        }
        label={t("stages")}
        stages={stages}
        current={current}
        add={
          fixing && (
            <Button variant="soft" size="sm" className="px-2" {...first}>
              <Plus />
              {t("add")}
            </Button>
          )
        }
        task={
          <>
            {taskLine}
            {failure !== null && (
              <p role="alert" className="text-hint m-0 text-danger-text">
                {failure}
              </p>
            )}
          </>
        }
      />
    );
  };
  const bar = drawing && (search ? searchBar() : edit?.taskHost ? null : taskLine);
  // 描く間は隠れている、地図の上と右の列の所に置く。スマホは帯が画面の上の端を占め、パレットはその下に置く。
  const controls = (
    <>
      {edit?.taskHost && drawing && createPortal(taskLine, edit.taskHost)}
      {(paletteElement || bar) && (
        <div className="pointer-events-none absolute inset-0 z-(--z-map-detail) flex items-start justify-end gap-2 p-(--map-ctrl-margin) max-mobile:flex-col max-mobile:items-stretch max-mobile:justify-start max-mobile:gap-0 max-mobile:p-0">
          {bar && (
            <div className="pointer-events-auto mx-auto max-w-md min-w-0 flex-1 rounded-md bg-surface px-3 py-2 shadow-float max-mobile:m-0 max-mobile:max-w-none max-mobile:flex-none max-mobile:rounded-none max-mobile:border-b max-mobile:border-border max-mobile:py-1 max-mobile:shadow-none">
              {bar}
            </div>
          )}
          <div className="flex w-(--map-ctrl-column-width) flex-none max-mobile:m-(--map-ctrl-margin) max-mobile:self-end">
            {paletteElement}
          </div>
        </div>
      )}
    </>
  );
  /** 地図の帯か、何も無い所（番号がnull）を押したとき。 */
  const onPress = (index: number | null, at: Coordinates) => {
    if (tool === "waypoint") return waypoints!.onAdd(at);
    if (tool === "road") {
      if (connecting) return;
      if (roadStart === null) return setRoadStart(at);
      setRoadStart(null);
      return connect(roads!.connect([roadStart, at], [], null));
    }
    if (!drawing) onStart!();
    choose({ mark: index === null ? mark : "band", index });
  };
  /** 地図の札で、道（番号`id`）か帯（0から数えた番号）を選ぶ。描いていない間は、描く間に入る。 */
  const pick = (mark: Mark) => (index: number) => {
    if (!drawing) onStart!();
    choose({ mark, index });
  };
  return {
    onPress,
    /** 地図の必ず通る道（番号`id`）を押したとき。地図に足す操作を入れている間は、何も無い所を押したのと同じ。 */
    onRoadPress: (id: number, at: Coordinates) => (tool === null ? pick("road")(id) : onPress(null, at)),
    onWaypointPress: (index: number) => choose({ mark: "waypoint", index }),
    selectedBand,
    selectedWaypoint,
    selectedRoad: selectedRoad?.id ?? null,
    roadStart: tool === "road" ? roadStart : null,
    chooseRoad: pick("road"),
    chooseBand: pick("band"),
    pen: pen || roadPen,
    controls,
  };
}

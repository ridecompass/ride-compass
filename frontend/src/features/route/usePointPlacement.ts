"use client";

import { useCallback, useMemo, useState } from "react";

import { samePosition } from "@/lib/geoDistance";
import { bandListEdits } from "@/lib/rideBand";
import type {
  Coordinates,
  DrawnRoad,
  PinRole,
  PlaceCandidate,
  PlacedWaypoint,
  PointTarget,
  RideBand,
} from "@/types/route";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";

/** 経由地を、生成が受け付ける数まで置いてあるか（置いてあれば、もう足さない）。 */
export function waypointsFull(waypoints: readonly PlacedWaypoint[]): boolean {
  return waypoints.length >= routeGenerateConfig.max_waypoints;
}

/** 経由地が必ず通る道か。 */
export const isDrawnRoad = (waypoint: PlacedWaypoint): waypoint is DrawnRoad => "line" in waypoint;

/** 並びの`from`番目を`to`番目へ動かしたあと、いま`index`番目のものが何番目になるか（間のものは1つずつ詰まる）。 */
export function reorderedIndex(index: number, from: number, to: number): number {
  if (index === from) return to;
  if (from < index && index <= to) return index - 1;
  if (to <= index && index < from) return index + 1;
  return index;
}

/** 地点`a`と`b`が同じ地点を指すか（経由地は番号まで同じ）。 */
export function samePointTarget(a: PointTarget, b: PointTarget): boolean {
  return a.role === b.role && (a.role !== "waypoint" || (b.role === "waypoint" && a.index === b.index));
}

/**
 * 通る順の並び（出発地・経由地・周回でなければ目的地）の、席（`target`）とそこに置いたもの（`at`）。地点の一覧の行の番号と、
 * 並べ替えの番号はこの並びの番号。
 * 周回の間は目的地の席を持たない。
 */
export function pointSequence<T>(
  loop: boolean,
  points: { origin: T; waypoints: readonly T[]; destination: T },
): { target: PointTarget; at: T }[] {
  return [
    { target: { role: "origin" }, at: points.origin },
    ...points.waypoints.map((at, index) => ({ target: { role: "waypoint" as const, index }, at })),
    ...(loop ? [] : [{ target: { role: "destination" as const }, at: points.destination }]),
  ];
}

/** 描く操作1つを取り消すのに要る、その前の形。走りたい所なら帯の並び、必ず通る道なら道`id`の形（無かったならnull）と経由地の中の席。 */
type DrawnStep = { bands: readonly RideBand[] } | { id: number; before: DrawnRoad | null; at: number };

/** 経由地と走りたい所と、描いた順の手順（最後のものから取り消す）。 */
interface Placed {
  waypoints: readonly PlacedWaypoint[];
  bands: readonly RideBand[];
  steps: readonly DrawnStep[];
}
const NOTHING_PLACED: Placed = { waypoints: [], bands: [], steps: [] };

const roadIndex = (waypoints: readonly PlacedWaypoint[], id: number) =>
  waypoints.findIndex((waypoint) => isDrawnRoad(waypoint) && waypoint.id === id);

interface PointPlacementInputs {
  /** 周回か（終点を出発地にする）。周回の間も置いた目的地は消さずに覚えておき、生成にも画面にも使わない（外すと戻る）。 */
  loop: boolean;
  /** 出発地を置いたとき（出発地は位置の取得と同じ持ち主が持つ）。 */
  onOriginPlace: (point: Coordinates) => void;
}

/**
 * 地点（出発地以外）: 経由地と目的地と、地点の一覧で選んでいる行、検索・名前のある点で置いた地点の候補。
 * 場所は保存しない——行くたびに変わるうえ、古いピンが残っていると気づかないまま生成してしまう。
 */
export function usePointPlacement({ loop, onOriginPlace }: PointPlacementInputs) {
  // 経由地（通る順。点と必ず通る道）と、走りたい所として描いた帯（描いた順）。
  const [{ waypoints, bands, steps }, setPlaced] = useState(NOTHING_PLACED);
  const setWaypoints = useCallback(
    (next: (waypoints: readonly PlacedWaypoint[]) => readonly PlacedWaypoint[]) =>
      setPlaced((prev) => ({ ...prev, waypoints: next(prev.waypoints) })),
    [],
  );
  const moveWaypoint = useCallback(
    (index: number, point: Coordinates) => {
      setWaypoints((prev) => prev.map((current, i) => (i === index ? point : current)));
    },
    [setWaypoints],
  );
  const addWaypoint = useCallback(
    (point: Coordinates) => {
      setWaypoints((prev) => [...prev, point]);
    },
    [setWaypoints],
  );
  /** 必ず通る道を置く。同じ`id`の道があればその席で置き換え、無ければ`fresh`（新しく引いた道）のときだけ末尾に足す（生成が受け付ける数までで、超えれば置かない）。 */
  const placeRoad = useCallback((road: DrawnRoad, fresh: boolean) => {
    setPlaced((prev) => {
      const at = roadIndex(prev.waypoints, road.id);
      if (at < 0 && (!fresh || waypointsFull(prev.waypoints))) return prev;
      const before = at < 0 ? null : (prev.waypoints[at] as DrawnRoad);
      return {
        ...prev,
        waypoints: at < 0 ? [...prev.waypoints, road] : prev.waypoints.with(at, road),
        steps: [...prev.steps, { id: road.id, before, at }],
      };
    });
  }, []);

  // 地図に描いている間か。
  const [drawing, setDrawing] = useState(false);
  const bandEdits = useMemo(
    () =>
      bandListEdits((next) =>
        setPlaced((prev) => {
          const bands = next(prev.bands);
          return bands === prev.bands ? prev : { ...prev, bands, steps: [...prev.steps, { bands: prev.bands }] };
        }),
      ),
    [],
  );

  // 置いた目的地（周回の間は覚えておくだけ）。生成と画面が読むのは、周回の間を外した`destination`（下の返り値）。
  const [placedDestination, setDestination] = useState<Coordinates | null>(null);
  const clearDestination = useCallback(() => setDestination(null), []);
  const destination = loop ? null : placedDestination;

  // 地点の一覧で選んでいる行（探す小窓と☆の行）。何も選んでいない間と、周回で目的地の行が無い間は出発地。経由地を減らす操作は、
  // 選んでいる経由地も同じ操作の中で直す。
  const [chosenPoint, setChosenPoint] = useState<PointTarget | null>(null);
  const selectedPoint = useMemo<PointTarget>(
    () => (chosenPoint === null || (chosenPoint.role === "destination" && loop) ? { role: "origin" } : chosenPoint),
    [chosenPoint, loop],
  );

  const selectPoint = useCallback((target: PointTarget) => setChosenPoint(target), []);
  // 通る順の並び（`pointSequence`）の`from`番目を`to`番目へ動かし、置いた位置の役割にする。
  // 置いていない目的地は空の席として並びの末尾にあり、経由地をそこへ動かすと目的地になる。出発地は位置の持ち主が持つので、
  // 呼び出し側が今の位置を渡す（先頭が変わったら、新しい先頭を出発地として置く。現在地を追っていた出発地も、動かした時点の
  // 位置の地点になる）。選んでいる地点は、番号・役割ではなく同じ地点に付けたままにする（番号のまま残すと、入れ替わった別の
  // 地点を選んだことになる）。
  const reorderPoints = useCallback(
    (from: number, to: number, origin: Coordinates) => {
      const order = pointSequence<PlacedWaypoint | null>(loop, { origin, waypoints, destination: placedDestination });
      const next = order.map((slot) => slot.at);
      next.splice(to, 0, ...next.splice(from, 1));
      const [first] = next;
      const last = loop ? next.length : next.length - 1;
      // 必ず通る道は経由地にだけ置ける（出発地・目的地の席へは動かさない）。
      const end = loop ? null : next[last];
      if (first === null || isDrawnRoad(first) || (end != null && isDrawnRoad(end))) return;
      if (first !== origin) onOriginPlace(first);
      setWaypoints(() => next.slice(1, last).filter((point) => point !== null));
      if (!loop) setDestination(end ?? null);
      if (chosenPoint === null || (chosenPoint.role === "waypoint" && chosenPoint.index === null)) return;
      const chosenAt = order.findIndex((slot) => samePointTarget(slot.target, selectedPoint));
      if (chosenAt < 0 || order[chosenAt].at === null) return;
      setChosenPoint(order[reorderedIndex(chosenAt, from, to)].target);
    },
    [waypoints, setWaypoints, loop, placedDestination, onOriginPlace, chosenPoint, selectedPoint],
  );
  // 経由地を消すと後ろの番号を詰めるので、選んでいる経由地も同じに詰める（番号のまま残すと、次の経由地を選んだことになる）。
  const removeWaypoint = useCallback((index: number) => {
    setPlaced((prev) => {
      const removed = prev.waypoints[index];
      return {
        ...prev,
        waypoints: prev.waypoints.filter((_, i) => i !== index),
        // 一覧で消した道は、描く操作の取り消しでは戻さない。
        steps: isDrawnRoad(removed)
          ? prev.steps.filter((step) => !("id" in step) || step.id !== removed.id)
          : prev.steps,
      };
    });
    setChosenPoint((current) => {
      if (current?.role !== "waypoint" || current.index === null || current.index < index) return current;
      return current.index === index ? null : { role: "waypoint", index: current.index - 1 };
    });
  }, []);

  /** 経由地を`order`（今の番号か、足す道）の並びにし、選んでいる経由地の番号も合わせる（消えたら、選びを外す）。 */
  const arrangeWaypoints = useCallback(
    (order: readonly (number | DrawnRoad)[], rest: Omit<Placed, "waypoints">) => {
      setPlaced({ ...rest, waypoints: order.map((slot) => (typeof slot === "number" ? waypoints[slot] : slot)) });
      setChosenPoint((current) => {
        if (current?.role !== "waypoint" || current.index === null) return current;
        const index = order.indexOf(current.index);
        return index < 0 ? null : { role: "waypoint", index };
      });
    },
    [waypoints],
  );
  /** 番号`id`の必ず通る道を消す。 */
  const removeRoad = useCallback(
    (id: number) => {
      const at = roadIndex(waypoints, id);
      if (at < 0) return;
      const step = { id, before: waypoints[at] as DrawnRoad, at };
      arrangeWaypoints([...waypoints.keys()].toSpliced(at, 1), { bands, steps: [...steps, step] });
    },
    [waypoints, bands, steps, arrangeWaypoints],
  );
  const lastStep = steps.at(-1);
  /** 走りたい所と必ず通る道を描く・直す・消す操作の、最後の1つを取り消せるか（消した道は、経由地が数に達していれば戻せない）。 */
  const canUndoDrawn =
    lastStep !== undefined &&
    ("bands" in lastStep ||
      lastStep.before === null ||
      roadIndex(waypoints, lastStep.id) >= 0 ||
      !waypointsFull(waypoints));
  const undoDrawn = useCallback(() => {
    if (!canUndoDrawn) return;
    const rest = { bands, steps: steps.slice(0, -1) };
    if ("bands" in lastStep) return setPlaced({ ...rest, waypoints, bands: lastStep.bands });
    const at = roadIndex(waypoints, lastStep.id);
    const order = [...waypoints.keys()];
    if (lastStep.before === null) arrangeWaypoints(order.toSpliced(at, 1), rest);
    else if (at < 0)
      arrangeWaypoints((order as (number | DrawnRoad)[]).toSpliced(lastStep.at, 0, lastStep.before), rest);
    else setPlaced({ ...rest, waypoints: waypoints.with(at, lastStep.before) });
  }, [canUndoDrawn, lastStep, waypoints, bands, steps, arrangeWaypoints]);
  /** 走りたい所と必ず通る道を全部消す（点の経由地は残す）。取り消せない。 */
  const clearDrawn = useCallback(
    () =>
      arrangeWaypoints(
        [...waypoints.keys()].filter((i) => !isDrawnRoad(waypoints[i])),
        NOTHING_PLACED,
      ),
    [waypoints, arrangeWaypoints],
  );

  /** 置いた経由地・目的地（周回の間に覚えている目的地も）・走りたい所を消し、選んでいる地点を既定へ戻す。出発地は位置の持ち主が持つので残る。 */
  const clearPoints = useCallback(() => {
    setPlaced(NOTHING_PLACED);
    setDestination(null);
    setChosenPoint(null);
  }, []);

  // 検索・名前のある点で置いた地点の候補。名前を出すのは、その地点がまだ候補の位置にある間だけ（ピンを動かすと、
  // 名前の所ではなくなる）。
  const [found, setFound] = useState<PlaceCandidate[]>([]);

  // 地点を役`role`に置き、置いた地点を選ぶ——どこに置いたかを地点の一覧で確かめられる。経由地は`waypointIndex`番目を置き直し、
  // 無ければ足す。足すのは生成が受け付ける数まで（開いた候補の一覧からは、数に達した後にも選べる）。探した・名前のある点から置いたなら、
  // その候補`spot`として覚える。
  const placePoint = useCallback(
    (role: PinRole, point: Coordinates, spot: PlaceCandidate | null, waypointIndex: number | null) => {
      if (role !== "waypoint") {
        if (role === "origin") onOriginPlace(point);
        else setDestination(point);
        setChosenPoint({ role });
      } else if (waypointIndex !== null) {
        moveWaypoint(waypointIndex, point);
        setChosenPoint({ role: "waypoint", index: waypointIndex });
      } else if (!waypointsFull(waypoints)) {
        addWaypoint(point);
        setChosenPoint({ role: "waypoint", index: waypoints.length });
      } else return;
      if (spot !== null) setFound((prev) => [...prev, spot]);
    },
    [onOriginPlace, moveWaypoint, addWaypoint, waypoints],
  );
  /** 地点`at`が検索で置いたときの位置のままなら、その候補。 */
  const foundAt = useCallback(
    (at: Coordinates | null): PlaceCandidate | null =>
      at === null ? null : (found.findLast((candidate) => samePosition(candidate, at)) ?? null),
    [found],
  );

  return {
    bands,
    bandEdits,
    drawing,
    setDrawing,
    waypoints,
    removeWaypoint,
    moveWaypoint,
    placeRoad,
    removeRoad,
    canUndoDrawn,
    undoDrawn,
    clearDrawn,
    reorderPoints,
    /** 生成と画面（地点の並び・地図のピン）が使う目的地（周回の間はnull）。 */
    destination,
    setDestination,
    clearDestination,
    clearPoints,
    selectedPoint,
    selectPoint,
    placePoint,
    foundAt,
  };
}

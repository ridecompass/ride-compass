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
  // 経由地（通る順。点と必ず通る道）。
  const [waypoints, setWaypoints] = useState<PlacedWaypoint[]>([]);
  const moveWaypoint = useCallback((index: number, point: Coordinates) => {
    setWaypoints((prev) => prev.map((current, i) => (i === index ? point : current)));
  }, []);
  const addWaypoint = useCallback((point: Coordinates) => {
    setWaypoints((prev) => [...prev, point]);
  }, []);
  /** 必ず通る道を置く。同じ`id`の道があればその席で置き換え、無ければ`fresh`（新しく引いた道）のときだけ末尾に足す（生成が受け付ける数までで、超えれば置かない）。 */
  const placeRoad = useCallback((road: DrawnRoad, fresh: boolean) => {
    setWaypoints((prev) => {
      const at = prev.findIndex((waypoint) => isDrawnRoad(waypoint) && waypoint.id === road.id);
      if (at >= 0) return prev.map((waypoint, i) => (i === at ? road : waypoint));
      return !fresh || waypointsFull(prev) ? prev : [...prev, road];
    });
  }, []);

  // 走りたい所として描いた帯（描いた順）と、地図に描いている間か。
  const [bands, setBands] = useState<readonly RideBand[]>([]);
  const [drawing, setDrawing] = useState(false);
  const bandEdits = useMemo(
    () => ({
      ...bandListEdits(setBands),
      /** 最後の帯を消す。 */
      onUndo: () => setBands((bands) => bands.slice(0, -1)),
      onClear: () => setBands([]),
    }),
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
      setWaypoints(next.slice(1, last).filter((point) => point !== null));
      if (!loop) setDestination(end ?? null);
      if (chosenPoint === null || (chosenPoint.role === "waypoint" && chosenPoint.index === null)) return;
      const chosenAt = order.findIndex((slot) => samePointTarget(slot.target, selectedPoint));
      if (chosenAt < 0 || order[chosenAt].at === null) return;
      setChosenPoint(order[reorderedIndex(chosenAt, from, to)].target);
    },
    [waypoints, loop, placedDestination, onOriginPlace, chosenPoint, selectedPoint],
  );
  // 経由地を消すと後ろの番号を詰めるので、選んでいる経由地も同じに詰める（番号のまま残すと、次の経由地を選んだことになる）。
  const removeWaypoint = useCallback((index: number) => {
    setWaypoints((prev) => prev.filter((_, i) => i !== index));
    setChosenPoint((current) => {
      if (current?.role !== "waypoint" || current.index === null || current.index < index) return current;
      return current.index === index ? null : { role: "waypoint", index: current.index - 1 };
    });
  }, []);

  /** 番号`ids`の必ず通る道を消し、選んでいる経由地の番号も詰める（消した道を選んでいたら、選びを外す）。 */
  const removeRoads = useCallback(
    (ids: ReadonlySet<number>) => {
      const removed = waypoints.map((waypoint) => isDrawnRoad(waypoint) && ids.has(waypoint.id));
      setWaypoints((prev) => prev.filter((waypoint) => !(isDrawnRoad(waypoint) && ids.has(waypoint.id))));
      setChosenPoint((current) => {
        if (current?.role !== "waypoint" || current.index === null) return current;
        if (removed[current.index]) return null;
        return { role: "waypoint", index: current.index - removed.slice(0, current.index).filter(Boolean).length };
      });
    },
    [waypoints],
  );

  /** 置いた経由地・目的地（周回の間に覚えている目的地も）・走りたい所を消し、選んでいる地点を既定へ戻す。出発地は位置の持ち主が持つので残る。 */
  const clearPoints = useCallback(() => {
    setWaypoints([]);
    setBands([]);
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
    removeRoads,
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

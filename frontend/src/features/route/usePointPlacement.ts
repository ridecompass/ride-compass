"use client";

import { useCallback, useMemo, useState } from "react";

import { samePosition } from "@/lib/geoDistance";
import type { Coordinates, PinRole, PlaceCandidate, PointTarget, RideBand } from "@/types/route";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";

/** 経由地を、生成が受け付ける数まで置いてあるか（置いてあれば、もう足さない）。 */
export function waypointsFull(waypoints: readonly Coordinates[]): boolean {
  return waypoints.length >= routeGenerateConfig.max_waypoints;
}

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
  /** 地図で出発地を置いたとき（出発地は位置の取得と同じ持ち主が持つ）。 */
  onOriginPlace: (point: Coordinates) => void;
  /** 出発地が分かっているか（取れたか、手で置いたか）。 */
  originLocated: boolean;
}

/**
 * 地点（出発地以外）: 経由地と目的地と、地図のタップで置く地点の選び、検索・名前のある点で置いた地点の候補。
 * 場所は保存しない——行くたびに変わるうえ、古いピンが残っていると気づかないまま生成してしまう。
 */
export function usePointPlacement({ loop, onOriginPlace, originLocated }: PointPlacementInputs) {
  // 経由地（通る順）。
  const [waypoints, setWaypoints] = useState<Coordinates[]>([]);
  const moveWaypoint = useCallback((index: number, point: Coordinates) => {
    setWaypoints((prev) => prev.map((current, i) => (i === index ? point : current)));
  }, []);
  const addWaypoint = useCallback((point: Coordinates) => {
    setWaypoints((prev) => [...prev, point]);
  }, []);

  // 走りたい所として描いた帯（描いた順）と、地図に描いている間か。
  const [bands, setBands] = useState<RideBand[]>([]);
  const [drawing, setDrawing] = useState(false);
  // 描ける本数（backend が受ける印の数）を超えて描いた帯は足さない。
  const addBand = useCallback(
    (band: RideBand) => setBands((prev) => (prev.length >= routeGenerateConfig.max_map_marks ? prev : [...prev, band])),
    [],
  );
  const removeBand = useCallback((index: number) => setBands((prev) => prev.filter((_, i) => i !== index)), []);
  const undoBand = useCallback(() => setBands((prev) => prev.slice(0, -1)), []);
  const reverseBand = useCallback(
    (index: number) =>
      setBands((prev) => prev.map((band, i) => (i === index ? { ...band, path: [...band.path].reverse() } : band))),
    [],
  );

  // 置いた目的地（周回の間は覚えておくだけ）。生成と画面が読むのは、周回の間を外した`destination`（下の返り値）。
  const [placedDestination, setDestination] = useState<Coordinates | null>(null);
  const clearDestination = useCallback(() => setDestination(null), []);
  const destination = loop ? null : placedDestination;

  // 選んでいる地点（地図のタップが置く地点）。何も選んでいない間は、出発地が分かっていて、目的地へ向かうのに目的地が無ければ
  // 目的地（読み込み直して目的地の形で始まっても、地図をタップすれば目的地が置かれる）、ほかは出発地。出発地が分からない間は
  // 出発地——地図のタップで、まず出発地を置く。周回で目的地を使わない間も出発地——
  // 周回を作る人が地図を触っても目的地が置かれず、選ばれて見える行の地点と置かれる地点がいつも同じになる。
  // 経由地を減らす操作は、選んでいる経由地も同じ操作の中で直す。
  const [chosenPoint, setChosenPoint] = useState<PointTarget | null>(null);
  const selectedPoint = useMemo<PointTarget>(() => {
    if (chosenPoint === null)
      return { role: originLocated && !loop && placedDestination === null ? "destination" : "origin" };
    return chosenPoint.role === "destination" && loop ? { role: "origin" } : chosenPoint;
  }, [chosenPoint, originLocated, loop, placedDestination]);

  const selectPoint = useCallback((target: PointTarget) => setChosenPoint(target), []);
  /** 選んでいる地点を既定（上の何も選んでいない間の地点）へ戻す。 */
  const clearChosenPoint = useCallback(() => setChosenPoint(null), []);
  // 通る順の並び（`pointSequence`）の`from`番目を`to`番目へ動かし、置いた位置の役割にする。
  // 置いていない目的地は空の席として並びの末尾にあり、経由地をそこへ動かすと目的地になる。出発地は位置の持ち主が持つので、
  // 呼び出し側が今の位置を渡す（先頭が変わったら、新しい先頭を出発地として置く。現在地を追っていた出発地も、動かした時点の
  // 位置の地点になる）。選んでいる地点は、番号・役割ではなく同じ地点に付けたままにする（番号のまま残すと、入れ替わった別の
  // 地点を選んだことになる）。
  const reorderPoints = useCallback(
    (from: number, to: number, origin: Coordinates) => {
      const order = pointSequence<Coordinates | null>(loop, { origin, waypoints, destination: placedDestination });
      const next = order.map((slot) => slot.at);
      next.splice(to, 0, ...next.splice(from, 1));
      const [first] = next;
      if (first === null) return;
      const last = loop ? next.length : next.length - 1;
      if (first !== origin) onOriginPlace(first);
      setWaypoints(next.slice(1, last).filter((point) => point !== null));
      if (!loop) setDestination(next[last]);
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

  /** 置いた経由地と目的地（周回の間に覚えている目的地も）を消し、選んでいる地点を既定へ戻す。出発地は位置の持ち主が持つので残る。 */
  const clearPoints = useCallback(() => {
    setWaypoints([]);
    setBands([]);
    setDestination(null);
    setChosenPoint(null);
  }, []);

  // 検索・名前のある点で置いた地点の候補。名前を出すのは、その地点がまだ候補の位置にある間だけ（ピンを動かす・地図で置き直すと、
  // 名前の所ではなくなる）。
  const [found, setFound] = useState<PlaceCandidate[]>([]);

  // 地図のタップ・点の小窓の「ここを地点にする」で、選んでいる地点を置く。新しい経由地を選んでいる間は足して、足した経由地を選ぶ
  // （探して置いたときと同じ。次の空の行を足さず、板を低く保つ）が、生成が受け付ける数を超える点は置かない。名前のある点（店など）
  // から置いたなら、その点の候補として置く。
  const placeAtSelected = useCallback(
    (point: Coordinates, spot: PlaceCandidate | null) => {
      if (selectedPoint.role === "origin") onOriginPlace(point);
      else if (selectedPoint.role === "destination") {
        setDestination(point);
        // 何も選んでいないまま既定で目的地を置いたときも、置いた目的地を選んだままにする（続けてタップすると置き直す）。
        setChosenPoint(selectedPoint);
      } else if (selectedPoint.index !== null) moveWaypoint(selectedPoint.index, point);
      else if (!waypointsFull(waypoints)) {
        addWaypoint(point);
        setChosenPoint({ role: "waypoint", index: waypoints.length });
      } else return;
      if (spot !== null) setFound((prev) => [...prev, spot]);
    },
    [selectedPoint, onOriginPlace, moveWaypoint, addWaypoint, waypoints],
  );
  // 探して選んだ地点を置く（経由地は`waypointIndex`番目を置き直し、無ければ足して、置いた経由地を選ぶ——どこに置いたかを
  // 地点の一覧で確かめられる）。足すのは生成が受け付ける数まで（開いた候補の一覧からは、数に達した後にも選べる）。
  const placeFound = useCallback(
    (role: PinRole, candidate: PlaceCandidate, waypointIndex: number | null) => {
      const point = { latitude: candidate.latitude, longitude: candidate.longitude };
      if (role === "origin") onOriginPlace(point);
      else if (role === "destination") setDestination(point);
      else if (waypointIndex !== null) {
        moveWaypoint(waypointIndex, point);
        setChosenPoint({ role: "waypoint", index: waypointIndex });
      } else if (!waypointsFull(waypoints)) {
        addWaypoint(point);
        setChosenPoint({ role: "waypoint", index: waypoints.length });
      } else return;
      setFound((prev) => [...prev, candidate]);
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
    addBand,
    removeBand,
    undoBand,
    reverseBand,
    drawing,
    setDrawing,
    waypoints,
    removeWaypoint,
    moveWaypoint,
    reorderPoints,
    /** 生成と画面（地点の並び・地図のピン）が使う目的地（周回の間はnull）。 */
    destination,
    setDestination,
    clearDestination,
    clearPoints,
    selectedPoint,
    selectPoint,
    clearChosenPoint,
    placeAtSelected,
    placeFound,
    foundAt,
  };
}

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { GenerationInput } from "@/features/route/generationRequest";
import { connectRoad } from "@/features/route/routeApi";
import type { GenerationConditionsState } from "@/features/route/useGenerationConditions";
import { isDrawnRoad, waypointsFull } from "@/features/route/usePointPlacement";
import type { Coordinates, DrawnLine, DrawnRoad, RouteCandidate } from "@/types/route";

interface RoadWaypointsInputs {
  conditions: Pick<GenerationConditionsState, "waypoints" | "placeRoad" | "removeRoads" | "roadAvoidance">;
  departure: { at: Date };
  assumedSpeedKmh: number;
  /** 表示中の候補を作った入力と、選んでいる候補（つないだ数を読む）。 */
  generatedInput: GenerationInput | null;
  selectedCandidate: RouteCandidate | null;
}

/** 引いた道1本の、直す前の形（`before`が null なら、引いて足した道）。 */
type RoadStep = { id: number; before: DrawnRoad | null };

const reversedLine = (line: DrawnLine): DrawnLine => ({ ...line, line: [...line.line].reverse() });

/**
 * 経由地の必ず通る道を引く・直す・逆向きにする・消す操作。引くのも直すのも、押した点と引いた線を道でつなぐ口へ送り、返った道を
 * 経由地に置く（道の避け方・巡航速度・出発時刻は生成と同じ値を送る）。戻すは、引いて足した道か直しを新しい順に取り消す。
 */
export function useRoadWaypoints({
  conditions,
  departure,
  assumedSpeedKmh,
  generatedInput,
  selectedCandidate,
}: RoadWaypointsInputs) {
  const { waypoints, placeRoad, removeRoads, roadAvoidance } = conditions;
  const roads = waypoints.filter(isDrawnRoad);
  const nextId = useRef(1);
  const [steps, setSteps] = useState<readonly RoadStep[]>([]);
  const roadOf = (id: number) => roads.find((road) => road.id === id) ?? null;
  // 答えが届いたときに、頼んだときの道が今もあるかを見る。
  const roadsNow = useRef(roads);
  useEffect(() => {
    roadsNow.current = roads;
  });
  // つないでいる要求をやめる口（つないでいなければnull）。
  const connectAbort = useRef<AbortController | null>(null);
  // 戻せるのは、今もある道の手順だけ（一覧の✕で消した道の手順は飛ばす）。
  const undoable = steps.filter((step) => roadOf(step.id) !== null);

  // 道をつないでいる間か、つなげなかったときの知らせ。
  const [connecting, setConnecting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  /**
   * 押した点`points`を道でつなぎ、番号`id`の道を置き換える（null なら新しい道を足す）。置いた道の番号を返し、つなげなければ知らせを
   * `failure`に置いて null を返す。待つ間に`stop`でやめた・置き換える道が変わった（消した・戻した・直した）なら、何も置かずに null を返す。
   */
  const connect = async (
    points: readonly Coordinates[],
    drawn: readonly DrawnLine[],
    id: number | null,
  ): Promise<number | null> => {
    connectAbort.current?.abort();
    const abort = new AbortController();
    connectAbort.current = abort;
    const before = id === null ? null : roadOf(id);
    setConnecting(true);
    setFailure(null);
    try {
      const road = await connectRoad(
        {
          points: [...points],
          drawn: [...drawn],
          road_avoidance: roadAvoidance,
          assumed_speed_kmh: assumedSpeedKmh,
          start_time: departure.at.toISOString(),
        },
        abort.signal,
      );
      if (abort.signal.aborted) return null;
      if (id !== null && roadsNow.current.find((road) => road.id === id) !== before) return null;
      const placed: DrawnRoad = {
        id: id ?? nextId.current++,
        points: road.points,
        line: road.line,
        drawn,
        lengthKm: road.length_km,
      };
      setSteps((prev) => [...prev, { id: placed.id, before }]);
      placeRoad(placed, id === null);
      return placed.id;
    } catch (error) {
      if (!abort.signal.aborted) setFailure(error instanceof Error ? error.message : String(error));
      return null;
    } finally {
      if (connectAbort.current === abort) {
        connectAbort.current = null;
        setConnecting(false);
      }
    }
  };

  /** つないでいる要求をやめる（つないでいなければ何もしない）。答えは置かない。 */
  const stop = useCallback(() => {
    const abort = connectAbort.current;
    if (abort === null) return;
    connectAbort.current = null;
    abort.abort();
    setConnecting(false);
  }, []);

  // 地図はこの一覧が変わると描き直すので、経由地と候補が変わったときだけ組む。
  const placedRoads = useMemo(() => {
    // 表示中の候補を作ったときに送った道（送った順）。今の道がそのままのときだけ、候補のつないだ数をその道に当てる。
    const sentRoads = generatedInput?.waypoints.filter(isDrawnRoad) ?? [];
    const joinsOf = (road: DrawnRoad): number | null => {
      const sent = sentRoads.indexOf(road);
      return sent < 0 ? null : (selectedCandidate?.road_joins[sent] ?? null);
    };
    return waypoints.flatMap((waypoint, index) =>
      isDrawnRoad(waypoint) ? [{ road: waypoint, number: index + 1, joins: joinsOf(waypoint) }] : [],
    );
  }, [waypoints, generatedInput, selectedCandidate]);

  return {
    /** 引いた道（通る順）と、経由地の中の番号（1から）、選んでいる候補がその道でつないだ所の数（候補が無い・道を変えた後は null）。 */
    roads: placedRoads,
    /** 経由地が生成の受け付ける数に達しているか（新しい道を引けない）。 */
    full: waypointsFull(waypoints),
    connect,
    stop,
    connecting,
    failure,
    dismissFailure: () => setFailure(null),
    /** 番号`id`の道の向きを逆にして、つなぎ直す。 */
    reverse: (id: number) => {
      const road = roadOf(id);
      if (road === null) return Promise.resolve(null);
      return connect([...road.points].reverse(), [...road.drawn].reverse().map(reversedLine), id);
    },
    remove: (id: number) => removeRoads(new Set([id])),
    canUndo: undoable.length > 0,
    undo: () => {
      const step = undoable.at(-1);
      if (step === undefined) return;
      setSteps(undoable.slice(0, -1));
      if (step.before === null) removeRoads(new Set([step.id]));
      else placeRoad(step.before, false);
    },
    clear: () => {
      stop();
      setSteps([]);
      removeRoads(new Set(roads.map((road) => road.id)));
    },
  };
}

export type RoadWaypoints = ReturnType<typeof useRoadWaypoints>;

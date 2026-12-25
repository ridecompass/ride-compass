"use client";

import { useEffect, useState, type RefObject } from "react";
import type { Map as MapLibreMap } from "maplibre-gl";

import { spliceEndPoints, type SpliceStretchInput } from "@/features/map/scene/sceneInputs";
import { mapDisplay } from "@/types/generated/mapDisplay";
import type { Coordinates } from "@/types/route";

/** 地図に出している地点のピン（出発地・経由地・目的地）。 */
interface ShownPins {
  readonly location: Coordinates;
  readonly waypoints: readonly Coordinates[];
  readonly destination: Coordinates | null;
}

/**
 * 入れ替えの端の点（`features/map/scene/sceneInputs.ts: spliceEndPoints`の並び）ごとに、地図の上でピンと重なるか。地図の上の画素の距離で決めるので、
 * 倍率が変わり終えるたびに見直す。`pins`が null（ピンを出していない）なら、どの端も重ならない。
 */
export function useSpliceEndsOnPin(
  mapRef: RefObject<MapLibreMap | null>,
  spliceStretches: readonly SpliceStretchInput[],
  pins: ShownPins | null,
): readonly boolean[] {
  const [spliceEndsOnPin, setSpliceEndsOnPin] = useState<readonly boolean[]>([]);
  const location = pins?.location ?? null;
  const waypoints = pins?.waypoints ?? null;
  const destination = pins?.destination ?? null;
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const ends = spliceEndPoints(spliceStretches);
    const shownPins =
      location === null ? [] : [location, ...(waypoints ?? []), ...(destination === null ? [] : [destination])];
    const pinPoints = shownPins.map(({ longitude, latitude }) => [longitude, latitude] as [number, number]);
    const update = () => {
      const onPin = ends.map((end) => {
        const at = map.project(end as [number, number]);
        return pinPoints.some((pin) => {
          const p = map.project(pin);
          return Math.hypot(p.x - at.x, p.y - at.y) <= mapDisplay.route.spliceEndPx.ringRadius;
        });
      });
      setSpliceEndsOnPin((current) =>
        current.length === onPin.length && current.every((value, i) => value === onPin[i]) ? current : onPin,
      );
    };
    update();
    map.on("moveend", update);
    return () => {
      map.off("moveend", update);
    };
  }, [mapRef, spliceStretches, location, waypoints, destination]);
  return spliceEndsOnPin;
}

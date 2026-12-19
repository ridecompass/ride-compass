"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import type { Map as MapLibreMap, Marker } from "maplibre-gl";

/**
 * 地図の地点`at`（経度・緯度）に印を置き、中身を描く器（印の要素）を返す。`at`が無ければ外して`null`を返す。印は最初に置くときに
 * `create`で1度だけ作り、地点と回す角度`rotation`（上から時計回りの度）が変わるたびに動かす・回す。地図へは置くときにだけ足すので、
 * 印どうしは置いた順に後のものが上に重なる（動かしても順は変わらない）。器の中身は呼ぶ側が portal で描く。
 * `create`は描くたびに作り直さない関数を渡す（変わると置き直す）。
 */
export function useMapMarker(
  mapRef: RefObject<MapLibreMap | null>,
  at: readonly [number, number] | null,
  create: () => Marker,
  rotation = 0,
): HTMLElement | null {
  const markerRef = useRef<Marker | null>(null);
  const [element, setElement] = useState<HTMLElement | null>(null);
  const longitude = at?.[0] ?? null;
  const latitude = at?.[1] ?? null;
  useEffect(() => {
    const map = mapRef.current;
    if (map === null || latitude === null || longitude === null) {
      markerRef.current?.remove();
      markerRef.current = null;
      setElement(null);
      return;
    }
    if (markerRef.current !== null) {
      markerRef.current.setLngLat([longitude, latitude]).setRotation(rotation);
      return;
    }
    markerRef.current = create().setLngLat([longitude, latitude]).setRotation(rotation).addTo(map);
    setElement(markerRef.current.getElement());
  }, [mapRef, latitude, longitude, rotation, create]);
  useEffect(
    () => () => {
      markerRef.current?.remove();
      markerRef.current = null;
    },
    [],
  );
  return element;
}

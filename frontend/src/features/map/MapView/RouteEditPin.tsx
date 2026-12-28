"use client";

import { useCallback, useEffect, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import * as maplibregl from "maplibre-gl";
import type { Map as MapLibreMap } from "maplibre-gl";

import { PinMark } from "@/components/PinMark/PinMark";
import type { Coordinates, PinRole } from "@/types/route";

import { useMapMarker } from "./useMapMarker";
import { createPinElement } from "./useMapMarkers";

/** ルート編集で置いた、変える範囲の始点・終点の旗。 */
export interface EditPin {
  role: PinRole;
  name: string;
  at: readonly [number, number];
  /** 引いている所`at`を、旗を置ける所へ寄せる。 */
  snapped: (at: Coordinates) => [number, number];
  onMove: (at: Coordinates) => void;
}

/** 地図に置いた旗1つ。`movable`はつかんで動かせるかで、動かせない間は、押すのもなぞるのも地図へ通す。印は最初に置くときに1度だけ
 * 作るので、`movable`が変わるときは部品ごと作り直す（呼ぶ側が`key`に入れる）。 */
export function RouteEditPin({
  mapRef,
  pin,
  movable,
}: {
  mapRef: RefObject<MapLibreMap | null>;
  pin: EditPin;
  movable: boolean;
}) {
  const latest = useRef(pin);
  useEffect(() => {
    latest.current = pin;
  });
  const { name } = pin;
  const create = useCallback(() => {
    const element = createPinElement(name);
    if (!movable) element.style.pointerEvents = "none";
    const marker = new maplibregl.Marker({ element, anchor: "center", draggable: movable });
    const at = () => ({ latitude: marker.getLngLat().lat, longitude: marker.getLngLat().lng });
    marker.on("drag", () => marker.setLngLat(latest.current.snapped(at())));
    marker.on("dragend", () => latest.current.onMove(at()));
    return marker;
  }, [name, movable]);
  const element = useMapMarker(mapRef, pin.at, create);
  return element && createPortal(<PinMark role={pin.role} size={20} />, element);
}

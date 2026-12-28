"use client";

import { useCallback, useEffect, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import * as maplibregl from "maplibre-gl";
import type { Map as MapLibreMap } from "maplibre-gl";

import { PinMark } from "@/components/PinMark/PinMark";
import type { Coordinates, PinRole } from "@/types/route";

import { useMapMarker } from "./useMapMarker";
import { createPinElement } from "./useMapMarkers";

/** ルート編集で置いた、変える範囲の始点・終点の旗か、経由地。 */
export interface EditPin {
  role: PinRole;
  /** 経由地の番号。 */
  label?: string;
  name: string;
  at: readonly [number, number];
  /** 引いている所`at`を、置ける所へ寄せる。無ければ、どこにでも置ける。 */
  snapped?: (at: Coordinates) => [number, number];
  onMove: (at: Coordinates) => void;
  /** 押したとき。無ければ、押しを地図へ通す。 */
  onPress?: () => void;
}

/** 地図に置いた印1つ。`movable`はつかんで動かせるかで、動かせない間は、押すのもなぞるのも地図へ通す。印は最初に置くときに1度だけ
 * 作るので、`movable`が変わるときは部品ごと作り直す（呼ぶ側が`key`に入れる）。`selected`は選んでいるか。 */
export function RouteEditPin({
  mapRef,
  pin,
  movable,
  selected = false,
}: {
  mapRef: RefObject<MapLibreMap | null>;
  pin: EditPin;
  movable: boolean;
  selected?: boolean;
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
    marker.on("drag", () => marker.setLngLat(latest.current.snapped?.(at()) ?? marker.getLngLat()));
    marker.on("dragend", () => latest.current.onMove(at()));
    element.addEventListener("click", (event) => {
      if (latest.current.onPress === undefined) return;
      event.stopPropagation();
      latest.current.onPress();
    });
    return marker;
  }, [name, movable]);
  const element = useMapMarker(mapRef, pin.at, create);
  return (
    element &&
    createPortal(
      <>
        <PinMark role={pin.role} label={pin.label} size={20} />
        {selected && <span className="absolute inset-0 rounded-full ring-3 ring-accent" />}
      </>,
      element,
    )
  );
}

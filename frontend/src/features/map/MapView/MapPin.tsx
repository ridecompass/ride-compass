"use client";

import { useCallback, useEffect, useRef, type RefObject } from "react";
import { createPortal } from "react-dom";
import * as maplibregl from "maplibre-gl";
import type { Map as MapLibreMap } from "maplibre-gl";

import { PIN_MARK_BACKGROUND, PinMark, pinMarkName } from "@/components/PinMark/PinMark";
import type { Coordinates, PinRole } from "@/types/route";

import { useMapMarker } from "./useMapMarker";

/** 地図に置く地点の印: 条件の出発地・経由地・目的地か、ルート編集の始点・終点・経由地。 */
export interface MapPin {
  role: PinRole;
  /** 経由地の、0から数えた番号。 */
  index?: number;
  /** 読み上げ名。地図に出す印の中で重ならない。 */
  name: string;
  at: readonly [number, number];
  /** 出発地の記号の色。省けば役割の色。 */
  originColor?: string;
  /** 引いている所`at`を、置ける所へ寄せる。無ければ、どこにでも置ける。 */
  snapped?: (at: Coordinates) => readonly [number, number];
  /** 動かしたとき。無ければ、まだ置いていない地点の置く所の例で、つかめず、縁を破線にする。 */
  onMove?: (at: Coordinates) => void;
}

/** 役割の名前で呼ぶ地点の印。経由地は、0から数えた番号`index`を添える。 */
export const pointPin = (
  role: PinRole,
  { longitude, latitude }: Coordinates,
  onMove: MapPin["onMove"],
  index?: number,
): MapPin => ({
  role,
  index,
  name: pinMarkName(role, index === undefined ? undefined : String(index + 1)),
  at: [longitude, latitude],
  onMove,
});

/**
 * 地点の印1つ。どの役割も同じ白い丸（左右対称なので、中心を地点に合わせる）で、中の記号をportalで描く。`movable`はつかんで動かせるかで、
 * 動かせない間は、押すのもなぞるのも地図へ通す。印は最初に置くときに1度だけ作るので、`movable`か、置く所の例かどうかが変わるときは部品ごと作り直す（呼ぶ側が
 * `key`に入れる）。`onPress`は押したときで、無ければ押しを地図へ通す。動かした終わりの押しは、MapLibre の`Marker`が動かす間は印に押しを
 * 当てないので来ない。
 */
export function MapPinMark({
  mapRef,
  pin,
  movable,
  selected,
  onPress,
}: {
  mapRef: RefObject<MapLibreMap | null>;
  pin: MapPin;
  movable: boolean;
  /** 選んでいるか。 */
  selected: boolean;
  onPress?: () => void;
}) {
  const latest = useRef({ pin, onPress });
  useEffect(() => {
    latest.current = { pin, onPress };
  });
  const { name, role, index, originColor } = pin;
  const placed = pin.onMove !== undefined;
  const create = useCallback(() => {
    const element = document.createElement("div");
    if (placed) {
      element.setAttribute("role", "img");
      element.setAttribute("aria-label", name);
    } else element.setAttribute("aria-hidden", "true");
    // 影はどの配色の上でも輪郭が消えないため、touch-action:noneは指の起点がピンに乗ってもパンとして確定させるため。
    element.style.cssText =
      `width:32px; height:32px; border-radius:50%; background:${PIN_MARK_BACKGROUND}; display:flex; ` +
      "align-items:center; justify-content:center; box-shadow:0 1px 4px rgba(0,0,0,0.4); touch-action:none; " +
      (movable ? "cursor:grab;" : "pointer-events:none;");
    const marker = new maplibregl.Marker({ element, anchor: "center", draggable: movable });
    const at = () => ({ latitude: marker.getLngLat().lat, longitude: marker.getLngLat().lng });
    marker.on("drag", () => {
      const { snapped } = latest.current.pin;
      if (snapped !== undefined) marker.setLngLat([...snapped(at())]);
    });
    marker.on("dragend", () => latest.current.pin.onMove?.(at()));
    element.addEventListener("click", (event) => {
      if (latest.current.onPress === undefined) return;
      event.stopPropagation();
      latest.current.onPress();
    });
    return marker;
  }, [name, movable, placed]);
  const element = useMapMarker(mapRef, pin.at, create)?.getElement() ?? null;
  return (
    element &&
    createPortal(
      <>
        <PinMark
          role={role}
          label={index === undefined ? undefined : String(index + 1)}
          size={20}
          originColor={originColor}
          example={!placed}
        />
        {selected && <span className="absolute inset-0 rounded-full ring-3 ring-accent" />}
      </>,
      element,
    )
  );
}

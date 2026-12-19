"use client";

import { createContext, useContext } from "react";

import { MAP_OVERLAY_EDGE_ATTRIBUTE, type RouteFitObscuredPx } from "@/lib/mapOverlayEdges";

/** 地図に走りたい所を描いている間か。描いている間は、地図の上に重ねる部品を全部隠して地図を画面いっぱいに出す。 */
export const MapDrawingContext = createContext(false);

/** 地図の上に重ねる部品へ付ける、覆う辺の印を返す関数。地図に描いている間は、印の付いた部品を隠す。 */
export function useMapOverlayEdge() {
  const drawing = useContext(MapDrawingContext);
  return (edge: keyof RouteFitObscuredPx) => ({ [MAP_OVERLAY_EDGE_ATTRIBUTE]: edge, hidden: drawing || undefined });
}

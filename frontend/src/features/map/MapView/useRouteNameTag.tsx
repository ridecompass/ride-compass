"use client";

import type { ReactNode, RefObject } from "react";
import { createPortal } from "react-dom";
import * as maplibregl from "maplibre-gl";
import type { Map as MapLibreMap } from "maplibre-gl";

import { Badge } from "@/components/ui/Badge/Badge";

import { useMapMarker } from "./useMapMarker";

/** 札の下端とルートの線の間の空き（px）。札が線の色を隠さない。 */
const TAG_GAP_PX = 6;

function createTag(): maplibregl.Marker {
  const element = document.createElement("div");
  element.style.pointerEvents = "none";
  return new maplibregl.Marker({ element, anchor: "bottom", offset: [0, -TAG_GAP_PX] });
}

/**
 * 選んでいる候補のルートの上の地点`at`（道のりの真ん中）に、その候補の名前の札を出す。名前はカードと同じ語で、地図の線と
 * カードを見比べずに結びつける。押せない（下の地図の押しを妨げない）。`at`か`name`が無ければ出さない。返す中身は地図の部品が描く。
 */
export function useRouteNameTag(
  mapRef: RefObject<MapLibreMap | null>,
  at: readonly [number, number] | null,
  name: string | null,
): ReactNode {
  const element = useMapMarker(mapRef, name === null ? null : at, createTag)?.getElement() ?? null;
  if (element === null || name === null) return null;
  return createPortal(<Badge variant="mapTag">{name}</Badge>, element);
}

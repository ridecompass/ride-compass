"use client";

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import * as maplibregl from "maplibre-gl";
import type { Map as MapLibreMap, Marker } from "maplibre-gl";

import { Badge } from "@/components/ui/Badge/Badge";

/** 札の下端とルートの線の間の空き（px）。札が線の色を隠さない。 */
const TAG_GAP_PX = 6;

/**
 * 選んでいる候補のルートの上の地点`at`（道のりの真ん中）に、その候補の名前の札を出す。名前はカードと同じ語で、地図の線と
 * カードを見比べずに結びつける。押せない（下の地図の押しを妨げない）。`at`か`name`が無ければ出さない。返す中身は地図の部品が描く。
 */
export function useRouteNameTag(
  mapRef: RefObject<MapLibreMap | null>,
  at: readonly [number, number] | null,
  name: string | null,
): ReactNode {
  const tagRef = useRef<Marker | null>(null);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const longitude = name === null ? null : (at?.[0] ?? null);
  const latitude = name === null ? null : (at?.[1] ?? null);
  useEffect(() => {
    const map = mapRef.current;
    if (map === null || latitude === null || longitude === null) {
      tagRef.current?.remove();
      tagRef.current = null;
      setElement(null);
      return;
    }
    if (tagRef.current === null) {
      const created = document.createElement("div");
      created.style.pointerEvents = "none";
      tagRef.current = new maplibregl.Marker({ element: created, anchor: "bottom", offset: [0, -TAG_GAP_PX] });
      setElement(created);
    }
    tagRef.current.setLngLat([longitude, latitude]).addTo(map);
  }, [mapRef, latitude, longitude]);
  useEffect(
    () => () => {
      tagRef.current?.remove();
      tagRef.current = null;
    },
    [],
  );
  if (element === null || name === null) return null;
  return createPortal(<Badge variant="mapTag">{name}</Badge>, element);
}

"use client";

import type { ReactNode, RefObject } from "react";
import { createPortal } from "react-dom";
import * as maplibregl from "maplibre-gl";
import type { Map as MapLibreMap } from "maplibre-gl";

import { Badge } from "@/components/ui/Badge/Badge";
import type { SpliceStretchInput } from "@/features/map/scene/sceneInputs";
import { haversineKm } from "@/lib/geoDistance";

import { useMapMarker } from "./useMapMarker";

/** 線の辺ごとの長さ（km）。 */
function edgeKms(path: readonly GeoJSON.Position[]): number[] {
  return path
    .slice(1)
    .map(([lng, lat], i) =>
      haversineKm({ longitude: path[i][0], latitude: path[i][1] }, { longitude: lng, latitude: lat }),
    );
}

/** 線の道のりの真ん中の点。 */
function pathMiddle(path: readonly GeoJSON.Position[]): [number, number] {
  const lengths = edgeKms(path);
  let rest = lengths.reduce((sum, length) => sum + length, 0) / 2;
  for (const [i, length] of lengths.entries()) {
    if (rest <= length && length > 0) {
      const t = rest / length;
      const [fromLng, fromLat] = path[i];
      const [toLng, toLat] = path[i + 1];
      return [fromLng + (toLng - fromLng) * t, fromLat + (toLat - fromLat) * t];
    }
    rest -= length;
  }
  const [lng, lat] = path[path.length - 1];
  return [lng, lat];
}

/** 編集中の候補の名前の札の位置: 選んでいる入れ替え先で外れる区間を除いて残る線のうち、長い方の真ん中。編集していなければnull。 */
export function splicedTagAt(
  route: readonly GeoJSON.Position[] | null,
  stretches: readonly SpliceStretchInput[],
): [number, number] | null {
  if (route === null || route.length < 2) return null;
  const replaced = stretches.find((stretch) => stretch.focused)?.replaced ?? null;
  const start =
    replaced === null ? -1 : route.findIndex(([lng, lat]) => lng === replaced[0][0] && lat === replaced[0][1]);
  const parts =
    replaced === null || start < 0
      ? []
      : [route.slice(0, start + 1), route.slice(start + replaced.length - 1)].filter((part) => part.length > 1);
  if (parts.length === 0) return pathMiddle(route);
  const length = (part: readonly GeoJSON.Position[]) => edgeKms(part).reduce((sum, km) => sum + km, 0);
  return pathMiddle(parts.reduce((longest, part) => (length(part) > length(longest) ? part : longest)));
}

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
  const element = useMapMarker(mapRef, name === null ? null : at, createTag);
  if (element === null || name === null) return null;
  return createPortal(<Badge variant="mapTag">{name}</Badge>, element);
}

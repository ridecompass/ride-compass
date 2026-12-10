"use client";

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import * as maplibregl from "maplibre-gl";
import type { Map as MapLibreMap, Marker } from "maplibre-gl";

import { TurnArrow, turnLabel } from "@/components/TurnArrow/TurnArrow";
import type { TurnShape } from "@/components/TurnArrow/turnShape";
import { translate } from "@/i18n/config";
import type { Coordinates, RouteTurn } from "@/types/route";

/** 走行中に次に曲がる所。地点と曲がる向きと絵の形。 */
export type TurnMarkPoint = Coordinates & Pick<RouteTurn, "direction"> & { shape: TurnShape };

// 走行中に次に曲がる所の印の器: 文字の色の角丸の札に、地の色の縁と曲がる所の絵（中の絵はReactでportalして描く）。現在地の青い丸・
// ルートの線の評価の色と、形（四角と丸）も明るさも逆にして見分ける。地の色と文字の色はダークモードで入れ替わるので、どちらの
// 地図の上でも地と逆の明るさになる。重なり順は既定のままにし、重なり順を上げた現在地の印を上に描く。
function createTurnMark(): HTMLDivElement {
  const element = document.createElement("div");
  element.setAttribute("role", "img");
  element.style.cssText =
    "pointer-events:none; width:36px; height:36px; border-radius:7px; background:var(--foreground); " +
    "color:var(--background); border:2px solid var(--background); box-shadow:0 1px 4px rgba(0,0,0,0.45); " +
    "display:flex; align-items:center; justify-content:center; box-sizing:border-box;";
  return element;
}

/**
 * 走行中、次に曲がる所`turn`の地点に、曲がる所の絵（カードと同じ絵）の札を出す。無ければ出さない。
 * 札は交差点へ入る向きの分だけ回して地図の面に合わせ、札の中の道が真下の地図の道と同じ向きに並ぶ（地図を回すとMapLibreが札を一緒に回す）。
 * 傾けた地図でも札は画面に立てる。返す中身は地図の部品が描く。
 */
export function useTurnMark(mapRef: RefObject<MapLibreMap | null>, turn: TurnMarkPoint | null): ReactNode {
  const markRef = useRef<Marker | null>(null);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const latitude = turn?.latitude ?? null;
  const longitude = turn?.longitude ?? null;
  const direction = turn?.direction ?? null;
  const shape = turn?.shape ?? null;
  const upDeg = shape?.upDeg ?? 0;
  useEffect(() => {
    const map = mapRef.current;
    if (map === null || latitude === null || longitude === null) {
      markRef.current?.remove();
      markRef.current = null;
      setElement(null);
      return;
    }
    if (markRef.current === null) {
      const created = createTurnMark();
      markRef.current = new maplibregl.Marker({
        element: created,
        rotationAlignment: "map",
        pitchAlignment: "viewport",
      });
      setElement(created);
    }
    markRef.current.setLngLat([longitude, latitude]).setRotation(upDeg).addTo(map);
  }, [mapRef, latitude, longitude, upDeg]);
  useEffect(
    () => () => {
      markRef.current?.remove();
      markRef.current = null;
    },
    [],
  );
  useEffect(() => {
    if (element !== null && direction !== null)
      element.setAttribute("aria-label", translate("map.turnMark", { label: turnLabel(direction) }));
  }, [element, direction]);
  if (element === null || shape === null) return null;
  return createPortal(<TurnArrow shape={shape} size={30} />, element);
}

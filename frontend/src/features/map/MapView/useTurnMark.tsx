"use client";

import { useEffect, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import * as maplibregl from "maplibre-gl";
import type { Map as MapLibreMap } from "maplibre-gl";

import { TurnArrow, turnLabel } from "@/components/TurnArrow/TurnArrow";
import { FootpathIcon } from "@/components/ui/icons/lucideIcons";
import type { TurnShape } from "@/components/TurnArrow/turnShape";
import { translate } from "@/i18n/config";
import type { Coordinates, RouteTurn } from "@/types/route";

import { useMapMarker } from "./useMapMarker";

/** 走行中に次に曲がる所。地点と曲がる向きと絵の形と、曲がった先が押して歩く道か。 */
export type TurnMarkPoint = Coordinates & Pick<RouteTurn, "direction"> & { shape: TurnShape; onFoot: boolean };

// 走行中に次に曲がる所の印の器: 文字の色の角丸の札に、地の色の縁と曲がる所の絵（中の絵はReactでportalして描く）。現在地の青い丸・
// ルートの線の評価の色と、形（四角と丸）も明るさも逆にして見分ける。地の色と文字の色はダークモードで入れ替わるので、どちらの
// 地図の上でも地と逆の明るさになる。重なり順は既定のままにし、重なり順を上げた現在地の印を上に描く。
function createTurnMark(): maplibregl.Marker {
  const element = document.createElement("div");
  element.setAttribute("role", "img");
  element.style.cssText =
    "pointer-events:none; width:36px; height:36px; border-radius:7px; background:var(--foreground); " +
    "color:var(--background); border:2px solid var(--background); box-shadow:0 1px 4px rgba(0,0,0,0.45); " +
    "display:flex; align-items:center; justify-content:center; box-sizing:border-box;";
  return new maplibregl.Marker({ element, rotationAlignment: "map", pitchAlignment: "viewport" });
}

// 押して歩く道へ曲がる札の右上に添える、足あとの丸い印の器。札と同じ地と文字の色の組を逆にする。札は地図に合わせて回るので、
// 印は札と別の、回さない印にして画面のずらし（右・上へ）で札の右上の角へ重ね、いつも正立で出す。札の名前が押して歩く道を告げるので、
// 読み上げには出さない。
function createOnFootMark(): maplibregl.Marker {
  const element = document.createElement("div");
  element.setAttribute("aria-hidden", "true");
  element.style.cssText =
    "pointer-events:none; width:20px; height:20px; border-radius:50%; background:var(--background); " +
    "color:var(--foreground); border:1.5px solid var(--foreground); display:flex; align-items:center; " +
    "justify-content:center; box-sizing:border-box;";
  return new maplibregl.Marker({ element, offset: [17, -17], pitchAlignment: "viewport" });
}

/**
 * 走行中、次に曲がる所`turn`の地点に、曲がる所の絵（カードと同じ絵）の札を出す。無ければ出さない。
 * 札は交差点へ入る向きの分だけ回して地図の面に合わせ、札の中の道が真下の地図の道と同じ向きに並ぶ（地図を回すとMapLibreが札を一緒に回す）。
 * 傾けた地図でも札は画面に立てる。曲がった先が押して歩く道なら、札の右上に足あとの印を添える。返す中身は地図の部品が描く。
 */
export function useTurnMark(mapRef: RefObject<MapLibreMap | null>, turn: TurnMarkPoint | null): ReactNode {
  const at: [number, number] | null = turn === null ? null : [turn.longitude, turn.latitude];
  const element = useMapMarker(mapRef, at, createTurnMark, turn?.shape.upDeg ?? 0)?.getElement() ?? null;
  // 札より後に置くので、札の上に重なる。
  const badge = useMapMarker(mapRef, turn?.onFoot ? at : null, createOnFootMark)?.getElement() ?? null;
  const direction = turn?.direction ?? null;
  const onFoot = turn?.onFoot ?? false;
  useEffect(() => {
    if (element !== null && direction !== null)
      element.setAttribute(
        "aria-label",
        translate("map.turnMark", { label: turnLabel(direction), onFoot: String(onFoot) }),
      );
  }, [element, direction, onFoot]);
  if (element === null || turn === null) return null;
  return (
    <>
      {createPortal(<TurnArrow shape={turn.shape} size={30} />, element)}
      {badge !== null && createPortal(<FootpathIcon size={13} />, badge)}
    </>
  );
}

"use client";

import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import * as maplibregl from "maplibre-gl";
import type { Map as MapLibreMap } from "maplibre-gl";

import { PopupMarkNumber, type PopupMapMark } from "@/components/MapPopup/MapPopupParts";
import { regulationRows } from "@/lib/regulationRows";
import type { SectionFacts } from "@/types/route";

/** 印の中心から、向きの三角の先までの長さ（px）。小窓が印を指すとき、この分だけ離す。 */
export const POPUP_MAP_MARK_EXTENT_PX = 22;
/** 向きを描く絵の一辺（px）。中心が印の地点で、曲がってはいけない向きの線と×が収まる。 */
const TURN_BOX_PX = 88;
const CENTER = TURN_BOX_PX / 2;
/** 印の地点から、向きの絵（曲がってはいけない向きの線と×）の届く端までの長さ（px）。小窓が印を隠さないよう、この分だけ離す。 */
export const POPUP_MAP_MARK_REACH_PX = CENTER;
/** 番号の丸の半径（px。`components/MapPopup/MapPopupParts.tsx: PopupMarkNumber`の大きさ）。小窓が指す所がこの中なら印を指すと見る。 */
export const POPUP_MAP_MARK_RADIUS_PX = 10;
/** 曲がってはいけない向きの線の長さ（px）と、先の×の丸の半径（px）。 */
const EXIT_LENGTH_PX = 34;
const CROSS_RADIUS_PX = 8;

/** 向きの絵: 着く・走れる向き（上）へ三角を、曲がってはいけない出る向きへ×の付いた線を描く。地図の北を上とした絵を、着く向きの
 * 分だけ回して地図に載せる（地図を回すと MapLibre が一緒に回す）。 */
function turnSvg({ bearingDeg, exitBearingDeg }: PopupMapMark): string {
  const parts: string[] = [];
  if (exitBearingDeg !== null) {
    const tip = CENTER - EXIT_LENGTH_PX;
    const arm = CROSS_RADIUS_PX * 0.45;
    parts.push(
      `<g transform="rotate(${exitBearingDeg - (bearingDeg ?? 0)} ${CENTER} ${CENTER})">`,
      `<line x1="${CENTER}" y1="${CENTER}" x2="${CENTER}" y2="${tip + CROSS_RADIUS_PX}" stroke="var(--background)" stroke-width="6"/>`,
      `<line x1="${CENTER}" y1="${CENTER}" x2="${CENTER}" y2="${tip + CROSS_RADIUS_PX}" stroke="var(--color-warning-strong)" stroke-width="3"/>`,
      `<circle cx="${CENTER}" cy="${tip}" r="${CROSS_RADIUS_PX}" fill="var(--background)" stroke="var(--color-warning-strong)" stroke-width="2"/>`,
      `<path d="M${CENTER - arm} ${tip - arm}L${CENTER + arm} ${tip + arm}M${CENTER + arm} ${tip - arm}L${CENTER - arm} ${tip + arm}" stroke="var(--color-warning-strong)" stroke-width="2.5" stroke-linecap="round"/>`,
      "</g>",
    );
  }
  if (bearingDeg !== null) {
    const base = CENTER - POPUP_MAP_MARK_RADIUS_PX + 1;
    const tip = CENTER - POPUP_MAP_MARK_EXTENT_PX;
    parts.push(
      `<path d="M${CENTER - 7} ${base}L${CENTER + 7} ${base}L${CENTER} ${tip}Z" fill="var(--color-warning-strong)" stroke="var(--background)" stroke-width="1.5" stroke-linejoin="round"/>`,
    );
  }
  return `<svg width="${TURN_BOX_PX}" height="${TURN_BOX_PX}" viewBox="0 0 ${TURN_BOX_PX} ${TURN_BOX_PX}">${parts.join("")}</svg>`;
}

/** 地図に置いた印1つ: 向きの絵（地図と一緒に回る）と、その上に重ねた番号（いつも正立）。 */
interface PlacedMark {
  readonly mark: PopupMapMark;
  readonly number: HTMLElement;
  readonly markers: readonly maplibregl.Marker[];
}

/** 規制の並び（`lib/regulationRows.ts: regulationRows`。規制のタブの行と同じ番号）のうち、地図で指す所のある規制の番号の印。 */
export function popupMapMarksOf(regulations: SectionFacts["regulations"]): readonly PopupMapMark[] {
  return regulationRows(regulations).flatMap(({ row, number }) =>
    number === null || row.latitude === null || row.longitude === null
      ? []
      : [
          {
            number,
            latitude: row.latitude,
            longitude: row.longitude,
            bearingDeg: row.bearing_deg,
            exitBearingDeg: row.exit_bearing_deg,
          },
        ],
  );
}

/**
 * 小窓の中身が頼んだ番号の印`marks`を地図に出す。印は地点に番号の丸を置き、向きがあれば丸の外へ向きの三角と、曲がってはいけない
 * 向きへ×の付いた線を添える。番号は行の頭と同じ部品で描き、返す中身は地図の部品が描く。
 */
export function usePopupMapMarks(mapRef: RefObject<MapLibreMap | null>, marks: readonly PopupMapMark[]): ReactNode {
  const [placed, setPlaced] = useState<readonly PlacedMark[]>([]);
  useEffect(() => {
    const map = mapRef.current;
    if (map === null || marks.length === 0) {
      setPlaced([]);
      return;
    }
    const shown = marks.map((mark) => {
      const at: [number, number] = [mark.longitude, mark.latitude];
      const markers: maplibregl.Marker[] = [];
      if (mark.bearingDeg !== null || mark.exitBearingDeg !== null) {
        const turn = document.createElement("div");
        turn.setAttribute("aria-hidden", "true");
        turn.style.pointerEvents = "none";
        turn.innerHTML = turnSvg(mark);
        markers.push(
          new maplibregl.Marker({ element: turn, rotationAlignment: "map", pitchAlignment: "map" })
            .setLngLat(at)
            .setRotation(mark.bearingDeg ?? 0)
            .addTo(map),
        );
      }
      // 番号は向きの絵より後に置き、絵の上に重ねる。
      const number = document.createElement("div");
      number.style.cssText =
        "pointer-events:none; display:flex; border-radius:9999px; box-shadow:0 0 0 2px var(--background);";
      markers.push(new maplibregl.Marker({ element: number, pitchAlignment: "viewport" }).setLngLat(at).addTo(map));
      return { mark, number, markers };
    });
    setPlaced(shown);
    return () => {
      for (const { markers } of shown) for (const marker of markers) marker.remove();
    };
  }, [mapRef, marks]);
  return placed.map(({ mark, number }) =>
    createPortal(<PopupMarkNumber number={mark.number} />, number, String(mark.number)),
  );
}

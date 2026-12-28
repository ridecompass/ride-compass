"use client";

import { useEffect, useRef, type RefObject } from "react";
import { useTranslations } from "next-intl";
import type { Map as MapLibreMap } from "maplibre-gl";
import { TerraDraw, TerraDrawFreehandLineStringMode } from "terra-draw";
import { TerraDrawMapLibreGLAdapter } from "terra-draw-maplibre-gl-adapter";

import type { RideBand } from "@/types/route";
import { mapDisplay } from "@/types/generated/mapDisplay";
import palette from "@/types/generated/palette.json";
import { groundMetersPerPixel } from "@/lib/mapScale";
import { thinnedBandPath } from "@/lib/rideBand";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";
import { useStoredState } from "@/hooks/useStoredState";

/**
 * ペンの太さの段（`key`は辞書の`map.band.widthLevel`の鍵、`px`は画面の太さ）。細は指でなぞる太さで、川の上をなぞって両岸の道まで
 * 入れたいときは太くする。
 */
const PEN_WIDTHS = [
  { key: "thin", px: 22 },
  { key: "middle", px: 44 },
  { key: "thick", px: 66 },
] as const;
export type PenWidth = (typeof PEN_WIDTHS)[number];
/** Terra Draw の、なぞって描くモードと、何も描かないモード。 */
const DRAW_MODE = "freehand-linestring";
const REST_MODE = "static";
const PEN_WIDTH_STORAGE_KEY = "ridecompass:ride-band-pen-width";

/** 選んでいるペンの太さの段（端末に覚える）と、次の段へ回す操作。保存値が段の外なら細にする。 */
export function usePenWidth(): { width: PenWidth; next: () => void } {
  const t = useTranslations("map.band");
  const [stored, setStored] = useStoredState(PEN_WIDTH_STORAGE_KEY, t("widthStored"), 0);
  const level = Number.isInteger(stored) && stored >= 0 && stored < PEN_WIDTHS.length ? stored : 0;
  return { width: PEN_WIDTHS[level], next: () => setStored((level + 1) % PEN_WIDTHS.length) };
}

/** 描いた太さを、描いた倍率で地面の m に直し、backend が受ける幅の間に収める。 */
function bandWidthM(map: MapLibreMap, latitude: number, widthPx: number): number {
  const metersPerPx = groundMetersPerPixel(latitude, map.getZoom());
  return Math.min(
    routeGenerateConfig.max_ride_band_width_m,
    Math.max(routeGenerateConfig.min_ride_band_width_m, widthPx * metersPerPx),
  );
}

/**
 * 描いている間（`active`）、地図を太さ`widthPx`でなぞって帯を描く。指（マウス）を離すと1本描き終わり、`onDrawn`へ渡して描いた線を消す
 * （描き終えた帯は地図の宣言が描く）。地図をなぞる操作は Terra Draw の自由描画（押したままなぞる）に任せる。描けるのは1本の指だけで、
 * 2本目の指が触れたら描きかけの線を捨て、指が全部離れるまで地図を動かす・拡大する操作に譲る。
 */
export function useBandDrawing(
  mapRef: RefObject<MapLibreMap | null>,
  active: boolean,
  widthPx: number,
  onDrawn: (band: RideBand) => void,
): void {
  const latest = useRef(onDrawn);
  useEffect(() => {
    latest.current = onDrawn;
  });
  useEffect(() => {
    const map = mapRef.current;
    if (!active || map === null) return;
    const draw = new TerraDraw({
      adapter: new TerraDrawMapLibreGLAdapter({ map }),
      modes: [
        new TerraDrawFreehandLineStringMode({
          drawInteraction: "click-drag",
          styles: {
            lineStringColor: palette.semantic.ride_band as `#${string}`,
            lineStringWidth: widthPx,
            lineStringOpacity: mapDisplay.band.opacity,
          },
        }),
      ],
    });
    draw.start();
    draw.setMode(DRAW_MODE);
    // Terra Draw は2本目の指を数えず1本目で描き続けるので、指の数をここで見る。
    const fingers = new Set<number>();
    const watching = new AbortController();
    const press = (event: PointerEvent) => {
      if (event.pointerType !== "touch") return;
      fingers.add(event.pointerId);
      if (fingers.size !== 2) return;
      draw.setMode(REST_MODE);
      map.dragPan.enable();
    };
    const lift = (event: PointerEvent) => {
      if (fingers.delete(event.pointerId) && fingers.size === 0 && draw.getMode() === REST_MODE)
        draw.setMode(DRAW_MODE);
    };
    map.getContainer().addEventListener("pointerdown", press, watching);
    window.addEventListener("pointerup", lift, watching);
    window.addEventListener("pointercancel", lift, watching);
    draw.on("finish", (id) => {
      const feature = draw.getSnapshotFeature(id);
      draw.removeFeatures([id]);
      if (feature?.geometry.type !== "LineString") return;
      const path = feature.geometry.coordinates.map(([longitude, latitude]) => ({ latitude, longitude }));
      if (path.length < 2) return;
      latest.current({ path: thinnedBandPath(path), widthM: bandWidthM(map, path[0].latitude, widthPx) });
    });
    return () => {
      watching.abort();
      draw.stop();
    };
  }, [mapRef, active, widthPx]);
}

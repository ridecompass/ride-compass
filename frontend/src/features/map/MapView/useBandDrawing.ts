"use client";

import { useEffect, useRef, type RefObject } from "react";
import type { Map as MapLibreMap } from "maplibre-gl";
import { TerraDraw, TerraDrawFreehandLineStringMode } from "terra-draw";
import { TerraDrawMapLibreGLAdapter } from "terra-draw-maplibre-gl-adapter";

import type { Coordinates, RideBand } from "@/types/route";
import { BAND_OPACITY } from "@/features/map/scene/groups/bands";
import palette from "@/types/generated/palette.json";
import { groundMetersPerPixel } from "@/lib/mapScale";
import routeGenerateConfig from "@/types/generated/route-generate-config.json";

/** 描く線の太さ（画面のpx）。指でなぞる太さに合わせる。 */
const BAND_WIDTH_PX = 22;

/** 描いた太さを、描いた倍率で地面の m に直し、backend が受ける幅の間に収める。 */
function bandWidthM(map: MapLibreMap, latitude: number): number {
  const metersPerPx = groundMetersPerPixel(latitude, map.getZoom());
  return Math.min(
    routeGenerateConfig.max_ride_band_width_m,
    Math.max(routeGenerateConfig.min_ride_band_width_m, BAND_WIDTH_PX * metersPerPx),
  );
}

/** 長くなぞった線を、backend が受ける点の数まで等間隔に間引く（始まりと終わりは残す）。 */
function thinned(path: Coordinates[]): Coordinates[] {
  const max = routeGenerateConfig.max_ride_band_points;
  if (path.length <= max) return path;
  return Array.from({ length: max }, (_, i) => path[Math.round((i * (path.length - 1)) / (max - 1))]);
}

/**
 * 描いている間（`active`）、地図をなぞって帯を描く。指（マウス）を離すと1本描き終わり、`onDrawn`へ渡して描いた線を消す
 * （描き終えた帯は地図の宣言が描く）。地図をなぞる操作は Terra Draw の自由描画（押したままなぞる）に任せる。
 */
export function useBandDrawing(
  mapRef: RefObject<MapLibreMap | null>,
  active: boolean,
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
            lineStringWidth: BAND_WIDTH_PX,
            lineStringOpacity: BAND_OPACITY,
          },
        }),
      ],
    });
    draw.start();
    draw.setMode("freehand-linestring");
    draw.on("finish", (id) => {
      const feature = draw.getSnapshotFeature(id);
      draw.removeFeatures([id]);
      if (feature?.geometry.type !== "LineString") return;
      const path = feature.geometry.coordinates.map(([longitude, latitude]) => ({ latitude, longitude }));
      if (path.length < 2) return;
      latest.current({ path: thinned(path), widthM: bandWidthM(map, path[0].latitude) });
    });
    return () => draw.stop();
  }, [mapRef, active]);
}

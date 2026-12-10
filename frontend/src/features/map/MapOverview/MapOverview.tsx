"use client";

import type { Map as MapLibreMap } from "maplibre-gl";
import { useTranslations } from "next-intl";
import { translate } from "@/i18n/config";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/Button/Button";
import { OverviewMapIcon } from "@/components/ui/icons/lucideIcons";
import { createBaseMap } from "@/features/map/baseMap";
import { MapLoadingBadge } from "@/features/map/MapView/MapLoadStatus";
import type { MapTheme } from "@/lib/mapTheme";
import { isStyleReady, runWhenStyleLoaded } from "@/features/map/layers/mapStyleOps";
import {
  OVERVIEW_PLACE_LABEL,
  OVERVIEW_RENDER_SCALE,
  OVERVIEW_SIZE_PX,
  overviewBasemapEdits,
  overviewFrameSize,
  overviewRenderZoom,
  overviewScene,
  overviewWeather,
  overviewZoom,
} from "@/features/map/MapOverview/overview";
import { applyScene } from "@/features/map/scene/applyToMap";
import { weatherStateFrom, type SceneLook } from "@/features/map/scene/sceneInputs";
import { buildOverviewScene } from "@/features/map/scene/buildScene";
import { viewportCenter, type MapViewport } from "@/features/map/view/mapLook";
import { useStoredState } from "@/hooks/useStoredState";

import { cn } from "@/lib/cn";

const COLLAPSED_STORAGE_KEY = "ridecompass:map-overview-collapsed";
/** 俯瞰図に残す高速道路の線の幅（px）。気象の色を覆わない細さにする。 */
const MOTORWAY_WIDTH_PX = 1;

interface MapOverviewProps {
  viewport: MapViewport;
  dynamicWeather: SceneLook["dynamicWeather"];
  /** 本体の地図と同じ地の明るさで描く。 */
  theme: MapTheme;
  /** 本体の地図を収めた要素。その大きさから、俯瞰図の上の今の画面の枠を求める。 */
  paneRef: RefObject<HTMLElement | null>;
}

/** 本体の地図の左下に添える、今の画面より広い範囲を丸く映す俯瞰図。本体の地図で出している気象の層を同じ色で描き、今の画面の範囲を枠で
 * 示す。初めて開いた端末ではボタンに畳んだ状態から始め、開け閉めは端末に覚える。出すかどうかは呼ぶ側が`overview.ts: overviewShown`で決める。 */
export default function MapOverview(props: MapOverviewProps) {
  const t = useTranslations("map.overview");
  const [collapsed, setCollapsed] = useStoredState(COLLAPSED_STORAGE_KEY, t("stored"), true);
  if (collapsed)
    return (
      <Button
        variant="float"
        size="icon"
        className="size-9"
        aria-label={t("open")}
        usage={t("openUsage")}
        onClick={() => setCollapsed(false)}
      >
        <OverviewMapIcon />
      </Button>
    );
  return <OverviewMap {...props} onCollapse={() => setCollapsed(true)} />;
}

function OverviewMap({
  viewport,
  dynamicWeather,
  theme,
  paneRef,
  onCollapse,
}: MapOverviewProps & { onCollapse: () => void }) {
  const t = useTranslations("map.overview");
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [loading, setLoading] = useState(true);
  const [paneSize, setPaneSize] = useState<{ width: number; height: number } | null>(null);
  const center = viewportCenter(viewport);
  const zoom = overviewZoom(center.latitude, viewport.zoom);
  const renderZoom = overviewRenderZoom(zoom);

  useEffect(() => {
    if (!containerRef.current) return;
    const map = createBaseMap({
      container: containerRef.current,
      center: [center.longitude, center.latitude],
      zoom: renderZoom,
      inset: true,
    });
    map.setBearing(viewport.bearing);
    map.once("load", () => setLoading(false));
    // 描ける前の失敗はスタイルが取れていない（`load`が来ない）ので、札を外して輪を回し続けない。
    map.on("error", () => {
      if (!isStyleReady(map)) setLoading(false);
    });
    runWhenStyleLoaded(map, () => {
      const { hidden, places, motorways } = overviewBasemapEdits(map.getStyle().layers);
      for (const layerId of hidden) map.setLayoutProperty(layerId, "visibility", "none");
      for (const [layerId, filter] of places) {
        map.setFilter(layerId, filter);
        for (const [key, value] of Object.entries(OVERVIEW_PLACE_LABEL.layout))
          map.setLayoutProperty(layerId, key as keyof typeof OVERVIEW_PLACE_LABEL.layout, value);
        for (const [key, value] of Object.entries(OVERVIEW_PLACE_LABEL.paint))
          map.setPaintProperty(layerId, key as keyof typeof OVERVIEW_PLACE_LABEL.paint, value);
      }
      for (const layerId of motorways)
        map.setPaintProperty(layerId, "line-width", MOTORWAY_WIDTH_PX * OVERVIEW_RENDER_SCALE);
    });
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
    // 地図は1度だけ作り、範囲は下で追う。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    mapRef.current?.jumpTo({
      center: [center.longitude, center.latitude],
      zoom: renderZoom,
      bearing: viewport.bearing,
    });
  }, [center.longitude, center.latitude, renderZoom, viewport.bearing]);

  const scene = useMemo(
    () =>
      overviewScene(
        buildOverviewScene(
          weatherStateFrom(
            overviewWeather(dynamicWeather, zoom, { latitude: center.latitude, longitude: center.longitude }),
          ),
        ),
      ),
    [dynamicWeather, zoom, center.latitude, center.longitude],
  );
  useEffect(() => {
    if (mapRef.current) applyScene(mapRef.current, scene, { basemap: { theme, muted: false } });
  }, [scene, theme]);

  useEffect(() => {
    const pane = paneRef.current;
    if (!pane) return;
    const observer = new ResizeObserver(() => setPaneSize({ width: pane.clientWidth, height: pane.clientHeight }));
    observer.observe(pane);
    return () => observer.disconnect();
  }, [paneRef]);
  const frame = paneSize === null ? null : overviewFrameSize(paneSize, viewport.zoom, zoom);

  return (
    <section aria-label={t("name")} className="relative" style={{ width: OVERVIEW_SIZE_PX, height: OVERVIEW_SIZE_PX }}>
      {/* 地図は丸く切り抜き、丸の外の隅は本体の地図への触れを通す（`overview.ts: OVERVIEW_SIZE_PX`）。 */}
      <div
        className={cn(
          "pointer-events-auto relative size-full overflow-hidden",
          "rounded-sm border border-border-strong",
          "rounded-full",
          "shadow-float",
        )}
      >
        {/* 地図は倍の大きさで描いて縮める（`overview.ts: OVERVIEW_RENDER_SCALE`）。 */}
        <div
          ref={containerRef}
          className="origin-top-left"
          style={{
            width: OVERVIEW_SIZE_PX * OVERVIEW_RENDER_SCALE,
            height: OVERVIEW_SIZE_PX * OVERVIEW_RENDER_SCALE,
            transform: `scale(${1 / OVERVIEW_RENDER_SCALE})`,
          }}
        />
        {loading && <MapLoadingBadge label={t("loading")} compact />}
        {frame !== null && (
          <div
            aria-hidden="true"
            data-testid="map-overview-frame"
            className={cn(
              "pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2",
              "border-2 border-accent-strong ring-1 ring-white",
            )}
            style={{ width: frame.width, height: frame.height }}
          />
        )}
      </div>
      {/* 地図の上で俯瞰図の角に重ねるので、地図の上の操作の形（`float`）にし、俯瞰図を覆う所を小さくするため小さくする。 */}
      <Button
        variant="float"
        size="icon"
        className={cn("text-caption", "absolute top-0 right-0")}
        aria-label={t("close")}
        usage={t("closeUsage")}
        onClick={onCollapse}
      >
        {translate("common.marks.close")}
      </Button>
    </section>
  );
}
